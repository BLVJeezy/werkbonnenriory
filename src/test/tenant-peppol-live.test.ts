import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PEPPOL_LIVE_BASE, PEPPOL_TEST_BASE } from "@/lib/tenant-peppol";
import { connectPeppolTest, livePeppolLink, receiveTenantPeppol, sendPeppolDocument, sendPeppolTest } from "@/lib/tenant-peppol.server";
import { PEPPOL_INVOICE_DOCUMENT, PEPPOL_INVOICE_PROCESS } from "@/lib/peppol-test-invoice";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const TENANT = "11111111-2222-3333-4444-555555555555";
const PREFIX = `t/${TENANT}/`;
const settings = { company_name: "Fictief bv", company_vat: "BE0123456789", company_street: "Proefstraat", company_house_number: "1", company_postal_code: "1000", company_city: "Brussel", company_email: "info@fictief.example", company_iban: null, company_bic: null, profile_fallback: false, vat_exempt: false };

/** Eén bedrijf: instellingen, zijn koppeling, zijn aankopen en zijn bestanden. */
function fakeDb() {
  const state = { row: null as Any, purchases: [] as Any[], files: [] as string[] };
  const from = (table: string) => {
    if (table === "settings") return { select: () => ({ maybeSingle: async () => ({ data: settings, error: null }) }) };
    if (table === "purchase_invoices") return { select: () => ({ eq: (_c: string, v: string) => ({ maybeSingle: async () => ({ data: state.purchases.find((p) => p.peppyrus_message_id === v) ?? null, error: null }) }) }) };
    if (table === "suppliers") return { update: () => ({ eq: () => ({ is: async () => ({ error: null }) }) }) };
    return {
      select: () => ({ maybeSingle: async () => ({ data: state.row, error: null }) }),
      insert: async (v: Any) => { state.row = { id: "r1", ...v }; return { error: null }; },
      update: (v: Any) => ({ eq: async () => { state.row = { ...state.row, ...v }; return { error: null }; } }),
    };
  };
  const storage = { from: () => ({ upload: async (p: string) => { state.files.push(p); return { error: null }; }, remove: async () => ({ error: null }) }) };
  const rpc = async (_name: string, args: Any) => { state.purchases.push(args.p_document); return { data: { action: "inserted" }, error: null }; };
  return { db: { from, storage, rpc } as Any, state };
}

function fakePeppyrus(key: string, env: "live" | "test") {
  const inbox: { id: string; xml: string; confirmed: boolean }[] = [];
  const calls: { url: string; key: string; method: string; body: Any }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const base = env === "live" ? PEPPOL_LIVE_BASE : PEPPOL_TEST_BASE;
  const doFetch = (async (input: Any, init?: Any) => {
    const url = String(input), method = init?.method ?? "GET";
    calls.push({ url, key: init?.headers?.["X-Api-Key"], method, body: init?.body ? JSON.parse(init.body) : null });
    if (init?.headers?.["X-Api-Key"] !== key || !url.startsWith(`${base}/`)) return json({}, 401);
    const p = url.slice(base.length);
    if (p === "/organization/peppol") return json({ participants: [{ participantId: "0208:0123456789", canReceive: true, isSender: true }] });
    if (p === "/message" && method === "POST") {
      const body = JSON.parse(init.body);
      if (body.recipient === "0208:0123456789") inbox.push({ id: `m${inbox.length + 1}`, confirmed: false, xml: new TextDecoder().decode(Uint8Array.from(atob(body.fileContent), (c) => c.charCodeAt(0))) });
      return json({ id: "sent" });
    }
    if (p.startsWith("/message/list")) return json(inbox.filter((m) => !m.confirmed).map((m) => ({ id: m.id })));
    const m = /^\/message\/([^/]+)(\/confirm|\/render.*)?$/.exec(p);
    const msg = inbox.find((x) => x.id === m?.[1]);
    if (msg && m?.[2] === "/confirm") { msg.confirmed = true; return json({}); }
    if (msg && m?.[2]) return json({});
    if (msg) return json({ fileContent: btoa(unescape(encodeURIComponent(msg.xml))) });
    return json({}, 404);
  }) as typeof fetch;
  return { doFetch, calls, inbox };
}

describe("echt versturen en ontvangen via de eigen Peppol-koppeling", () => {
  beforeEach(() => { vi.stubEnv("PEPPYRUS_API_KEY", "sleutel-van-het-eerste-bedrijf"); vi.stubEnv("PEPPYRUS_LIVE", "true"); });
  afterEach(() => vi.unstubAllEnvs());

  it("een testsleutel verstuurt of ontvangt nooit echte documenten", async () => {
    const { db, state } = fakeDb();
    const { doFetch, calls } = fakePeppyrus("eigen-testsleutel", "test");
    await connectPeppolTest(db, "eigen-testsleutel", doFetch);
    expect(await livePeppolLink(db)).toBeNull();
    const before = calls.length;
    expect(await receiveTenantPeppol(db, PREFIX, doFetch)).toBeNull();
    expect(calls.length).toBe(before);
    expect(state.purchases).toEqual([]);
  });

  it("zonder koppeling gebeurt er niets", async () => {
    const { db } = fakeDb();
    const { doFetch, calls } = fakePeppyrus("x", "live");
    expect(await livePeppolLink(db)).toBeNull();
    expect(await receiveTenantPeppol(db, PREFIX, doFetch)).toBeNull();
    expect(calls).toEqual([]);
  });

  it("een factuur vertrekt met de eigen sleutel, vanaf het eigen adres, in de echte omgeving", async () => {
    const { db } = fakeDb();
    const { doFetch, calls } = fakePeppyrus("eigen-echte-sleutel", "live");
    await connectPeppolTest(db, "eigen-echte-sleutel", doFetch);
    const link = await livePeppolLink(db);
    expect(link).toMatchObject({ environment: "live", senderId: "0208:0123456789" });
    await sendPeppolDocument(link!, { recipient: "0208:0999999999", processType: PEPPOL_INVOICE_PROCESS, documentType: PEPPOL_INVOICE_DOCUMENT, fileContent: "eA==" }, doFetch);
    const sent = calls.at(-1)!;
    expect(sent).toMatchObject({ url: `${PEPPOL_LIVE_BASE}/message`, method: "POST", key: "eigen-echte-sleutel" });
    expect(sent.body).toMatchObject({ sender: "0208:0123456789", recipient: "0208:0999999999", fileContent: "eA==" });
    expect(JSON.stringify(calls)).not.toContain("sleutel-van-het-eerste-bedrijf");
  });

  it("ontvangen aankoopfacturen komen bij de eigen aankopen en in de eigen bestandsmap; de eigen proeffactuur niet", async () => {
    const { db, state } = fakeDb();
    const { doFetch, calls, inbox } = fakePeppyrus("eigen-echte-sleutel", "live");
    await connectPeppolTest(db, "eigen-echte-sleutel", doFetch);
    const test = await sendPeppolTest(db, doFetch);
    // Een echte leverancier stuurt intussen een factuur.
    inbox.push({ id: "lev-1", confirmed: false, xml: inbox[0]!.xml.replaceAll(test.number, "F-2026-001").replaceAll("0123456789", "0999999999") });
    const result = await receiveTenantPeppol(db, PREFIX, doFetch);
    expect(result).toMatchObject({ imported: 1, skipped: 0, errors: [] });
    expect(state.purchases.map((p) => p.invoice_number)).toEqual(["F-2026-001"]);
    expect(state.purchases[0]).toMatchObject({ source: "peppol", status: "te_controleren", peppyrus_message_id: "lev-1" });
    expect(state.row.test_received_at).toBeTruthy();
    expect(state.files.length).toBeGreaterThan(0);
    for (const f of state.files) expect(f.startsWith(`${PREFIX}peppol/`)).toBe(true);
    expect(inbox.every((m) => m.confirmed)).toBe(true);
    for (const c of calls) { expect(c.url.startsWith(`${PEPPOL_LIVE_BASE}/`)).toBe(true); expect(c.key).toBe("eigen-echte-sleutel"); }
    // Tweede keer: niets dubbel.
    expect(await receiveTenantPeppol(db, PREFIX, doFetch)).toMatchObject({ imported: 0 });
    expect(state.purchases).toHaveLength(1);
  });

  it("zonder eigen bestandsmap wordt er niets opgehaald", async () => {
    const { db } = fakeDb();
    const { doFetch } = fakePeppyrus("eigen-echte-sleutel", "live");
    await connectPeppolTest(db, "eigen-echte-sleutel", doFetch);
    await expect(receiveTenantPeppol(db, "", doFetch)).rejects.toThrow(/Bestandsmap/);
  });

  it("de verzending van een ander bedrijf gebruikt nooit de sleutel op serverniveau", () => {
    const source = readFileSync(path.resolve(__dirname, "../lib/invoice-sending.server.ts"), "utf8");
    const own = source.slice(source.indexOf("if (ownLink && receiverId"), source.indexOf("} else if (home && peppolActive"));
    expect(own).toContain("sendPeppolDocument(ownLink");
    expect(own).not.toMatch(/peppyrusKey|PEPPYRUS_/);
    expect(source).toMatch(/const ownLink = home \? null :/);
  });

  it("een ander bedrijf leest aankoopmails alleen uit zijn eigen mailbox, na zijn eigen Peppol-postvak", async () => {
    const { importPurchaseInvoicesFromMail } = await import("@/lib/purchase-import.server");
    // Zonder eigen mailbox wordt er niets gelezen (nooit terugvallen op die van het eerste bedrijf).
    await expect(importPurchaseInvoicesFromMail({}, "sleutel", "ai", PREFIX)).rejects.toThrow(/Mailbox van het bedrijf ontbreekt/);
    // Een fout in het eigen Peppol-postvak houdt de mailbox tegen, zodat Peppol voorrang houdt.
    const receivePeppol = vi.fn(async () => ({ errors: ["postvak onbereikbaar"] }));
    await expect(importPurchaseInvoicesFromMail({}, "sleutel", "ai", PREFIX, { mailbox: "info@fictief.example", receivePeppol })).rejects.toThrow(/Peppol eerst controleren/);
    expect(receivePeppol).toHaveBeenCalledOnce();
    const source = readFileSync(path.resolve(__dirname, "../lib/purchase-import.server.ts"), "utf8");
    expect(source).toContain("assertInvoiceMailbox(await profile.json(), mailbox)");
    expect(source.match(/boekhouding@riory/g)).toBeNull();
  });
});
