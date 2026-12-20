import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestWithRetry, syncOutlookFolder, syncTelavoxCalls, type CallContext, type CommitInput, type MailContext, type SyncStore } from "./communication-sync.server";
import { buildEmailIndex, type MatchCustomer } from "./communication-match";
import { internalMatcher, type SyncSource } from "./communication-sync";

const customers: MatchCustomer[] = [
  { id: "a", name: "Anna", email: "anna@example.be", phone: "0470 12 34 56", created_at: "2026-01-01T00:00:00Z" },
  { id: "b", name: "Bert", email: "bert@example.be", phone: "0471 00 00 00", created_at: "2026-01-01T00:00:00Z" },
];
const mailCtx: MailContext = { index: buildEmailIndex(customers), isInternal: internalMatcher(["info@riory.be"]) };
const source = (o: Partial<SyncSource> = {}): SyncSource => ({ id: "src", provider: "outlook", account: "info@riory.be", folder: "inbox", verified_at: "2026-12-10T08:00:00Z", cursor: null, last_success_at: null, next_attempt_at: null, backfill_from: null, backfill_done_at: null, ...o });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const msg = (id: string, from: string) => ({ id, subject: `Mail ${id}`, from: { emailAddress: { address: from } }, receivedDateTime: "2026-12-15T10:00:00Z", webLink: `https://outlook.office365.com/owa/?ItemID=${id}` });
const link = (kind: "next" | "delta", token: string) => `https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages/delta?$${kind === "next" ? "skiptoken" : "deltatoken"}=${token}`;

/** In-memory stand-in for the database: same contract as the stored functions (dedupe on provider id, cursor moves only with a commit). */
function memoryStore() {
  const events = new Map<string, CommitInput["events"][number]>();
  const state = { cursor: null as string | null, failures: [] as { code: string; reset: boolean }[], commits: 0, removed: [] as string[] };
  const store: SyncStore = {
    async commit(_id, input) {
      let inserted = 0;
      for (const e of input.events) if (!events.has(e.provider_id)) { events.set(e.provider_id, e); inserted++; }
      state.removed.push(...input.removed); state.cursor = input.cursor; state.commits++;
      return { inserted, duplicates: input.events.length - inserted };
    },
    async fail(_id, code, reset = false) { state.failures.push({ code, reset }); if (reset) state.cursor = null; },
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
    expect(m.events.get("m1")).toMatchObject({ customer_id: "a", direction: "inbound", status: "received", subject: "Mail m1", counterpart: "anna@example.be", match_source: "customer.email", web_link: "https://outlook.office365.com/owa/?ItemID=m1" });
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
    await m.store.commit("src", { events: [{ customer_id: "a", kind: "mail", direction: "inbound", status: "received", occurred_at: "2026-12-01T00:00:00Z", provider_id: "old", counterpart: "anna@example.be", match_source: "customer.email" }], removed: [], cursor: "c", seen: 1, skipped: 0, backfillDone: false });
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
  const ctx = (recordingsAllowed: boolean): CallContext => ({ customers, syndicusPhones: [], createdAt: mailCtx.index.createdAt, ownLines: new Set(["+3289123456"]), recordingsAllowed });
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
