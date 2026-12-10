import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PEPPOL_LIVE_BASE, PEPPOL_TEST_BASE, enterpriseNumber, keyHint, participantMatchesVat, pickTestMessage } from "@/lib/tenant-peppol";
import { connectPeppolTest, peppolTestStatus, receivePeppolTest, sendPeppolTest } from "@/lib/tenant-peppol.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const settings = { company_name: "Fictief bv", company_vat: "BE0123456789", company_street: "Proefstraat", company_house_number: "1", company_postal_code: "1000", company_city: "Brussel", company_email: "info@fictief.example", company_iban: null, company_bic: null, profile_fallback: false, vat_exempt: false };

/** Eén bedrijf: zijn instellingen en hoogstens één testkoppeling. Houdt bij welke tabellen aangeraakt werden. */
function fakeDb(own = settings) {
  const state = { row: null as Any, touched: new Set<string>() };
  const from = (table: string) => {
    state.touched.add(table);
    if (table === "settings") return { select: () => ({ maybeSingle: async () => ({ data: own, error: null }) }) };
    return {
      select: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }),
      insert: async (v: Any) => { state.row = { id: "r1", ...v }; return { error: null }; },
      update: (v: Any) => ({ eq: async () => { state.row = { ...state.row, ...v }; return { error: null }; } }),
      delete: async () => { state.row = null; return { error: null }; },
    };
  };
  return { db: { from }, state };
}

/** Een Peppyrus-account per sleutel, met een eigen postvak; de sleutel werkt alleen in de omgeving van die account. */
function fakePeppyrus(accounts: Record<string, { participant: string; inbox: { id: string; xml: string }[]; env?: "live" | "test" }>) {
  const calls: { url: string; key: string; method: string }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const doFetch = (async (input: Any, init?: Any) => {
    const url = String(input), key = init?.headers?.["X-Api-Key"] as string, method = init?.method ?? "GET";
    calls.push({ url, key, method });
    const acc = accounts[key];
    const base = acc?.env === "live" ? PEPPOL_LIVE_BASE : PEPPOL_TEST_BASE;
    if (!acc || !url.startsWith(`${base}/`)) return json({}, 401);
    const p = url.slice(base.length);
    if (p === "/organization/peppol") return json({ participants: [{ participantId: acc.participant, canReceive: true, isSender: true }] });
    if (p === "/message" && method === "POST") {
      const body = JSON.parse(init.body);
      acc.inbox.push({ id: `m${acc.inbox.length + 1}`, xml: new TextDecoder().decode(Uint8Array.from(atob(body.fileContent), (c) => c.charCodeAt(0))) });
      return json({ id: "sent-1" });
    }
    if (p.startsWith("/message/list")) return json(acc.inbox.map((m) => ({ id: m.id })));
    const m = /^\/message\/([^/]+)(\/confirm)?$/.exec(p);
    const msg = acc.inbox.find((x) => x.id === m?.[1]);
    if (m?.[2]) return json({});
    if (msg) return json({ fileContent: btoa(unescape(encodeURIComponent(msg.xml))) });
    return json({}, 404);
  }) as typeof fetch;
  return { doFetch, calls };
}

describe("Peppol-testkoppeling per bedrijf", () => {
  beforeEach(() => { vi.stubEnv("PEPPYRUS_API_KEY", "sleutel-van-het-eerste-bedrijf"); vi.stubEnv("PEPPYRUS_LIVE", "true"); });
  afterEach(() => vi.unstubAllEnvs());

  it("een Peppol-adres hoort alleen bij het bedrijf met hetzelfde ondernemingsnummer", () => {
    expect(enterpriseNumber("BE 0123.456.789")).toBe("0123456789");
    expect(participantMatchesVat("0208:0123456789", "BE0123456789")).toBe(true);
    expect(participantMatchesVat("9925:BE0123456789", "BE0123456789")).toBe(true);
    expect(participantMatchesVat("0208:0840931404", "BE0123456789")).toBe(false);
    expect(participantMatchesVat(null, "BE0123456789")).toBe(false);
    expect(participantMatchesVat("0208:0123456789", null)).toBe(false);
  });

  it("de sleutel wordt nooit teruggegeven, alleen de laatste vier tekens", async () => {
    expect(keyHint("geheime-testsleutel-ab12")).toBe("••••ab12");
    const { db } = fakeDb();
    const { doFetch } = fakePeppyrus({ "geheime-testsleutel-ab12": { participant: "0208:0123456789", inbox: [] } });
    const status = await connectPeppolTest(db, "geheime-testsleutel-ab12", doFetch);
    expect(JSON.stringify(status)).not.toContain("geheime-testsleutel");
    expect(status).toMatchObject({ connected: true, keyHint: "••••ab12", participantId: "0208:0123456789" });
  });

  it("weigert de sleutel van het eerste bedrijf, een account van een ander ondernemingsnummer en een sleutel die niet werkt; er wordt dan niets bewaard", async () => {
    const { db, state } = fakeDb();
    const { doFetch, calls } = fakePeppyrus({ "sleutel-ander-bedrijf": { participant: "0208:0840931404", inbox: [] } });
    await expect(connectPeppolTest(db, "sleutel-van-het-eerste-bedrijf", doFetch)).rejects.toThrow(/ander bedrijf/);
    expect(calls).toHaveLength(0);
    await expect(connectPeppolTest(db, "sleutel-ander-bedrijf", doFetch)).rejects.toThrow(/ander ondernemingsnummer/);
    await expect(connectPeppolTest(db, "onbekende-sleutel", doFetch)).rejects.toThrow(/weigert deze sleutel/);
    expect(state.row).toBeNull();
  });

  it("een testsleutel praat na het koppelen alleen met de testomgeving, ook als de live-omgeving van het eerste bedrijf aan staat, en nooit met diens sleutel", async () => {
    const { db, state } = fakeDb();
    const { doFetch, calls } = fakePeppyrus({ "eigen-testsleutel": { participant: "0208:0123456789", inbox: [] } });
    const status = await connectPeppolTest(db, "eigen-testsleutel", doFetch);
    expect(status.environment).toBe("test");
    expect(state.row.environment).toBe("test");
    // Bij het koppelen wordt één keer gelezen of de sleutel in de echte omgeving hoort; daarna nooit meer.
    expect(calls.filter((c) => c.url.startsWith(PEPPOL_LIVE_BASE)).map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${PEPPOL_LIVE_BASE}/organization/peppol`]);
    const before = calls.length;
    await sendPeppolTest(db, doFetch);
    await receivePeppolTest(db, doFetch);
    expect(calls.length - before).toBeGreaterThan(2);
    for (const c of calls.slice(before)) expect(c.url.startsWith(`${PEPPOL_TEST_BASE}/`)).toBe(true);
    for (const c of calls) expect(c.key).toBe("eigen-testsleutel");
    const source = readFileSync(path.resolve(__dirname, "../lib/tenant-peppol.server.ts"), "utf8");
    expect(source).not.toMatch(/PEPPYRUS_LIVE/);
  });

  it("een sleutel uit de echte omgeving wordt aanvaard en blijft bij de echte omgeving; de test raakt alleen de eigen testfactuur", async () => {
    const { db, state } = fakeDb();
    const acc = { participant: "0208:0123456789", inbox: [] as { id: string; xml: string }[], env: "live" as const };
    const { doFetch, calls } = fakePeppyrus({ "eigen-echte-sleutel": acc });
    const status = await connectPeppolTest(db, "eigen-echte-sleutel", doFetch);
    expect(status).toMatchObject({ connected: true, environment: "live", participantId: "0208:0123456789" });
    expect(state.row.environment).toBe("live");
    const sent = await sendPeppolTest(db, doFetch);
    // Een echte aankoopfactuur in hetzelfde postvak blijft ongelezen staan.
    acc.inbox.unshift({ id: "echt", xml: acc.inbox[0]!.xml.replaceAll(sent.number, "F-2026-001").replaceAll("0123456789", "0999999999") });
    const result = await receivePeppolTest(db, doFetch);
    expect(result).toMatchObject({ received: true, others: 1 });
    for (const c of calls) { expect(c.url.startsWith(`${PEPPOL_LIVE_BASE}/`)).toBe(true); expect(c.key).toBe("eigen-echte-sleutel"); }
    expect(calls.filter((c) => c.url.endsWith("/confirm")).map((c) => c.url)).toEqual([`${PEPPOL_LIVE_BASE}/message/m1/confirm`]);
    expect([...state.touched].sort()).toEqual(["settings", "tenant_peppol_tests"]);
  });

  it("testfactuur draagt de gegevens van het eigen bedrijf, en de ontvangst herkent alleen die factuur zonder iets bij aankopen te zetten", async () => {
    const { db, state } = fakeDb();
    const acc = { participant: "0208:0123456789", inbox: [] as { id: string; xml: string }[] };
    const { doFetch, calls } = fakePeppyrus({ "eigen-testsleutel": acc });
    await connectPeppolTest(db, "eigen-testsleutel", doFetch);
    const sent = await sendPeppolTest(db, doFetch);
    const own = acc.inbox[0]!.xml;
    expect(own).toContain("Fictief bv");
    expect(own).toContain("0123456789");
    expect(own).not.toMatch(/Riory|0840931404|Natveld|riory\.be/i);
    // Een vreemd bericht in hetzelfde postvak: blijft onbevestigd en telt niet als test.
    acc.inbox.unshift({ id: "vreemd", xml: own.replaceAll(sent.number, "F-2026-001").replaceAll("0123456789", "0999999999") });
    const result = await receivePeppolTest(db, doFetch);
    expect(result).toMatchObject({ received: true, others: 1 });
    expect(result.status.test?.receivedAt).toBeTruthy();
    const confirmed = calls.filter((c) => c.url.endsWith("/confirm")).map((c) => c.url);
    expect(confirmed).toEqual([`${PEPPOL_TEST_BASE}/message/m1/confirm`]);
    expect([...state.touched].sort()).toEqual(["settings", "tenant_peppol_tests"]);
  });

  it("zonder eigen testfactuur in het postvak is er geen ontvangst", async () => {
    expect(pickTestMessage([{ id: "a", invoiceNumber: "TEST-1", supplierVat: "BE0999999999" }], { number: "TEST-1", vat: "BE0123456789" })).toBeNull();
    expect(pickTestMessage([{ id: "a", invoiceNumber: "TEST-1", supplierVat: "BE0123456789" }], { number: null, vat: "BE0123456789" })).toBeNull();
    const { db } = fakeDb();
    const { doFetch } = fakePeppyrus({ "eigen-testsleutel": { participant: "0208:0123456789", inbox: [] } });
    await connectPeppolTest(db, "eigen-testsleutel", doFetch);
    await expect(receivePeppolTest(db, doFetch)).rejects.toThrow(/Verstuur eerst/);
    expect((await peppolTestStatus(db)).test).toBeNull();
  });

  it("twee bedrijven houden elk hun eigen sleutel en adres", async () => {
    const a = fakeDb(), b = fakeDb({ ...settings, company_name: "Tweede bv", company_vat: "BE0222333444" });
    const { doFetch } = fakePeppyrus({ "sleutel-a-0001": { participant: "0208:0123456789", inbox: [] }, "sleutel-b-0002": { participant: "0208:0222333444", inbox: [] } });
    await connectPeppolTest(a.db, "sleutel-a-0001", doFetch);
    await connectPeppolTest(b.db, "sleutel-b-0002", doFetch);
    await expect(connectPeppolTest(b.db, "sleutel-a-0001", doFetch)).rejects.toThrow(/ander ondernemingsnummer/);
    expect(a.state.row.participant_id).toBe("0208:0123456789");
    expect(b.state.row.participant_id).toBe("0208:0222333444");
  });

  it("de opslag is voor de app zelf onleesbaar en het eerste bedrijf krijgt er geen rij", () => {
    const sql = readFileSync(path.resolve(__dirname, "../../drizzle/migrations/0200_tenant_peppol_test.sql"), "utf8");
    expect(sql).toMatch(/REVOKE ALL ON public\.tenant_peppol_tests FROM PUBLIC, anon, authenticated/);
    expect(sql).not.toMatch(/GRANT[^;]*tenant_peppol_tests TO (anon|authenticated)/);
    expect(sql).toMatch(/AS RESTRICTIVE FOR ALL/);
    expect(sql).toMatch(/is_home\) THEN RAISE EXCEPTION/);
    const fns = readFileSync(path.resolve(__dirname, "../lib/tenant-peppol.functions.ts"), "utf8");
    expect(fns).not.toMatch(/client\.server/);
    expect(fns.match(/requireSupabaseAuth\]/g)?.length).toBe(5);
  });
});
