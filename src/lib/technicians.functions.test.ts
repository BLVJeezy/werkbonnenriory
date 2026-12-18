import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ adminDbForUser: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => {
    const chain = { middleware: () => chain, inputValidator: () => chain, handler: (handler: unknown) => handler };
    return chain;
  },
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: {} }));
vi.mock("@/lib/tenant.server", () => ({ adminDbForUser: mocks.adminDbForUser }));
import { updateTechnicianPassword } from "./technicians.functions";

const id = "60da4909-f553-4eb1-b638-aa6efa4bc8de";
const input = { id, password: "test-only-password" };
type Handler = (args: { data: typeof input; context: { userId: string; supabase: { rpc: ReturnType<typeof vi.fn> } } }) => Promise<unknown>;
const run = updateTechnicianPassword as unknown as Handler;

function fixture() {
  const state = {
    crew: { name: "M&M agro", user_id: "crew-id", external_planning: false } as { name: string; user_id: string; external_planning: boolean } | null,
    invitationError: null as { message: string } | null,
  };
  const getUserById = vi.fn().mockResolvedValue({ data: { user: { email: "m-m-agro@ploeg.riory.local" } }, error: null });
  const updateUserById = vi.fn().mockResolvedValue({ error: null });
  const filters: [string, string, unknown][] = [];
  const from = vi.fn((table: string) => {
    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters.push([table, column, value]); return builder; },
      limit: () => builder,
      maybeSingle: async () => ({ data: state.crew, error: null }),
      delete: () => builder,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({
        data: table === "user_roles" ? [{ role: "technician" }] : [],
        error: table === "crew_password_invitations" ? state.invitationError : null,
      }).then(resolve),
    };
    return builder;
  });
  mocks.adminDbForUser.mockResolvedValue({ from, auth: { admin: { getUserById, updateUserById } } });
  const context = { userId: "admin-id", supabase: { rpc: vi.fn().mockResolvedValue({ data: true, error: null }) } };
  return { state, context, getUserById, updateUserById, filters };
}

describe("ploegwachtwoord servercontrole", () => {
  beforeEach(() => vi.clearAllMocks());
  it("weigert een niet-beheerder vóór toegang met volledige rechten", async () => {
    const f = fixture();
    f.context.supabase.rpc.mockResolvedValue({ data: false, error: null });
    await expect(run({ data: input, context: f.context })).rejects.toThrow("Alleen de beheerder");
    expect(mocks.adminDbForUser).not.toHaveBeenCalled();
    expect(f.updateUserById).not.toHaveBeenCalled();
  });
  it("weigert een ploeg die niet in het eigen bedrijf gevonden wordt", async () => {
    const f = fixture(); f.state.crew = null;
    await expect(run({ data: input, context: f.context })).rejects.toThrow("in dit bedrijf");
    expect(mocks.adminDbForUser).toHaveBeenCalledWith("admin-id");
    expect(f.filters).toContainEqual(["technicians", "id", id]);
    expect(f.updateUserById).not.toHaveBeenCalled();
  });
  it("sluit oude uitnodigingen af en wijzigt alleen het wachtwoord van de gevonden ploeg", async () => {
    const f = fixture();
    await expect(run({ data: input, context: f.context })).resolves.toEqual({ ok: true, name: "M&M agro" });
    expect(f.filters).toContainEqual(["crew_password_invitations", "technician_id", id]);
    expect(f.updateUserById).toHaveBeenCalledExactlyOnceWith("crew-id", { password: input.password });
  });
  it("verandert geen wachtwoord als oude uitnodigingen niet afgesloten kunnen worden", async () => {
    const f = fixture(); f.state.invitationError = { message: "offline" };
    await expect(run({ data: input, context: f.context })).rejects.toThrow("niet gewijzigd");
    expect(f.updateUserById).not.toHaveBeenCalled();
  });
  it("meldt een mislukte Auth-wijziging zonder succes of providerdetails", async () => {
    const f = fixture(); f.updateUserById.mockResolvedValue({ error: { message: "private provider details" } });
    await expect(run({ data: input, context: f.context })).rejects.toThrow("Wachtwoord niet opgeslagen");
  });
});