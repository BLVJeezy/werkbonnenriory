import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ isHomeUser: vi.fn(), adminDbForUser: vi.fn(), resolveTenantId: vi.fn(), isHomeTenant: vi.fn(), tenantSender: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => { const chain = { middleware: () => chain, inputValidator: () => chain, handler: (h: unknown) => h }; return chain; } }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/tenant.server", () => ({ isHomeUser: mocks.isHomeUser, adminDbForUser: mocks.adminDbForUser, resolveTenantId: mocks.resolveTenantId, isHomeTenant: mocks.isHomeTenant }));
vi.mock("@/lib/tenant-mailbox.server", () => ({ tenantSender: mocks.tenantSender }));
import { listCommunicationTimeline, playCommunicationRecording, saveCommunicationPolicy, communicationSyncStatus } from "./communication-timeline.functions";

type Run<I> = (args: { data: I; context: { userId: string; supabase: unknown } }) => Promise<unknown>;
const play = playCommunicationRecording as unknown as Run<{ eventId: string }>;
const list = listCommunicationTimeline as unknown as Run<{ customerId: string }>;
const save = saveCommunicationPolicy as unknown as Run<{ mailAllowlist: string[]; retentionDays: number | null; recordingPolicyConfirmed: boolean; telavoxLineLabel: string; telavoxLine: string }>;
const status = communicationSyncStatus as unknown as Run<undefined>;
const eventId = "60da4909-f553-4eb1-b638-aa6efa4bc8de";
const TOKEN = "test-only-telavox-token";

function supabase(o: { admin?: boolean; decision?: { allowed: boolean; reason: string | null; recording_ref: string | null } } = {}) {
  const rpc = vi.fn(async (name: string) => {
    if (name === "has_role") return { data: o.admin ?? true, error: null };
    if (name === "communication_recording_open") return { data: [o.decision ?? { allowed: true, reason: null, recording_ref: "rec key/1" }], error: null };
    return { data: null, error: null };
  });
  const from = vi.fn(() => { throw new Error("mag niet gelezen worden"); });
  return { rpc, from };
}
const update = vi.fn();
beforeEach(() => {
  vi.clearAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  vi.stubEnv("TELAVOX_CAPI_TOKEN", TOKEN);
  mocks.isHomeUser.mockResolvedValue(true); mocks.resolveTenantId.mockResolvedValue("tenant"); mocks.isHomeTenant.mockResolvedValue(true);
  mocks.tenantSender.mockImplementation(async (_t: string, purpose: string) => ({ home: true, address: purpose === "general" ? "info@riory.be" : purpose === "appointment" ? "afspraak@riory.be" : "boekhouding@riory.be" }));
  const eq = vi.fn().mockResolvedValue({ error: null }); update.mockReturnValue({ eq });
  mocks.adminDbForUser.mockResolvedValue({ from: () => ({ update }) });
});

describe("opname beluisteren", () => {
  it("weigert iemand die geen beheerder is vóór er iets wordt opgevraagd", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    const db = supabase({ admin: false });
    await expect(play({ data: { eventId }, context: { userId: "crew", supabase: db } })).rejects.toThrow(/alleen de beheerder/);
    await expect(list({ data: { customerId: eventId }, context: { userId: "crew", supabase: db } })).rejects.toThrow(/alleen de beheerder/);
    expect(db.rpc).toHaveBeenCalledTimes(2); expect(db.from).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("vraagt Telavox niets wanneer de database de opname weigert", async () => {
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    for (const [reason, text] of [["not_found", /niet gevonden/], ["policy_unconfirmed", /opnamebeleid/], ["unavailable", /niet meer beschikbaar/], ["no_recording", /geen opname/]] as const)
      await expect(play({ data: { eventId }, context: { userId: "admin", supabase: supabase({ decision: { allowed: false, reason, recording_ref: null } }) } })).rejects.toThrow(text);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("geeft de audio één keer door via het gedocumenteerde adres, zonder sleutel, link of verwijzing in het antwoord", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(new Uint8Array([73, 68, 51, 4]), { status: 200, headers: { "content-type": "audio/mpeg" } })); vi.stubGlobal("fetch", fetchMock);
    const out = await play({ data: { eventId }, context: { userId: "admin", supabase: supabase() } }) as Record<string, string>;
    expect(out).toEqual({ mimeType: "audio/mpeg", base64: btoa("ID3\u0004") });
    expect(fetchMock).toHaveBeenCalledWith("https://admin.telavox.com/api/capi/v1/extensions/users/calls/recordings/rec%20key%2F1", { headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" } });
    expect(JSON.stringify(out)).not.toContain(TOKEN); expect(JSON.stringify(out)).not.toContain("rec key");
    expect(update).not.toHaveBeenCalled();
  });
  it("markeert een bij Telavox verwijderde of geweigerde opname als niet meer beschikbaar", async () => {
    for (const code of [403, 404, 410]) {
      update.mockClear(); vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: code })));
      await expect(play({ data: { eventId }, context: { userId: "admin", supabase: supabase() } })).rejects.toThrow(/niet meer beschikbaar/);
      expect(update).toHaveBeenCalledWith({ recording_state: "unavailable" });
    }
  });
  it("weigert wanneer de sleutel ontbreekt, voor een ander bedrijf, of als het antwoord geen audio is", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("<html>", { status: 200, headers: { "content-type": "text/html" } })); vi.stubGlobal("fetch", fetchMock);
    await expect(play({ data: { eventId }, context: { userId: "admin", supabase: supabase() } })).rejects.toThrow(/geen audiobestand/);
    mocks.isHomeUser.mockResolvedValue(false); fetchMock.mockClear();
    await expect(play({ data: { eventId }, context: { userId: "admin", supabase: supabase() } })).rejects.toThrow(/niet gekoppeld/);
    mocks.isHomeUser.mockResolvedValue(true); vi.stubEnv("TELAVOX_CAPI_TOKEN", "");
    await expect(play({ data: { eventId }, context: { userId: "admin", supabase: supabase() } })).rejects.toThrow(/niet gekoppeld/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("beleid", () => {
  const base = { retentionDays: 365, recordingPolicyConfirmed: false, telavoxLineLabel: "", telavoxLine: "" };
  it("laat alleen de eigen zakelijke mailboxen toe, geen privé- of vreemde mailbox", async () => {
    const db = supabase();
    for (const foreign of ["yordi@riory.be", "iemand@gmail.com", "info@anderbedrijf.be"])
      await expect(save({ data: { ...base, mailAllowlist: ["info@riory.be", foreign] }, context: { userId: "admin", supabase: db } })).rejects.toThrow(/geen zakelijke mailbox van dit bedrijf/);
    expect(db.rpc.mock.calls.some((c) => c[0] === "communication_policy_save")).toBe(false);
    await save({ data: { ...base, mailAllowlist: ["info@riory.be", "afspraak@riory.be", "boekhouding@riory.be"], telavoxLine: "089 12 34 56" }, context: { userId: "admin", supabase: db } });
    expect(db.rpc).toHaveBeenCalledWith("communication_policy_save", { p_mail_allowlist: ["info@riory.be", "afspraak@riory.be", "boekhouding@riory.be"], p_retention_days: 365, p_recording_policy: false, p_telavox_label: "", p_telavox_e164: "+3289123456" });
  });
  it("weigert een ongeldig lijnnummer", async () => {
    await expect(save({ data: { ...base, mailAllowlist: [], telavoxLine: "toestel 12" }, context: { userId: "admin", supabase: supabase() } })).rejects.toThrow(/ongeldig/);
  });
  it("geeft in de status nooit de sleutel of een cursor mee", async () => {
    const rows = [{ id: "s1", provider: "outlook", account: "info@riory.be", folder: "inbox", verified_at: null, last_attempt_at: null, last_success_at: null, last_error_code: "http_503", consecutive_failures: 2, next_attempt_at: null, alert_code: "http_503", alert_seen_at: null, seen_count: 4, linked_count: 1, skipped_count: 3, duplicate_count: 0, backfill_from: null, backfill_done_at: null }];
    const selects: string[] = [];
    const db = { rpc: supabase().rpc, from: (table: string) => { const b: Record<string, unknown> = {}; b["select"] = (cols: string) => { selects.push(cols); return b; }; b["order"] = () => b; b["maybeSingle"] = async () => ({ data: null, error: null }); b["then"] = (r: (v: unknown) => unknown) => Promise.resolve({ data: table === "communication_sources" ? rows : [], error: null }).then(r); return b; } };
    const out = await status({ data: undefined, context: { userId: "admin", supabase: db } }) as { enabled: boolean; telavoxSecretSet: boolean; sources: { blockers: string[]; alert: boolean; errorText: string }[] };
    expect(out.enabled).toBe(false); expect(out.telavoxSecretSet).toBe(true);
    expect(out.sources[0]).toMatchObject({ blockers: ["settings_missing"], alert: true, errorText: "De aanbieder antwoordde met fout 503." });
    expect(JSON.stringify(out)).not.toContain(TOKEN); expect(selects.join(",")).not.toMatch(/cursor|recording_ref/);
  });
});
