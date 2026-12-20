import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ isHomeUser: vi.fn(), adminDbForUser: vi.fn(), resolveTenantId: vi.fn(), isHomeTenant: vi.fn(), tenantSender: vi.fn(), telavoxGate: vi.fn(), setResponseHeader: vi.fn(), tenantMailboxes: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => { const chain = { middleware: () => chain, inputValidator: () => chain, handler: (h: unknown) => h }; return chain; } }));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.setResponseHeader }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/tenant.server", () => ({ isHomeUser: mocks.isHomeUser, adminDbForUser: mocks.adminDbForUser, resolveTenantId: mocks.resolveTenantId, isHomeTenant: mocks.isHomeTenant }));
vi.mock("@/lib/tenant-mailbox.server", () => ({ tenantSender: mocks.tenantSender }));
vi.mock("@/lib/communication-telavox.server", () => ({ telavoxGate: mocks.telavoxGate }));
vi.mock("@/lib/communication-sync.server", async (original) => ({ ...(await original<typeof import("./communication-sync.server")>()), tenantMailboxes: mocks.tenantMailboxes }));
import { confirmBulkTrustedContacts, confirmTrustedContact, listCommunicationTimeline, listTrustedContacts, playCommunicationRecording, previewBulkTrustedContacts, revokeTrustedContact, saveCommunicationPolicy, communicationSyncStatus, verifyCommunicationSources } from "./communication-timeline.functions";
import { MAX_RECORDING_BYTES, TIMELINE_PAGE_SIZE } from "./communication-sync";

type Run<I> = (args: { data: I; context: { userId: string; supabase: unknown } }) => Promise<unknown>;
const play = playCommunicationRecording as unknown as Run<{ eventId: string }>;
const list = listCommunicationTimeline as unknown as Run<{ customerId: string; cursor?: { occurredAt: string; id: string } | null; kind?: string; direction?: string }>;
const save = saveCommunicationPolicy as unknown as Run<{ mailAllowlist: string[]; retentionDays: number | null; recordingPolicyConfirmed: boolean; telavoxLineLabel: string; telavoxLine: string }>;
const status = communicationSyncStatus as unknown as Run<undefined>;
const verify = verifyCommunicationSources as unknown as Run<undefined>;
const contacts = listTrustedContacts as unknown as Run<{ customerId: string }>;
const confirm = confirmTrustedContact as unknown as Run<{ customerId: string; kind: "email" | "phone"; value: string }>;
const revoke = revokeTrustedContact as unknown as Run<{ mappingId: string }>;
const bulkPreview = previewBulkTrustedContacts as unknown as Run<undefined>;
const bulkConfirm = confirmBulkTrustedContacts as unknown as Run<{ confirm: true }>;
const eventId = "60da4909-f553-4eb1-b638-aa6efa4bc8de", sourceId = "70da4909-f553-4eb1-b638-aa6efa4bc8de";
const TOKEN = "test-only-telavox-token", LINE = "+3289123456";
const future = new Date(Date.now() + 86_400_000).toISOString();
type Decision = { allowed: boolean; reason: string | null; recording_ref: string | null; line: string | null; source_id: string | null };
const ALLOW: Decision = { allowed: true, reason: null, recording_ref: "rec key/1", line: LINE, source_id: sourceId };
const deny = (reason: string): Decision => ({ allowed: false, reason, recording_ref: null, line: null, source_id: null });

/** The signed-in user's own view (row-level security applies): what this user may see of the event, its source and the policy. */
function userDb(o: { admin?: boolean; event?: Record<string, unknown> | null; source?: Record<string, unknown> | null; settings?: Record<string, unknown> | null; tables?: Record<string, unknown[]> } = {}) {
  const single: Record<string, unknown> = {
    customer_communication_events: o.event === undefined ? { id: eventId, source_id: sourceId, kind: "call", recording_state: "available", provider_removed_at: null, expires_at: future } : o.event,
    communication_sources: o.source === undefined ? { id: sourceId, provider: "telavox", account: LINE, verified_at: "2026-12-01T00:00:00Z", identity_verified_at: "2026-12-01T00:00:00Z" } : o.source,
    communication_sync_settings: o.settings === undefined ? { recording_policy_confirmed_at: "2026-12-01T00:00:00Z", telavox_line_e164: LINE, telavox_line_confirmed_at: "2026-12-01T00:00:00Z", mail_allowlist: [] } : o.settings,
  };
  const calls: { table: string; op: string; args: unknown[] }[] = [];
  const rpc = vi.fn(async (name: string) => (name === "has_role" ? { data: o.admin ?? true, error: null } : { data: null, error: null }));
  const from = vi.fn((table: string) => {
    const b: Record<string, unknown> = {};
    for (const k of ["select", "eq", "neq", "or", "order", "limit", "range", "is"]) b[k] = (...args: unknown[]) => { calls.push({ table, op: k, args }); return b; };
    b["maybeSingle"] = async () => ({ data: single[table] ?? null, error: null });
    b["then"] = (r: (v: unknown) => unknown) => Promise.resolve({ data: o.tables?.[table] ?? [], error: null, count: (o.tables?.[table] ?? []).length }).then(r);
    return b;
  });
  return { rpc, from, calls };
}
/** The server's own connection, limited to the caller's company. */
function serviceDb(o: { decision?: Decision; stored?: Record<string, unknown> | null; rpcResult?: Record<string, { data: unknown; error: unknown }> } = {}) {
  const rpc = vi.fn(async (name: string, _args?: Record<string, unknown>) => {
    if (o.rpcResult?.[name]) return o.rpcResult[name]!;
    if (name === "communication_recording_access") return { data: [o.decision ?? ALLOW], error: null };
    return { data: null, error: null };
  });
  const from = vi.fn(() => { const b: Record<string, unknown> = {}; for (const k of ["select", "eq"]) b[k] = () => b; b["maybeSingle"] = async () => ({ data: o.stored === undefined ? { identity_e164: LINE, credential_fingerprint: "f".repeat(64) } : o.stored, error: null }); return b; });
  return { rpc, from };
}
const outcomes = (db: ReturnType<typeof serviceDb>) => db.rpc.mock.calls.filter((c) => c[0] === "communication_recording_outcome").map((c) => [c[1]!["p_outcome"], c[1]!["p_detail"]]);
const viaGate = vi.fn();
const audio = (bytes: BodyInit | null, headers: Record<string, string> = { "content-type": "audio/mpeg" }, status = 200) => new Response(bytes, { status, headers });
let service = serviceDb();
const useService = (o: Parameters<typeof serviceDb>[0] = {}) => { service = serviceDb(o); mocks.adminDbForUser.mockResolvedValue(service); return service; };
const ctx = (db: ReturnType<typeof userDb> = userDb(), userId = "admin") => ({ userId, supabase: db });

beforeEach(() => {
  vi.clearAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  vi.stubEnv("TELAVOX_CAPI_TOKEN", TOKEN); vi.stubGlobal("fetch", vi.fn(() => { throw new Error("mag niet rechtstreeks worden aangeroepen"); }));
  mocks.isHomeUser.mockResolvedValue(true); mocks.resolveTenantId.mockResolvedValue("tenant"); mocks.isHomeTenant.mockResolvedValue(true);
  mocks.tenantSender.mockImplementation(async (_t: string, purpose: string) => ({ home: true, address: purpose === "general" ? "info@riory.be" : purpose === "appointment" ? "afspraak@riory.be" : "boekhouding@riory.be" }));
  mocks.telavoxGate.mockResolvedValue({ ok: true, fetch: viaGate, identity: { e164: LINE, method: "test" }, fingerprint: "f".repeat(64) });
  mocks.tenantMailboxes.mockResolvedValue([]);
  useService();
});

describe("opname beluisteren", () => {
  it("weigert iemand die geen beheerder is, legt die poging vast en vraagt Telavox niets", async () => {
    useService({ decision: deny("not_admin") });
    const db = userDb({ admin: false });
    await expect(play({ data: { eventId }, context: ctx(db, "crew") })).rejects.toThrow(/Geen toegang tot opnames/);
    expect(service.rpc).toHaveBeenCalledWith("communication_recording_access", { p_event: eventId, p_actor: "crew" });
    expect(db.from).not.toHaveBeenCalled(); expect(mocks.telavoxGate).not.toHaveBeenCalled(); expect(viaGate).not.toHaveBeenCalled();
  });
  it("weigert ook als alleen de database de aanvrager zou toelaten", async () => {
    await expect(play({ data: { eventId }, context: ctx(userDb({ admin: false }), "crew") })).rejects.toThrow(/Geen toegang tot opnames/);
    expect(mocks.telavoxGate).not.toHaveBeenCalled();
  });
  it("vraagt de opnameverwijzing alleen via de serververbinding op, nooit met de aanmelding van de gebruiker", async () => {
    viaGate.mockResolvedValue(audio(new Uint8Array([73, 68, 51, 4])));
    const db = userDb();
    await play({ data: { eventId }, context: ctx(db) });
    expect(db.rpc.mock.calls.map((c) => c[0])).toEqual(["has_role"]);
    expect(db.calls.filter((c) => c.op === "select").map((c) => String(c.args[0])).join(",")).not.toMatch(/recording_ref|cursor|credential_fingerprint/);
  });
  it("vraagt Telavox niets wanneer de database de opname weigert", async () => {
    for (const [reason, text] of [["not_found", /niet gevonden/], ["policy_unconfirmed", /opnamebeleid/], ["unavailable", /niet meer beschikbaar/], ["no_recording", /geen opname/], ["expired", /bewaartermijn/], ["source_blocked", /blijven dicht/]] as const) {
      useService({ decision: deny(reason) });
      await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(text);
    }
    expect(mocks.telavoxGate).not.toHaveBeenCalled(); expect(viaGate).not.toHaveBeenCalled();
  });
  it("weigert wanneer de eigen controle van de server iets anders ziet dan de database, en legt dat vast", async () => {
    const cases: Parameters<typeof userDb>[0][] = [
      { event: null }, { event: { id: eventId, source_id: sourceId, kind: "call", recording_state: "available", provider_removed_at: null, expires_at: new Date(Date.now() - 1000).toISOString() } },
      { event: { id: eventId, source_id: sourceId, kind: "call", recording_state: "unavailable", provider_removed_at: null, expires_at: future } },
      { source: null }, { source: { id: sourceId, provider: "telavox", account: LINE, verified_at: null, identity_verified_at: null } },
      { source: { id: sourceId, provider: "telavox", account: "+32470000000", verified_at: "x", identity_verified_at: "x" } }, { source: { id: "another", provider: "telavox", account: LINE, verified_at: "x", identity_verified_at: "x" } },
      { settings: null }, { settings: { recording_policy_confirmed_at: null, telavox_line_e164: LINE, telavox_line_confirmed_at: "x" } }, { settings: { recording_policy_confirmed_at: "x", telavox_line_e164: "+32470000000", telavox_line_confirmed_at: "x" } },
    ];
    for (const c of cases) {
      const s = useService();
      await expect(play({ data: { eventId }, context: ctx(userDb(c)) })).rejects.toThrow(/kon niet worden geopend/);
      expect(outcomes(s)).toEqual([["recording_denied", "server_check"]]);
    }
    expect(mocks.telavoxGate).not.toHaveBeenCalled(); expect(viaGate).not.toHaveBeenCalled();
  });
  it("bewijst de lijn bij Telavox vóór de opname wordt opgevraagd, en blijft dicht als dat niet lukt of de sleutel wijzigde", async () => {
    for (const [code, revoke, text] of [["telavox_identity_unproven", true, /blijft Telavox dicht/], ["telavox_credential_changed", true, /sleutel is gewijzigd/], ["telavox_line_mismatch", true, /andere lijn/], ["secret_missing", false, /nog niet ingesteld/]] as const) {
      const s = useService(); mocks.telavoxGate.mockResolvedValueOnce({ ok: false, code, revoke });
      await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(text);
      expect(mocks.telavoxGate).toHaveBeenLastCalledWith({ line: LINE, stored: { identity_e164: LINE, credential_fingerprint: "f".repeat(64) } });
      expect(s.rpc.mock.calls.some((c) => c[0] === "communication_source_unverify")).toBe(revoke);
      expect(outcomes(s)).toEqual([["recording_denied", code]]);
    }
    expect(viaGate).not.toHaveBeenCalled();
  });
  it("gebruikt de sleutel van het eerste bedrijf nooit voor een ander bedrijf", async () => {
    mocks.isHomeUser.mockResolvedValue(false);
    await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/niet gekoppeld/);
    expect(mocks.telavoxGate).not.toHaveBeenCalled(); expect(outcomes(service)).toEqual([["recording_denied", "home_only"]]);
  });
  it("geeft de audio één keer door via het gedocumenteerde adres, zonder cache, sleutel, link of verwijzing in het antwoord", async () => {
    viaGate.mockResolvedValue(audio(new Uint8Array([73, 68, 51, 4]), { "content-type": "audio/mpeg; charset=binary" }));
    const out = await play({ data: { eventId }, context: ctx() }) as Record<string, string>;
    expect(out).toEqual({ mimeType: "audio/mpeg", base64: btoa("ID3\u0004") });
    expect(viaGate.mock.calls).toEqual([["/v1/extensions/users/calls/recordings/rec%20key%2F1"]]);
    expect(mocks.setResponseHeader.mock.calls).toEqual([["Cache-Control", "no-store, private"], ["Pragma", "no-cache"], ["X-Content-Type-Options", "nosniff"]]);
    expect(JSON.stringify(out)).not.toContain(TOKEN); expect(JSON.stringify(out)).not.toContain("rec key"); expect(outcomes(service)).toEqual([]);
  });
  it("zet ook bij een weigering de cache uit", async () => {
    useService({ decision: deny("not_found") });
    await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow();
    expect(mocks.setResponseHeader).toHaveBeenCalledWith("Cache-Control", "no-store, private");
  });
  it("markeert een bij Telavox verwijderde of geweigerde opname als niet meer beschikbaar", async () => {
    for (const code of [403, 404, 410]) {
      const s = useService(); viaGate.mockResolvedValueOnce(new Response("", { status: code }));
      await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/niet meer beschikbaar/);
      expect(outcomes(s)).toEqual([["recording_unavailable", `http_${code}`]]);
    }
  });
  it("weigert alles wat geen gedocumenteerd audiobestand is, zonder de inhoud te lezen", async () => {
    for (const type of ["text/html", "application/json", "audio/x-ms-wma", "application/octet-stream", "video/mp4", ""]) {
      const s = useService(); let read = false;
      const body = new ReadableStream<Uint8Array>({ pull(c) { read = true; c.enqueue(new Uint8Array(8)); c.close(); } }, { highWaterMark: 0 });
      viaGate.mockResolvedValueOnce(audio(body, type ? { "content-type": type } : {}));
      await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/geen audiobestand/);
      expect(read).toBe(false); expect(outcomes(s)).toEqual([["recording_failed", "mime"]]);
    }
  });
  it("weigert een te grote opname vóór ze in het geheugen staat, en een lege opname", async () => {
    let s = useService(); let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024 * 1024)); } }, { highWaterMark: 0 });
    viaGate.mockResolvedValueOnce(audio(endless));
    await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/te groot/);
    expect(pulled).toBeLessThanOrEqual(MAX_RECORDING_BYTES / (1024 * 1024) + 2); expect(outcomes(s)).toEqual([["recording_failed", "too_large"]]);
    s = useService(); viaGate.mockResolvedValueOnce(audio(new Uint8Array([1]), { "content-type": "audio/mpeg", "content-length": String(MAX_RECORDING_BYTES + 1) }));
    await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/te groot/);
    s = useService(); viaGate.mockResolvedValueOnce(audio(new Uint8Array([])));
    await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/lege opname/); expect(outcomes(s)).toEqual([["recording_failed", "empty"]]);
  });
  it("meldt een storing bij Telavox zonder de opname als verdwenen te markeren", async () => {
    const s = useService(); viaGate.mockResolvedValue(new Response("", { status: 400 }));
    await expect(play({ data: { eventId }, context: ctx() })).rejects.toThrow(/nu niet vrij/);
    expect(outcomes(s)).toEqual([["recording_failed", "http_400"]]);
  });
});

describe("tijdlijn per pagina", () => {
  const customerId = eventId;
  const row = (i: number) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, source_id: sourceId, kind: "mail", direction: "inbound", status: "received", occurred_at: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString(), subject: `Mail ${i}`, web_link: null, has_attachments: false, counterpart: "klant@example.be", duration_seconds: null, recording_state: "none", provider_removed_at: null });
  it("weigert iemand die geen beheerder is vóór er iets gelezen wordt", async () => {
    const db = userDb({ admin: false });
    await expect(list({ data: { customerId }, context: ctx(db, "crew") })).rejects.toThrow(/alleen de beheerder/);
    expect(db.from).not.toHaveBeenCalled();
  });
  it("geeft één pagina en de plaats waar de volgende begint, ook voorbij 500 items", async () => {
    const all = Array.from({ length: TIMELINE_PAGE_SIZE + 1 }, (_v, i) => row(i));
    const db = userDb({ tables: { customer_communication_events: all, communication_sources: [{ id: sourceId, account: "info@riory.be" }] } });
    const out = await list({ data: { customerId }, context: ctx(db) }) as { items: { id: string; account: string }[]; nextCursor: { occurredAt: string; id: string } | null };
    expect(out.items).toHaveLength(TIMELINE_PAGE_SIZE); expect(out.items[0]!.account).toBe("info@riory.be");
    expect(out.nextCursor).toEqual({ occurredAt: all[TIMELINE_PAGE_SIZE - 1]!.occurred_at, id: all[TIMELINE_PAGE_SIZE - 1]!.id });
    expect(db.calls.find((c) => c.op === "limit")!.args).toEqual([TIMELINE_PAGE_SIZE + 1]);
    expect(db.calls.some((c) => c.op === "or")).toBe(false);
  });
  it("gaat verder strikt na het laatste getoonde item en eindigt zonder volgende pagina", async () => {
    const db = userDb({ tables: { customer_communication_events: [row(700)] } });
    const cursor = { occurredAt: "2026-11-30T10:00:00.000Z", id: "00000000-0000-4000-8000-000000000049" };
    const out = await list({ data: { customerId, cursor }, context: ctx(db) }) as { items: unknown[]; nextCursor: unknown };
    expect(out.items).toHaveLength(1); expect(out.nextCursor).toBeNull();
    expect(db.calls.find((c) => c.op === "or")!.args).toEqual([`occurred_at.lt.${cursor.occurredAt},and(occurred_at.eq.${cursor.occurredAt},id.gt.${cursor.id})`]);
    expect(db.calls.filter((c) => c.op === "order").map((c) => c.args[0])).toEqual(["occurred_at", "id"]);
  });
  it("filtert in de database op soort en richting, en leest nooit een opnameverwijzing of inhoud", async () => {
    const filters = async (kind: string, direction = "all") => { const db = userDb(); await list({ data: { customerId, kind, direction }, context: ctx(db) }); return db.calls.filter((c) => c.table === "customer_communication_events" && ["eq", "neq"].includes(c.op)).map((c) => [c.op, ...c.args]); };
    expect(await filters("all")).toEqual([["eq", "customer_id", customerId]]);
    expect(await filters("mail", "outbound")).toEqual([["eq", "customer_id", customerId], ["eq", "kind", "mail"], ["eq", "direction", "outbound"]]);
    expect(await filters("missed")).toEqual([["eq", "customer_id", customerId], ["eq", "status", "missed"]]);
    expect(await filters("recording", "inbound")).toEqual([["eq", "customer_id", customerId], ["neq", "recording_state", "none"], ["eq", "direction", "inbound"]]);
    const db = userDb(); await list({ data: { customerId }, context: ctx(db) });
    expect(db.calls.filter((c) => c.op === "select").map((c) => String(c.args[0])).join(",")).not.toMatch(/recording_ref|body|cursor/);
  });
});

describe("verbindingen controleren", () => {
  it("vraagt Telavox geen gesprekken om de bron te controleren, en legt ze zonder bewijs van de lijn niet vast", async () => {
    mocks.telavoxGate.mockResolvedValue({ ok: false, code: "telavox_identity_unproven", revoke: false });
    const out = await verify({ data: undefined, context: ctx() }) as { provider: string; ok: boolean; reason: string }[];
    expect(out).toEqual([{ provider: "telavox", account: LINE, ok: false, reason: expect.stringMatching(/blijft Telavox dicht/) }]);
    expect(mocks.telavoxGate).toHaveBeenCalledWith({ line: LINE });
    expect(service.rpc).not.toHaveBeenCalled(); expect(viaGate).not.toHaveBeenCalled();
  });
  it("legt een Telavox-bron alleen vast met de door Telavox bewezen lijn en de vingerafdruk van de sleutel", async () => {
    await verify({ data: undefined, context: ctx() });
    expect(service.rpc.mock.calls).toEqual([["communication_source_verify", { p_tenant: "tenant", p_provider: "telavox", p_account: LINE, p_folder: "calls", p_by: "admin", p_identity_e164: LINE, p_identity_method: "test", p_fingerprint: "f".repeat(64) }]]);
    expect(viaGate).not.toHaveBeenCalled();
  });
  it("controleert Telavox niet voor een ander bedrijf of zonder bevestigde lijn", async () => {
    mocks.isHomeTenant.mockResolvedValue(false);
    expect(await verify({ data: undefined, context: ctx() })).toEqual([{ provider: "telavox", account: LINE, ok: false, reason: expect.stringMatching(/eerste bedrijf/) }]);
    expect(mocks.telavoxGate).not.toHaveBeenCalled();
    mocks.isHomeTenant.mockResolvedValue(true);
    await verify({ data: undefined, context: ctx(userDb({ settings: { mail_allowlist: [], telavox_line_e164: LINE, telavox_line_confirmed_at: null } })) });
    expect(mocks.telavoxGate).toHaveBeenLastCalledWith({ line: null });
  });
});

describe("vertrouwde contactgegevens", () => {
  const A = "00000000-0000-4000-8000-00000000000a", B = "00000000-0000-4000-8000-00000000000b", MAP = "00000000-0000-4000-8000-0000000000aa";
  const customers = [{ id: A, name: "Anna", email: "anna@example.be; gedeeld@example.be", billing_email: null, phone: "0470 12 34 56", contacts: [] }, { id: B, name: "Bert", email: "gedeeld@example.be", billing_email: null, phone: null, contacts: [] }];
  const db = (extra: Parameters<typeof userDb>[0] = {}) => userDb({ tables: { customers, syndici: [], customer_contact_mappings: [{ id: MAP, kind: "email", value: "anna@example.be", provenance: "admin_confirmed", evidence: null, valid_from: "2026-12-01T00:00:00Z", valid_until: null, ended_reason: null }, { id: "old", kind: "email", value: "oud@example.be", provenance: "admin_confirmed", evidence: null, valid_from: "2026-01-01T00:00:00Z", valid_until: "2026-06-01T00:00:00Z", ended_reason: "contact_changed" }] }, ...extra });
  it("weigert alles voor wie geen beheerder is, vóór er iets gelezen of geschreven wordt", async () => {
    const d = userDb({ admin: false });
    for (const run of [() => contacts({ data: { customerId: A }, context: ctx(d, "crew") }), () => confirm({ data: { customerId: A, kind: "email", value: "anna@example.be" }, context: ctx(d, "crew") }), () => revoke({ data: { mappingId: MAP }, context: ctx(d, "crew") }), () => bulkPreview({ data: undefined, context: ctx(d, "crew") }), () => bulkConfirm({ data: { confirm: true }, context: ctx(d, "crew") })])
      await expect(run()).rejects.toThrow(/alleen de beheerder/);
    expect(d.from).not.toHaveBeenCalled(); expect(mocks.adminDbForUser).not.toHaveBeenCalled();
  });
  it("toont per gegeven of het vertrouwd is, geblokkeerd is of nog bevestigd moet worden, en wat vroeger gold", async () => {
    const out = await contacts({ data: { customerId: A }, context: ctx(db()) }) as { value: string; mappingId: string | null; blocked: string | null; onRecord: boolean; endedReason: string | null }[];
    expect(out.map((c) => [c.value, c.mappingId, c.blocked, c.onRecord, c.endedReason])).toEqual([
      ["anna@example.be", MAP, null, true, null], ["gedeeld@example.be", null, "ambiguous", true, null], ["+32470123456", null, null, true, null], ["oud@example.be", "old", null, false, "contact_changed"],
    ]);
  });
  it("bevestigt alleen een eigen, uniek gegeven van de klantfiche, via de server en op naam van de beheerder", async () => {
    await confirm({ data: { customerId: A, kind: "phone", value: "+32470123456" }, context: ctx(db()) });
    expect(service.rpc.mock.calls).toEqual([["communication_contact_map", { p_tenant: "tenant", p_customer: A, p_kind: "phone", p_value: "+32470123456", p_by: "admin" }]]);
    useService();
    await expect(confirm({ data: { customerId: A, kind: "email", value: "vreemd@example.be" }, context: ctx(db()) })).rejects.toThrow(/staat niet/);
    await expect(confirm({ data: { customerId: A, kind: "email", value: "gedeeld@example.be" }, context: ctx(db()) })).rejects.toThrow(/andere klant/);
    await expect(confirm({ data: { customerId: "00000000-0000-4000-8000-0000000000ff", kind: "email", value: "anna@example.be" }, context: ctx(db()) })).rejects.toThrow(/Klant niet gevonden/);
    expect(service.rpc).not.toHaveBeenCalled();
  });
  it("geeft een weigering van de database in gewone taal door", async () => {
    useService({ rpcResult: { communication_contact_map: { data: null, error: { message: "CONTACT_CONFLICT" } } } });
    await expect(confirm({ data: { customerId: A, kind: "phone", value: "+32470123456" }, context: ctx(db()) })).rejects.toThrow(/andere klant/);
  });
  it("trekt alleen een koppeling in die de beheerder zelf kan zien", async () => {
    await expect(revoke({ data: { mappingId: MAP }, context: ctx(userDb()) })).rejects.toThrow(/niet gevonden/);
    expect(service.rpc).not.toHaveBeenCalled();
    const d = userDb(); (d.from as unknown as { mockImplementation: (f: unknown) => void }).mockImplementation(() => { const b: Record<string, unknown> = {}; for (const k of ["select", "eq"]) b[k] = () => b; b["maybeSingle"] = async () => ({ data: { id: MAP }, error: null }); return b; });
    await revoke({ data: { mappingId: MAP }, context: ctx(d) });
    expect(service.rpc.mock.calls).toEqual([["communication_contact_revoke", { p_mapping: MAP, p_by: "admin" }]]);
  });
  it("telt bij het eenmalig bevestigen alleen, en bevestigt pas op uitdrukkelijke vraag", async () => {
    useService({ rpcResult: { communication_contact_bulk_candidates: { data: [{ provenance: "portal_login", value: "a@x.be" }, { provenance: "paid_invoice_delivery", value: "b@x.be" }, { provenance: "paid_invoice_delivery", value: "c@x.be" }], error: null }, communication_contact_bulk_confirm: { data: 3, error: null } } });
    const preview = await bulkPreview({ data: undefined, context: ctx() });
    expect(preview).toEqual({ total: 3, portal: 1, invoice: 2 }); expect(JSON.stringify(preview)).not.toContain("@");
    expect(service.rpc.mock.calls.map((c) => c[0])).toEqual(["communication_contact_bulk_candidates"]);
    expect(await bulkConfirm({ data: { confirm: true }, context: ctx() })).toEqual({ confirmed: 3 });
    expect(service.rpc).toHaveBeenLastCalledWith("communication_contact_bulk_confirm", { p_tenant: "tenant", p_by: "admin" });
  });
});

describe("beleid", () => {
  const base = { retentionDays: 365, recordingPolicyConfirmed: false, telavoxLineLabel: "", telavoxLine: "" };
  it("laat alleen de eigen zakelijke mailboxen toe, geen privé- of vreemde mailbox", async () => {
    const db = userDb();
    for (const foreign of ["yordi@riory.be", "iemand@gmail.com", "info@anderbedrijf.be"])
      await expect(save({ data: { ...base, mailAllowlist: ["info@riory.be", foreign] }, context: { userId: "admin", supabase: db } })).rejects.toThrow(/geen zakelijke mailbox van dit bedrijf/);
    expect(db.rpc.mock.calls.some((c) => c[0] === "communication_policy_save")).toBe(false);
    await save({ data: { ...base, mailAllowlist: ["info@riory.be", "afspraak@riory.be", "boekhouding@riory.be"], telavoxLine: "089 12 34 56" }, context: { userId: "admin", supabase: db } });
    expect(db.rpc).toHaveBeenCalledWith("communication_policy_save", { p_mail_allowlist: ["info@riory.be", "afspraak@riory.be", "boekhouding@riory.be"], p_retention_days: 365, p_recording_policy: false, p_telavox_label: "", p_telavox_e164: "+3289123456" });
  });
  it("weigert een ongeldig lijnnummer", async () => {
    await expect(save({ data: { ...base, mailAllowlist: [], telavoxLine: "toestel 12" }, context: { userId: "admin", supabase: userDb() } })).rejects.toThrow(/ongeldig/);
  });
  it("geeft in de status nooit de sleutel of een cursor mee", async () => {
    const rows = [{ id: "s1", provider: "outlook", account: "info@riory.be", folder: "inbox", verified_at: null, last_attempt_at: null, last_success_at: null, last_error_code: "http_503", consecutive_failures: 2, next_attempt_at: null, alert_code: "http_503", alert_seen_at: null, seen_count: 4, linked_count: 1, skipped_count: 3, duplicate_count: 0, backfill_from: null, backfill_done_at: null }];
    const selects: string[] = [];
    const db = { rpc: userDb().rpc, from: (table: string) => { const b: Record<string, unknown> = {}; b["select"] = (cols: string) => { selects.push(cols); return b; }; b["order"] = () => b; b["is"] = () => b; b["maybeSingle"] = async () => ({ data: null, error: null }); b["then"] = (r: (v: unknown) => unknown) => Promise.resolve({ data: table === "communication_sources" ? rows : [], error: null }).then(r); return b; } };
    const out = await status({ data: undefined, context: { userId: "admin", supabase: db } }) as { enabled: boolean; telavoxSecretSet: boolean; sources: { blockers: string[]; alert: boolean; errorText: string }[] };
    expect(out.enabled).toBe(false); expect(out.telavoxSecretSet).toBe(true);
    expect(out.sources[0]).toMatchObject({ blockers: ["settings_missing"], alert: true, errorText: "De aanbieder antwoordde met fout 503." });
    expect(JSON.stringify(out)).not.toContain(TOKEN); expect(selects.join(",")).not.toMatch(/cursor|recording_ref/);
  });
});
