import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ adminDbForUser: vi.fn(), verifiedTenantMailKey: vi.fn(), issueCrewInvitation: vi.fn(), issueEmployeeInvitation: vi.fn(), callAsAppUser: vi.fn(), appUserReconnectRequired: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ createServerFn: () => { const c = { middleware: () => c, inputValidator: () => c, handler: (h: unknown) => h }; return c; } }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("./tenant.server", () => ({ adminDbForUser: mocks.adminDbForUser }));
vi.mock("./tenant-mailbox.server", () => ({ verifiedTenantMailKey: mocks.verifiedTenantMailKey }));
vi.mock("./crew-invitation.server", () => ({ issueCrewInvitation: mocks.issueCrewInvitation, issueEmployeeInvitation: mocks.issueEmployeeInvitation }));
vi.mock("@/integrations/lovable/appUserConnector", () => ({ callAsAppUser: mocks.callAsAppUser, appUserReconnectRequired: mocks.appUserReconnectRequired }));
import { sendLoginInvitationEmail } from "./login-invitation-email.functions";
import type { LoginInvitationKind } from "./login-invitation-email";
const input = { id: "60da4909-f553-4eb1-b638-aa6efa4bc8de", kind: "crew" as LoginInvitationKind, email: "person@example.be" };
type Handler = (args: { data: typeof input; context: { userId: string; supabase: { rpc: ReturnType<typeof vi.fn> } } }) => Promise<unknown>;
const run = sendLoginInvitationEmail as unknown as Handler;
function fixture() {
  const state = { person: { id: input.id, name: "M&M agro", user_id: "crew-user", tenant_id: "own-tenant", external_planning: false, active: true } as Record<string, unknown> | null, role: "admin", global: false };
  const filters: unknown[] = [];
  const getUserById = vi.fn().mockResolvedValue({ data: { user: { email: input.email, last_sign_in_at: "2026-12-01" } }, error: null });
  const generateLink = vi.fn().mockResolvedValue({ data: { properties: { hashed_token: "a".repeat(64) } }, error: null });
  const db = { auth: { admin: { getUserById, generateLink } }, from: vi.fn((table: string) => { let role: unknown; const b = { select: () => b, eq: (column: string, value: unknown) => { if (column === "role") role = value; filters.push([table, column, value]); return b; }, maybeSingle: async () => ({ data: table === "settings" ? { company_name: "Eigen bedrijf" } : table === "platform_admins" ? state.global ? { user_id: input.id } : null : table === "user_roles" ? role === state.role ? { user_id: input.id, tenant_id: "own-tenant" } : null : state.person, error: null }) }; return b; }) };
  mocks.adminDbForUser.mockResolvedValue(db);
  mocks.verifiedTenantMailKey.mockResolvedValue({ key: "test-key", address: "eigen@example.be" });
  mocks.issueCrewInvitation.mockResolvedValue({ setupUrl: "https://werkbonnenriory.lovable.app/ploeg-uitnodiging#" + "a".repeat(64) });
  mocks.issueEmployeeInvitation.mockImplementation(mocks.issueCrewInvitation);
  mocks.callAsAppUser.mockResolvedValue({ ok: true, status: 202 });
  mocks.appUserReconnectRequired.mockResolvedValue(false);
  return { state, db, filters, generateLink, getUserById, context: { userId: "admin-user", supabase: { rpc: vi.fn().mockResolvedValue({ data: true, error: null }) } } };
}
describe("afgeschermde uitnodigingsmail", () => {
  beforeEach(() => vi.clearAllMocks());
  it("weigert niet-beheerders voordat volledige toegang wordt gebruikt", async () => {
    const f = fixture(); f.context.supabase.rpc.mockResolvedValue({ data: false, error: null });
    await expect(run({ data: input, context: f.context })).rejects.toThrow("Alleen de beheerder");
    expect(mocks.adminDbForUser).not.toHaveBeenCalled(); expect(mocks.callAsAppUser).not.toHaveBeenCalled();
  });
  it("weigert personen die niet in het eigen bedrijf worden gevonden", async () => {
    const f = fixture(); f.state.person = null;
    await expect(run({ data: input, context: f.context })).rejects.toThrow("in dit bedrijf");
    expect(mocks.adminDbForUser).toHaveBeenCalledWith("admin-user");
    expect(mocks.issueCrewInvitation).not.toHaveBeenCalled(); expect(mocks.callAsAppUser).not.toHaveBeenCalled();
  });
  it.each(["external_planning", "user_id", "active"])("weigert een ongeschikte login: %s", async (field) => {
    const f = fixture(); if (f.state.person) f.state.person[field] = field === "external_planning" ? true : field === "active" ? false : null;
    await expect(run({ data: input, context: f.context })).rejects.toThrow("Geen actieve");
    expect(mocks.callAsAppUser).not.toHaveBeenCalled();
  });
  it("controleert de eigen algemene mailbox vóór een eerdere link wordt vervangen", async () => {
    const f = fixture(); mocks.verifiedTenantMailKey.mockRejectedValue(new Error("Koppel eerst de mailbox"));
    await expect(run({ data: input, context: f.context })).rejects.toThrow("Koppel eerst");
    expect(mocks.verifiedTenantMailKey).toHaveBeenCalledWith("own-tenant", "general");
    expect(mocks.issueCrewInvitation).not.toHaveBeenCalled();
  });
  it.each(["crew", "employee"] as const)("verstuur één persoonlijke uitnodiging voor %s", async (kind) => {
    const f = fixture();
    await expect(run({ data: { ...input, kind }, context: f.context })).resolves.toEqual({ accepted: true, email: input.email });
    expect(kind === "crew" ? mocks.issueCrewInvitation : mocks.issueEmployeeInvitation).toHaveBeenCalledWith(f.db, input.id);
    expect(mocks.callAsAppUser).toHaveBeenCalledTimes(1);
    const args = mocks.callAsAppUser.mock.calls[0]?.[0];
    expect(args.path).toBe("/me/sendMail");
    expect(JSON.parse(args.init.body).message.toRecipients).toEqual([{ emailAddress: { address: input.email } }]);
  });
  it("meldt weigering zonder succes en zonder automatische herhaling", async () => {
    const f = fixture(); mocks.callAsAppUser.mockResolvedValue({ ok: false, status: 403, text: async () => "test refusal" });
    await expect(run({ data: input, context: f.context })).rejects.toThrow("niet aanvaard");
    expect(mocks.callAsAppUser).toHaveBeenCalledTimes(1);
  });
  it("verstuurt een actieve beheerderlink uitsluitend naar zijn eigen adres en geeft de link niet terug", async () => {
    const f = fixture();
    await expect(run({ data: { ...input, kind: "admin" }, context: f.context })).resolves.toEqual({ accepted: true, email: input.email });
    expect(f.generateLink).toHaveBeenCalledWith({ type: "recovery", email: input.email });
    expect(mocks.issueCrewInvitation).not.toHaveBeenCalled();
  });
  it("weigert een ander ontvangstadres voor een beheerder", async () => {
    const f = fixture();
    await expect(run({ data: { ...input, kind: "admin", email: "other@example.be" }, context: f.context })).rejects.toThrow("geregistreerde");
    expect(f.generateLink).not.toHaveBeenCalled(); expect(mocks.callAsAppUser).not.toHaveBeenCalled();
  });
  it("weigert globale beheerders", async () => {
    const f = fixture(); f.state.global = true;
    await expect(run({ data: { ...input, kind: "admin" }, context: f.context })).rejects.toThrow("globale");
    expect(f.generateLink).not.toHaveBeenCalled();
  });
  it("maakt een marketinglink zonder beheertoegang voor een naamlogin", async () => {
    const f = fixture(); f.state.role = "marketing";
    f.getUserById.mockResolvedValue({ data: { user: { email: "market@ploeg.riory.local" } }, error: null });
    await run({ data: { ...input, kind: "marketing" }, context: f.context });
    expect(f.generateLink).toHaveBeenCalledWith({ type: "recovery", email: "market@ploeg.riory.local" });
    expect(JSON.parse(mocks.callAsAppUser.mock.calls[0]?.[0].init.body).message.body.content).toContain("role=marketing");
  });
  it("laat een beheerder niet als marketingaccount uitnodigen", async () => {
    const f = fixture();
    await expect(run({ data: { ...input, kind: "marketing" }, context: f.context })).rejects.toThrow("Geen actieve");
    expect(f.generateLink).not.toHaveBeenCalled();
  });
});