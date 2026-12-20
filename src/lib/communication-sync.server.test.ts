import { beforeEach, describe, expect, it, vi } from "vitest";
const gateMock = vi.hoisted(() => ({ telavoxGate: vi.fn(), isHomeTenant: vi.fn() }));
vi.mock("./communication-telavox.server", () => ({ telavoxGate: gateMock.telavoxGate }));
vi.mock("./tenant.server", () => ({ isHomeTenant: gateMock.isHomeTenant }));
import { requestWithRetry, runCommunicationSync, syncOutlookFolder, syncTelavoxCalls, type CallContext, type CommitInput, type Db, type MailContext, type SyncStore } from "./communication-sync.server";
import { buildEmailIndex, buildMappingIndex, type ContactMapping, type MatchCustomer } from "./communication-match";
import { internalMatcher, type SyncSource } from "./communication-sync";

const customers: MatchCustomer[] = [
  { id: "a", name: "Anna", email: "anna@example.be", phone: "0470 12 34 56" },
  { id: "b", name: "Bert", email: "bert@example.be", phone: "0471 00 00 00" },
  { id: "u", name: "Onbevestigd", email: "onbevestigd@example.be", phone: "0472 00 00 00" },
];
const mapping = (id: string, customer: string, kind: "email" | "phone", value: string, from = "2026-01-01T00:00:00Z"): ContactMapping => ({ id, customer_id: customer, kind, value, provenance: "admin_confirmed", valid_from: from, valid_until: null });
const mappingRows = [mapping("ma", "a", "email", "anna@example.be"), mapping("mb", "b", "email", "bert@example.be"), mapping("pa", "a", "phone", "+32470123456"), mapping("pb", "b", "phone", "+32471000000")];
const mappings = buildMappingIndex(mappingRows);
const mailCtx: MailContext = { index: buildEmailIndex(customers), mappings, isInternal: internalMatcher(["info@riory.be"]) };
const source = (o: Partial<SyncSource> = {}): SyncSource => ({ id: "src", provider: "outlook", account: "info@riory.be", folder: "inbox", verified_at: "2026-12-10T08:00:00Z", cursor: null, last_success_at: null, next_attempt_at: null, backfill_from: null, backfill_done_at: null, ...o });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const msg = (id: string, from: string) => ({ id, subject: `Mail ${id}`, from: { emailAddress: { address: from } }, receivedDateTime: "2026-12-15T10:00:00Z", webLink: `https://outlook.office365.com/owa/?ItemID=${id}` });
const link = (kind: "next" | "delta", token: string) => `https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages/delta?$${kind === "next" ? "skiptoken" : "deltatoken"}=${token}`;

/** In-memory stand-in for the database: same contract as the stored functions (dedupe on provider id, cursor moves only with a commit). */
function memoryStore() {
  const events = new Map<string, CommitInput["events"][number]>();
  const state = { cursor: null as string | null, failures: [] as { code: string; reset: boolean }[], commits: 0, removed: [] as string[], unverified: [] as string[] };
  const store: SyncStore = {
    async commit(_id, input) {
      let inserted = 0;
      for (const e of input.events) if (!events.has(e.provider_id)) { events.set(e.provider_id, e); inserted++; }
      state.removed.push(...input.removed); state.cursor = input.cursor; state.commits++;
      return { inserted, duplicates: input.events.length - inserted, rejected: 0 };
    },
    async fail(_id, code, reset = false) { state.failures.push({ code, reset }); if (reset) state.cursor = null; },
    async unverify(_id, code) { state.unverified.push(code); },
  };
  return { store, events, state };
}
const sleeps: number[] = [];
const deps = { now: () => new Date("2026-12-20T12:00:00Z"), sleep: async (ms: number) => { sleeps.push(ms); }, random: () => 0 };
beforeEach(() => { sleeps.length = 0; });

describe("verzoeken herhalen", () => {
  it("herhaalt na 429 en serverfouten, wacht minstens Retry-After en geeft dan het antwoord terug", async () => {
    const call = vi.fn().mockResolvedValueOnce(json({}, 429, { "retry-after": "7" })).mockResolvedValueOnce(json({}, 503)).mockResolvedValueOnce(json({ ok: 1 }));
    expect((await requestWithRetry(call, deps)).status).toBe(200);
    expect(call).toHaveBeenCalledTimes(3); expect(sleeps).toEqual([7000, 2000]);
  });
  it("herhaalt een afgewezen verzoek niet", async () => {
    const call = vi.fn().mockResolvedValue(json({}, 403));
    expect((await requestWithRetry(call, deps)).status).toBe(403); expect(call).toHaveBeenCalledTimes(1); expect(sleeps).toEqual([]);
  });
  it("stopt na een begrensd aantal pogingen", async () => {
    const call = vi.fn().mockResolvedValue(json({}, 500));
    expect((await requestWithRetry(call, deps)).status).toBe(500); expect(call).toHaveBeenCalledTimes(4); expect(sleeps).toEqual([1000, 2000, 4000]);
    const down = vi.fn().mockRejectedValue(new Error("offline"));
    await expect(requestWithRetry(down, deps)).rejects.toThrow("network"); expect(down).toHaveBeenCalledTimes(4);
  });
});

describe("Outlook-map synchroniseren", () => {
  it("loopt alle pagina's af, koppelt alleen eenduidige mails en bewaart de eindcursor", async () => {
    const m = memoryStore();
    const fetchGraph = vi.fn()
      .mockResolvedValueOnce(json({ value: [msg("m1", "anna@example.be"), msg("m2", "onbekend@example.be"), msg("m3", "collega@riory.be")], "@odata.nextLink": link("next", "p2") }))
      .mockResolvedValueOnce(json({ value: [msg("m4", "bert@example.be"), { id: "m0", "@removed": { reason: "deleted" } }], "@odata.deltaLink": link("delta", "end") }));
    const r = await syncOutlookFolder(source(), mailCtx, fetchGraph, m.store, deps);
    expect(r).toMatchObject({ ok: true, pages: 2, seen: 5, linked: 2, skipped: 2 });
    expect(decodeURIComponent(fetchGraph.mock.calls[0]![0])).toContain("receivedDateTime ge 2026-12-10T07:45:00Z");
    expect(fetchGraph.mock.calls[1]![0]).toBe("/me/mailFolders('inbox')/messages/delta?$skiptoken=p2");
    expect([...m.events.keys()]).toEqual(["m1", "m4"]);
    expect(m.events.get("m1")).toMatchObject({ customer_id: "a", direction: "inbound", status: "received", subject: "Mail m1", counterpart: "anna@example.be", match_source: "mapping:admin_confirmed", mapping_id: "ma", dedupe_key: null, web_link: "https://outlook.office365.com/owa/?ItemID=m1" });
    expect(Object.keys(m.events.get("m1")!)).not.toContain("body");
    expect(m.state.removed).toEqual(["m0"]); expect(m.state.cursor).toBe("/me/mailFolders('inbox')/messages/delta?$deltatoken=end");
  });
  it("gaat bij een volgende controle verder vanaf de bewaarde cursor en telt dezelfde mail niet dubbel", async () => {
    const m = memoryStore();
    const cursor = "/me/mailFolders('inbox')/messages/delta?$deltatoken=end";
    const page = () => json({ value: [msg("m1", "anna@example.be")], "@odata.deltaLink": link("delta", "end2") });
    await syncOutlookFolder(source({ cursor }), mailCtx, vi.fn().mockResolvedValueOnce(page()), m.store, deps);
    const fetchGraph = vi.fn().mockResolvedValueOnce(page());
    const r = await syncOutlookFolder(source({ cursor }), mailCtx, fetchGraph, m.store, deps);
    expect(fetchGraph).toHaveBeenCalledWith(cursor); expect(r).toMatchObject({ ok: true, linked: 0, duplicates: 1 }); expect(m.events.size).toBe(1);
  });
  it("houdt bij een fout halverwege de cursor op de laatst bewaarde pagina en wist niets", async () => {
    const m = memoryStore();
    const fetchGraph = vi.fn().mockResolvedValueOnce(json({ value: [msg("m1", "anna@example.be")], "@odata.nextLink": link("next", "p2") })).mockResolvedValue(json({ error: { code: "ErrorInternalServerError" } }, 500));
    const r = await syncOutlookFolder(source(), mailCtx, fetchGraph, m.store, deps);
    expect(r).toMatchObject({ ok: false, code: "http_500", linked: 1 });
    expect(m.state.cursor).toBe("/me/mailFolders('inbox')/messages/delta?$skiptoken=p2"); expect(m.events.size).toBe(1); expect(m.state.failures).toEqual([{ code: "http_500", reset: false }]);
    expect(fetchGraph).toHaveBeenCalledTimes(5);
  });
  it("bewaart niets en verplaatst niets bij een geweigerde of onverwachte reactie", async () => {
    for (const [res, code] of [[json({}, 403), "http_403"], [json({ value: "x" }), "bad_response"], [json({ value: [] }), "bad_response"], [json({ value: [], "@odata.nextLink": "https://evil.example/v1.0/me/mailFolders/inbox/messages/delta?x=1" }), "cursor_invalid"], [json({ type: "credential_expired" }, 401), "reconnect_required"]] as const) {
      const m = memoryStore();
      const r = await syncOutlookFolder(source({ cursor: "/me/mailFolders/inbox/messages/delta?$deltatoken=old" }), mailCtx, vi.fn().mockResolvedValue(res), m.store, deps);
      expect(r).toMatchObject({ ok: false, code }); expect(m.state.commits).toBe(0); expect(m.state.failures).toEqual([{ code, reset: false }]);
    }
  });
  it("begint bij een verlopen cursor opnieuw zonder de tijdlijn te wissen", async () => {
    const m = memoryStore();
    await m.store.commit("src", { events: [{ customer_id: "a", kind: "mail", direction: "inbound", status: "received", occurred_at: "2026-12-01T00:00:00Z", provider_id: "old", mapping_id: "ma", counterpart: "anna@example.be", match_source: "mapping:admin_confirmed" }], removed: [], cursor: "c", seen: 1, skipped: 0, backfillDone: false });
    for (const res of [json({}, 410), json({ error: { code: "SyncStateNotFound" } }, 400)]) {
      const r = await syncOutlookFolder(source({ cursor: "/me/mailFolders/inbox/messages/delta?$deltatoken=old" }), mailCtx, vi.fn().mockResolvedValue(res), m.store, deps);
      expect(r).toMatchObject({ ok: false, code: "cursor_reset" });
    }
    expect(m.state.cursor).toBeNull(); expect(m.events.size).toBe(1);
  });
  it("stopt na een begrensd aantal pagina's en gaat de volgende keer verder", async () => {
    const m = memoryStore(); let n = 0;
    const fetchGraph = vi.fn().mockImplementation(async () => json({ value: [], "@odata.nextLink": link("next", `p${++n}`) }));
    const r = await syncOutlookFolder(source(), mailCtx, fetchGraph, m.store, deps);
    expect(r).toMatchObject({ ok: true, pages: 20 }); expect(fetchGraph).toHaveBeenCalledTimes(20); expect(m.state.cursor).toContain("$skiptoken=p20");
  });
  it("legt een fout van de opslag vast als mislukte poging", async () => {
    const m = memoryStore(); m.store.commit = async () => { throw new Error("blocked"); };
    const r = await syncOutlookFolder(source(), mailCtx, vi.fn().mockResolvedValue(json({ value: [msg("m1", "anna@example.be")], "@odata.deltaLink": link("delta", "e") })), m.store, deps);
    expect(r).toMatchObject({ ok: false, code: "blocked" }); expect(m.events.size).toBe(0);
  });
});

describe("Telavox-gesprekken synchroniseren", () => {
  const ctx = (recordingsAllowed: boolean): CallContext => ({ customers, syndicusPhones: [], mappings, ownLines: new Set(["+3289123456"]), recordingsAllowed });
  const tel = () => source({ provider: "telavox", account: "+3289123456", folder: "calls", cursor: "2026-12-18" });
  const rec = (id: string, phone: string, key?: string) => ({ callId: id, isoDateTime: "2026-12-19T09:00:00Z", duration: 30, phoneNumber: phone, ...(key ? { recordedCallKey: key } : {}) });
  const fetcher = (byType: Record<string, unknown[]>) => vi.fn().mockImplementation(async (path: string) => json(byType[new URL(`https://x${path}`).searchParams.get("callType") ?? ""] ?? []));
  it("gebruikt alleen de gedocumenteerde gesprekshistoriek van de eigen lijn, per soort en per pagina", async () => {
    const m = memoryStore();
    const f = fetcher({ missed: [rec("c1", "0470123456")], incoming: [rec("c1", "0470123456", "rk1"), rec("c2", "0471000000", "rk2"), rec("c3", "anonymous")], outgoing: [rec("c4", "+32470123456"), rec("c5", "+3289123456"), { isoDateTime: "2026-12-19T09:00:00Z", phoneNumber: "0470123456" }] });
    const r = await syncTelavoxCalls(tel(), ctx(true), f, m.store, deps);
    expect(f.mock.calls.map((c) => c[0])).toEqual(["missed", "incoming", "outgoing"].map((t) => `/v1/extensions/users/me/calls/history?callType=${t}&fromDate=2026-12-18&toDate=2026-12-20&paginateBy=100,0`));
    expect(r).toMatchObject({ ok: true, seen: 7, linked: 3, skipped: 3 });
    expect(m.events.get("c1")).toMatchObject({ customer_id: "a", status: "missed", direction: "inbound", recording_ref: null });
    expect(m.events.get("c2")).toMatchObject({ customer_id: "b", status: "answered", recording_ref: "rk2", duration_seconds: 30, counterpart: "+32471000000" });
    expect(m.events.get("c4")).toMatchObject({ customer_id: "a", direction: "outbound" });
    expect(m.state.cursor).toBe("2026-12-19");
  });
  it("bewaart geen opnameverwijzing zolang het opnamebeleid niet bevestigd is", async () => {
    const m = memoryStore();
    await syncTelavoxCalls(tel(), ctx(false), fetcher({ incoming: [rec("c2", "0471000000", "rk2")] }), m.store, deps);
    expect(m.events.get("c2")!.recording_ref).toBeNull();
  });
  it("haalt volgende pagina's op zolang een pagina vol is", async () => {
    const m = memoryStore();
    const full = Array.from({ length: 100 }, (_v, i) => rec(`p${i}`, "0499999999"));
    const f = vi.fn().mockImplementation(async (path: string) => json(path.includes("callType=missed") && path.endsWith(",0") ? full : []));
    await syncTelavoxCalls(tel(), ctx(true), f, m.store, deps);
    expect(f.mock.calls.map((c) => c[0].split("paginateBy=")[1])).toEqual(["100,0", "100,1", "100,0", "100,0"]);
  });
  it("bewaart bij een fout niets en verplaatst de cursor niet", async () => {
    const m = memoryStore();
    const f = vi.fn().mockResolvedValueOnce(json([rec("c1", "0470123456")])).mockResolvedValue(json({}, 401));
    const r = await syncTelavoxCalls(tel(), ctx(true), f, m.store, deps);
    expect(r).toMatchObject({ ok: false, code: "http_401" }); expect(m.state.commits).toBe(0); expect(m.events.size).toBe(0); expect(m.state.failures).toEqual([{ code: "http_401", reset: false }]);
  });
  it("roept nooit opnemen, transcripties of het downloaden van audio aan", async () => {
    const m = memoryStore(); const f = fetcher({});
    await syncTelavoxCalls(tel(), ctx(true), f, m.store, deps);
    expect(f.mock.calls.every((c) => /^\/v1\/extensions\/users\/me\/calls\/history\?/.test(c[0]))).toBe(true);
  });
});

describe("alleen via een bevestigd contactgegeven", () => {
  it("koppelt geen adres dat alleen op de klantfiche staat, niets van vóór de bevestiging, en geeft de vaste berichtsleutel door", async () => {
    const m = memoryStore();
    const late = buildMappingIndex([...mappingRows.filter((r) => r.id !== "mb"), mapping("mb", "b", "email", "bert@example.be", "2026-12-16T00:00:00Z")]);
    const fetchGraph = vi.fn().mockResolvedValue(json({ value: [{ ...msg("m1", "anna@example.be"), internetMessageId: "<ABC@klant.test>" }, msg("m2", "onbevestigd@example.be"), msg("m3", "bert@example.be")], "@odata.deltaLink": link("delta", "end") }));
    const r = await syncOutlookFolder(source(), { ...mailCtx, mappings: late }, fetchGraph, m.store, deps);
    expect(r).toMatchObject({ ok: true, seen: 3, linked: 1, skipped: 2 });
    expect([...m.events.keys()]).toEqual(["m1"]);
    expect(m.events.get("m1")).toMatchObject({ mapping_id: "ma", dedupe_key: "mail:<abc@klant.test>" });
  });
  it("telt een bij het bewaren alsnog geweigerde koppeling als overgeslagen", async () => {
    const m = memoryStore();
    m.store.commit = async (_id, input) => ({ inserted: 0, duplicates: 0, rejected: input.events.length });
    const r = await syncOutlookFolder(source(), mailCtx, vi.fn().mockResolvedValue(json({ value: [msg("m1", "anna@example.be")], "@odata.deltaLink": link("delta", "end") })), m.store, deps);
    expect(r).toMatchObject({ ok: true, linked: 0, skipped: 1 });
  });
});

describe("geplande controle per bedrijf", () => {
  const TEL = { id: "tel", provider: "telavox", account: "+3289123456", folder: "calls", verified_at: "2026-12-10T08:00:00Z", identity_e164: "+3289123456", identity_verified_at: "2026-12-10T08:00:00Z", credential_fingerprint: "f".repeat(64), cursor: "2026-12-18", last_success_at: null, next_attempt_at: null, backfill_from: null, backfill_done_at: null };
  const SETTINGS = { sync_enabled: true, mail_allowlist: [], retention_days: 365, telavox_line_e164: "+3289123456", telavox_line_confirmed_at: "2026-12-01T00:00:00Z", recording_policy_confirmed_at: null };
  function fakeDb(o: { settings: unknown; sources?: unknown[]; mappingRows?: unknown[] }) {
    const reads: string[] = [], rpcs: { name: string; args: Record<string, unknown> }[] = [];
    const rows: Record<string, unknown[]> = { communication_sources: o.sources ?? [], customers, customer_contact_mappings: o.mappingRows ?? mappingRows, syndici: [] };
    const from = (table: string) => {
      reads.push(table);
      const b: Record<string, unknown> = {};
      for (const k of ["select", "order", "range"]) b[k] = () => b;
      b["maybeSingle"] = async () => ({ data: o.settings, error: null });
      b["then"] = (r: (v: unknown) => unknown) => Promise.resolve({ data: rows[table] ?? [], error: null }).then(r);
      return b;
    };
    const rpc = async (name: string, args: Record<string, unknown>) => { rpcs.push({ name, args }); return { data: name === "communication_retention_purge" ? 0 : { inserted: 0, duplicates: 0, rejected: 0 }, error: null }; };
    return { db: { from, rpc } as unknown as Db, reads, rpcs };
  }
  beforeEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.stubEnv("TELAVOX_CAPI_TOKEN", "test-only"); gateMock.isHomeTenant.mockResolvedValue(true); });

  it("doet niets voor een bedrijf zonder beleid of met automatisch koppelen uit: geen bronnen, geen klanten, geen aanbieder", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    for (const settings of [null, { ...SETTINGS, sync_enabled: false, retention_days: null }]) {
      const f = fakeDb({ settings, sources: [TEL] });
      expect(await runCommunicationSync(f.db, "t1", deps)).toEqual({ tenantId: "t1", ran: 0, ok: 0, failed: 0, blocked: 0, linked: 0, purged: 0 });
      expect(f.reads).toEqual(["communication_sync_settings"]); expect(f.rpcs).toEqual([]);
    }
    expect(fetchMock).not.toHaveBeenCalled(); expect(gateMock.telavoxGate).not.toHaveBeenCalled();
  });
  it("vraagt geen enkele aanbieder iets zolang er geen bevestigd contactgegeven is", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const f = fakeDb({ settings: SETTINGS, sources: [TEL], mappingRows: [] });
    expect(await runCommunicationSync(f.db, "t1", deps)).toMatchObject({ ran: 0, blocked: 1 });
    expect(fetchMock).not.toHaveBeenCalled(); expect(gateMock.telavoxGate).not.toHaveBeenCalled();
  });
  it("slaat een Telavox-bron zonder bewezen lijn of zonder sleutel over zonder ze aan te spreken", async () => {
    const f = fakeDb({ settings: SETTINGS, sources: [{ ...TEL, identity_verified_at: null }] });
    expect(await runCommunicationSync(f.db, "t1", deps)).toMatchObject({ ran: 0, blocked: 1 });
    vi.stubEnv("TELAVOX_CAPI_TOKEN", "");
    expect(await runCommunicationSync(fakeDb({ settings: SETTINGS, sources: [TEL] }).db, "t1", deps)).toMatchObject({ ran: 0, blocked: 1 });
    expect(gateMock.telavoxGate).not.toHaveBeenCalled();
  });
  it("bewijst de lijn opnieuw vóór elke gespreksopvraging en trekt de controle in als dat bewijs niet meer klopt", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    for (const code of ["telavox_identity_unproven", "telavox_credential_changed", "telavox_line_mismatch"]) {
      gateMock.telavoxGate.mockResolvedValueOnce({ ok: false, code, revoke: true });
      const f = fakeDb({ settings: SETTINGS, sources: [TEL] });
      expect(await runCommunicationSync(f.db, "t1", deps)).toMatchObject({ ran: 1, failed: 1, ok: 0, linked: 0 });
      expect(gateMock.telavoxGate).toHaveBeenLastCalledWith({ line: "+3289123456", stored: expect.objectContaining({ identity_e164: "+3289123456", credential_fingerprint: "f".repeat(64) }) });
      expect(f.rpcs.filter((r) => r.name !== "communication_retention_purge")).toEqual([{ name: "communication_source_unverify", args: { p_source: "tel", p_code: code } }]);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("leest gesprekken alleen via de toegang die de poort na het bewijs teruggeeft", async () => {
    const viaGate = vi.fn().mockImplementation(async () => json([])); const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    gateMock.telavoxGate.mockResolvedValue({ ok: true, fetch: viaGate, identity: { e164: "+3289123456", method: "test" }, fingerprint: "f".repeat(64) });
    const f = fakeDb({ settings: SETTINGS, sources: [TEL] });
    expect(await runCommunicationSync(f.db, "t1", deps)).toMatchObject({ ran: 1, ok: 1 });
    expect(viaGate).toHaveBeenCalledTimes(3); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("gebruikt de sleutel van het eerste bedrijf nooit voor een ander bedrijf", async () => {
    gateMock.isHomeTenant.mockResolvedValue(false);
    const f = fakeDb({ settings: SETTINGS, sources: [TEL] });
    expect(await runCommunicationSync(f.db, "t2", deps)).toMatchObject({ ran: 1, failed: 1 });
    expect(gateMock.telavoxGate).not.toHaveBeenCalled();
    expect(f.rpcs.some((r) => r.name === "communication_sync_fail" && r.args["p_code"] === "home_only")).toBe(true);
  });
});
