import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { customerIssued, DeliveryRejected, issueBlock, isRejection } from "@/lib/invoice-issue";

/** Geen enkele echte mail of Peppol: mailbox, bijlagen, opslag en fetch zijn nagebootst; de verzendcode zelf is echt. */
const mail = vi.hoisted(() => ({ outcome: "ok" as "ok" | "voor" | "geweigerd" | "onzeker", posted: 0, payloads: [] as unknown[], delay: null as null | (() => void) }));
vi.mock("@/lib/tenant-mailbox.server", () => ({
  sendFromTenantMailbox: async (_t: string, payload: unknown, before?: () => Promise<void>) => {
    if (mail.outcome === "voor") throw new Error("Koppel eerst de mailbox");
    mail.delay?.();
    await before?.();
    mail.posted++; mail.payloads.push(payload);
    if (mail.outcome === "geweigerd") throw new DeliveryRejected("Mail versturen mislukt [400]");
    if (mail.outcome === "onzeker") throw new Error("Mail versturen mislukt [504]");
  },
}));
vi.mock("@/lib/tenant.server", () => ({ isHomeTenant: async () => true, resolveTenantId: async () => "t" }));
vi.mock("@/lib/invoice-pdf", () => ({ createInvoicePdf: async () => new Uint8Array([1]) }));
vi.mock("@/integrations/supabase/client.server", () => ({ get supabaseAdmin() { return store.client; } }));

type Row = Record<string, unknown>;
/** Kleine nabootsing van de databaseclient met echte filters, zodat vergrendeling en hercontrole meetellen. */
const store = vi.hoisted(() => {
  const s = { tables: {} as Record<string, Record<string, unknown>[]>, fail: null as null | ((table: string, patch: Record<string, unknown>) => boolean), client: null as unknown };
  const from = (table: string) => {
    const filters: ((r: Record<string, unknown>) => boolean)[] = []; let patch: Record<string, unknown> | null = null, insert: Record<string, unknown> | null = null;
    const run = () => {
      const rows = (s.tables[table] ??= []);
      if (insert) { const r = { id: `d${rows.length + 1}`, status: "prepared", created_at: new Date().toISOString(), ...insert }; rows.push(r); return { data: [r], error: null }; }
      if (patch && s.fail?.(table, patch)) return { data: null, error: { message: "opslag mislukt" } };
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (patch) hit.forEach((r) => Object.assign(r, patch));
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const one = async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; };
    const q: Record<string, unknown> = {
      select: () => q, order: () => q, limit: () => q,
      update: (p: Record<string, unknown>) => { patch = p; return q; }, insert: (p: Record<string, unknown>) => { insert = p; return q; },
      eq: (k: string, v: unknown) => { if (k !== "tenant_id") filters.push((r) => r[k] === v); return q; }, neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return q; },
      is: (k: string, v: unknown) => { filters.push((r) => (r[k] ?? null) === v); return q; }, in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return q; },
      gt: (k: string, v: string) => { filters.push((r) => String(r[k]) > v); return q; },
      or: () => { filters.push((r) => !r["delivery_lock_until"] || String(r["delivery_lock_until"]) < new Date().toISOString()); return q; },
      single: one, maybeSingle: one, then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
    };
    return q;
  };
  s.client = { from, rpc: () => from("settings") };
  return s;
});
vi.mock("@/lib/tenant-settings", () => ({ ownSettings: (q: unknown) => q }));
import { sendOne } from "@/lib/invoice-sending.server";

const T31 = "2026-12-31T10:00:00Z", T1 = "2026-12-31T23:00:00Z";
const at = (utc: string) => vi.setSystemTime(new Date(utc));
const customer = { name: "Fictief", email: "klant@example.com", address: null, siteAddress: null, street: "Teststraat", houseNumber: "1", postalCode: "3740", city: "Bilzen", vatNumber: null as string | null };
const put = (o: Row = {}) => { const r: Row = { id: "i", tenant_id: "t", number: "20261088", kind: "factuur", status: "concept", issue_date: "2026-12-31", due_date: "2027-01-14", customer, lines: [{ description: "Werk", quantity: 1, unit: "u", unitPrice: 100, amount: 100 }], vat_rate: 21, net: 100, vat: 21, total: 121, paid_amount: 0, ...o }; store.tables["invoices"] = [r]; return r; };
const send = () => sendOne(store.client, { ...store.tables["invoices"]![0] });
const setPeppol = (on: boolean) => { store.tables["settings"] = [{ peppol_active: on, company_name: "Fictief BV", company_vat: "BE0123456749", profile_fallback: true }]; };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); at(T31); vi.stubGlobal("fetch", fetchMock); vi.stubEnv("PEPPYRUS_API_KEY", "nep");
  fetchMock.mockReset(); Object.assign(mail, { outcome: "ok", posted: 0, payloads: [], delay: null }); store.tables = {}; store.fail = null; setPeppol(true);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("eerste uitreiking of kopie", () => {
  const draft = { issue_date: "2026-12-31", status: "concept" };
  it("mag alleen op de factuurdatum zelf, ook binnen hetzelfde jaar", () => {
    expect(issueBlock(draft, "2026-12-31")).toBeNull();
    expect(issueBlock(draft, "2027-01-01")).toMatchObject({ kind: "datum", text: expect.stringContaining("Controleer eerst of de factuur al aan de klant uitgereikt werd") });
    expect(issueBlock({ ...draft, issue_date: "2026-12-29" }, "2026-12-30")).toMatchObject({ kind: "datum" });
    expect(issueBlock({ ...draft, status: "fout" }, "2027-01-01")?.text).not.toMatch(/creditnota|Verwijder/);
  });
  it("OkiOki alleen is geen uitreiking; mail, Peppol, post en een bevestiging wel", () => {
    expect(customerIssued({ ...draft, okioki_sent_at: T31 })).toBe(false); expect(customerIssued({ ...draft, status: "verzonden", okioki_sent_at: T31 })).toBe(false);
    expect(issueBlock({ ...draft, okioki_sent_at: T31 }, "2027-01-01")).toMatchObject({ kind: "datum", text: expect.stringContaining("OkiOki") });
    for (const o of [{ pdf_sent_at: T31 }, { peppol_sent_at: T31 }, { post_sent_at: T31 }, { issue_review: "uitgereikt" }, { status: "verzonden" }]) expect(issueBlock({ ...draft, ...o }, "2027-01-01")).toBeNull();
  });
  it("na de controle 'niet uitgereikt' geeft het geen verwijderadvies bij een kopie of betaling", () => {
    const r = { ...draft, issue_review: "niet_uitgereikt" };
    expect(issueBlock(r, "2027-01-01")?.text).toContain("Verwijder dit concept zelf");
    for (const o of [{ okioki_sent_at: T31 }, { paid_amount: 121 }]) expect(issueBlock({ ...r, ...o }, "2027-01-01")?.text).toMatch(/overleg eerst met de boekhouder/);
    expect(issueBlock(r, "2026-12-31")).toBeNull();
  });
  it("alleen een duidelijke weigering is geen onzekere uitkomst", () => { expect([400, 404, 429].every(isRejection)).toBe(true); expect([408, 500, 502, 504].some(isRejection)).toBe(false); });
});

describe("verzenden", () => {
  it("zelfde dag: één mail, bewijs bewaard, tweede keer niets", async () => {
    const r = put(); expect(await send()).toMatchObject({ ok: true, via: "email" });
    expect(r).toMatchObject({ status: "verzonden", issue_date: "2026-12-31", number: "20261088" }); expect(r["pdf_sent_at"]).toBeTruthy();
    at(T1); expect(await send()).toMatchObject({ ok: true }); expect(mail.posted).toBe(1);
  });
  it.each([["1 januari", {}, T1], ["de volgende dag in hetzelfde jaar", { issue_date: "2026-12-30" }, T31], ["alleen OkiOki op 31/12", { okioki_sent_at: T31 }, T1], ["mislukt op 31/12", { status: "fout" }, T1]])("eerste verzending op een andere dag vertrekt niet en wijzigt niets: %s", async (_n, o, now) => {
    const before = { ...put(o as Row) }; at(now);
    expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("Controleer eerst of de factuur al aan de klant uitgereikt werd") });
    expect(store.tables["invoices"]![0]).toEqual(before); expect(mail.posted).toBe(0); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("middernacht tijdens de verzending: opnieuw nagekeken vlak vóór de mail, niets verstuurd", async () => {
    at("2026-12-31T22:59:59Z"); const r = put(); mail.delay = () => at(T1);
    expect(await send()).toMatchObject({ ok: false }); expect(mail.posted).toBe(0);
    expect(r).toMatchObject({ status: "concept", delivery_lock_until: null }); expect(r["auto_send_started_at"] ?? null).toBeNull();
    // Er is zeker niets vertrokken: dat telt later niet als onzekere poging.
    expect(store.tables["document_deliveries"]![0]!["status"]).toBe("failed");
  });
  it("gebruikt de actuele rij: intussen door de beheerder als uitgereikt bevestigd", async () => {
    const r = put(); const stale = { ...r }; Object.assign(r, { status: "verzonden", issue_review: "uitgereikt" });
    expect(await sendOne(store.client, stale)).toMatchObject({ ok: false }); expect(mail.posted).toBe(0);
  });
  it.each(["voor", "geweigerd"] as const)("zekere mislukking (%s): zelfde dag opnieuw proberen mag", async (outcome) => {
    const r = put(); mail.outcome = outcome; const n = outcome === "voor" ? 0 : 1;
    expect(await send()).toMatchObject({ ok: false }); expect(mail.posted).toBe(n); expect(r["status"]).toBe("fout"); expect(r["auto_send_started_at"] ?? null).toBeNull();
    mail.outcome = "ok"; expect(await send()).toMatchObject({ ok: true }); expect(mail.posted).toBe(n + 1);
  });
  it("onzekere uitkomst: geblokkeerd tot nagekeken, nooit blind herhaald", async () => {
    const r = put(); mail.outcome = "onzeker";
    expect(await send()).toMatchObject({ ok: false, error: expect.stringMatching(/Controleer eerst.*onzeker/) }); expect(r["auto_send_started_at"]).toBeTruthy();
    mail.outcome = "ok"; expect(await send()).toMatchObject({ ok: false }); expect(mail.posted).toBe(1);
    // De beheerder keek na dat er niets vertrok (review_invoice_issue): zelfde dag opnieuw mag.
    at("2026-12-31T11:00:00Z"); Object.assign(r, { auto_send_started_at: null, status: "concept", issue_review: "niet_uitgereikt", issue_review_at: new Date().toISOString() });
    expect(await send()).toMatchObject({ ok: true }); expect(mail.posted).toBe(2);
  });
  it("mail aanvaard maar niet opgeslagen: ook onzeker, geen tweede mail", async () => {
    put(); store.fail = (_t, p) => "pdf_sent_at" in p; expect(await send()).toMatchObject({ ok: false }); store.fail = null;
    expect(await send()).toMatchObject({ ok: false }); expect(mail.posted).toBe(1);
  });
  it("oude poging zonder vastgelegde uitkomst telt als onzeker", async () => {
    const r = put({ status: "fout" }); store.tables["document_deliveries"] = [{ id: "d", document_id: "i", document_type: "factuur", status: "uncertain", created_at: "2026-12-31T08:00:00Z" }];
    expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("niet bevestigd") }); expect(mail.posted).toBe(0); expect(r["auto_send_started_at"]).toBe("2026-12-31T08:00:00Z");
  });
  it.each([["factuurdatum zelf", T31], ["1 januari", T1]])("status verzonden met alleen een boekhoudkopie: geblokkeerd en ongewijzigd op %s", async (_n, now) => {
    const before = { ...put({ status: "verzonden", sent_via: "okioki", okioki_sent_at: T31, sent_at: T31 }) }; at(now);
    expect(issueBlock(before as never)).toMatchObject({ kind: "onzeker", text: expect.stringContaining("geen bewijs") });
    expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("Controleer eerst") });
    expect(store.tables["invoices"]![0]).toEqual(before); expect(mail.posted).toBe(0); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("gewone verzending bereikt die toestand niet: OkiOki wordt pas na de klantmail genoteerd", async () => {
    setPeppol(false); const r = put(); store.fail = (_t, p) => "pdf_sent_at" in p;
    expect(await send()).toMatchObject({ ok: false }); expect(r["okioki_sent_at"] ?? null).toBeNull(); expect(r["status"]).toBe("fout");
  });
  it.each(["voor", "geweigerd", "onzeker"] as const)("contractfactuur na mislukking (%s): de cron probeert niet opnieuw", async (outcome) => {
    const r = put({ contract_id: "c" }); mail.outcome = outcome; await send(); const n = mail.posted; expect(r["auto_send_started_at"]).toBeTruthy();
    mail.outcome = "ok"; expect(await send()).toMatchObject({ ok: false }); expect(mail.posted).toBe(n);
  });
  it("contractfactuur met aanvaarde mail blijft gewoon afwerken, ook met markering", async () => {
    const r = put({ contract_id: "c", status: "fout", pdf_sent_at: T31, auto_send_started_at: T31 });
    expect(await send()).toMatchObject({ ok: true }); expect(mail.posted).toBe(0); expect(r["status"]).toBe("verzonden");
  });
  it("OkiOki kreeg al een kopie: de klant krijgt zijn eerste mail, OkiOki geen tweede", async () => {
    setPeppol(false); const r = put({ okioki_sent_at: "2026-12-31T08:00:00Z" });
    expect(await send()).toMatchObject({ ok: true }); expect(mail.posted).toBe(1); expect(JSON.stringify(mail.payloads)).not.toContain("okioki.app"); expect(r["okioki_sent_at"]).toBe("2026-12-31T08:00:00Z");
  });
  describe("alleen via Peppol, zonder mailadres", () => {
    const peppol = (answer: () => Promise<Response>) => fetchMock.mockImplementation((url: string) => String(url).endsWith("/message") ? answer() : Promise.resolve(new Response("{}", { status: 200 })));
    const posts = () => fetchMock.mock.calls.filter((c) => String(c[0]).endsWith("/message")).length;
    const target = { customer: { ...customer, email: null, vatNumber: "BE0999999922" } };
    it("aanvaard = uitgereikt", async () => { const r = put(target); peppol(async () => new Response("{}")); expect(await send()).toMatchObject({ ok: true, via: "peppol" }); expect(r["peppol_sent_at"]).toBeTruthy(); });
    it("geweigerd: opnieuw mag; time-out: geblokkeerd", async () => {
      const r = put(target); peppol(async () => new Response("fout", { status: 422 })); expect(await send()).toMatchObject({ ok: false }); expect(r["auto_send_started_at"]).toBeNull();
      peppol(async () => { throw new Error("time-out"); }); expect(await send()).toMatchObject({ ok: false, error: expect.stringContaining("onzeker") }); expect(posts()).toBe(2);
      peppol(async () => new Response("{}")); expect(await send()).toMatchObject({ ok: false }); expect(posts()).toBe(2);
    });
  });
  it("mail op 31/12 aanvaard, afwerking op 1/1: geen tweede klantmail en dezelfde factuurdatum", async () => {
    const r = put({ status: "fout", pdf_sent_at: T31 }); at(T1);
    expect(await send()).toMatchObject({ ok: true }); expect(mail.posted).toBe(0); expect(r).toMatchObject({ status: "verzonden", issue_date: "2026-12-31" });
  });
});
