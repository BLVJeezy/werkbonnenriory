import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ tenantAdmins: vi.fn(), getConnectionKeyForUser: vi.fn(), callAsAppUser: vi.fn(), appUserReconnectRequired: vi.fn(), from: vi.fn() }));
vi.mock("./tenant.server", () => ({ tenantAdmins: mocks.tenantAdmins }));
vi.mock("./appUserConnections.server", () => ({ getConnectionKeyForUser: mocks.getConnectionKeyForUser }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock("@/integrations/lovable/appUserConnector", () => ({ callAsAppUser: mocks.callAsAppUser, appUserReconnectRequired: mocks.appUserReconnectRequired }));
import { verifiedTenantMailKey } from "./tenant-mailbox.server";
import { INVOICE_MAILBOX_KEY } from "./mail-senders";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.from.mockImplementation((table: string) => { const b = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: table === "tenants" ? { is_home: false } : { company_email: "company@example.be", mailbox_general: "general@example.be", mailbox_invoice: "invoice@example.be" } }) }; return b; });
  mocks.tenantAdmins.mockResolvedValue([{ user_id: "own-admin" }]);
  mocks.getConnectionKeyForUser.mockResolvedValue("test-only-key");
  mocks.appUserReconnectRequired.mockResolvedValue(false);
  mocks.callAsAppUser.mockResolvedValue({ ok: true, json: async () => ({ mail: "general@example.be" }) });
});
it("gebruikt de eigen algemene mailbox voor uitnodigingen", async () => {
  await expect(verifiedTenantMailKey("own-tenant", "general")).resolves.toMatchObject({ address: "general@example.be" });
  expect(mocks.tenantAdmins).toHaveBeenCalledWith({ tenantId: "own-tenant" });
  expect(mocks.getConnectionKeyForUser).toHaveBeenCalledWith("own-admin", "microsoft_outlook_werkbon");
});
it("behoudt de bestaande factuurmailbox als standaard", async () => {
  mocks.callAsAppUser.mockResolvedValue({ ok: true, json: async () => ({ mail: "invoice@example.be" }) });
  await expect(verifiedTenantMailKey("own-tenant")).resolves.toMatchObject({ address: "invoice@example.be" });
  expect(mocks.getConnectionKeyForUser).toHaveBeenCalledWith("own-admin", INVOICE_MAILBOX_KEY);
});
it("weigert een gekoppelde mailbox van een ander bedrijf", async () => {
  mocks.callAsAppUser.mockResolvedValue({ ok: true, json: async () => ({ mail: "other@example.be" }) });
  await expect(verifiedTenantMailKey("own-tenant", "general")).rejects.toThrow("gekozen mailbox");
});
it("vraagt om koppeling als het bedrijf geen mailbox heeft", async () => {
  mocks.getConnectionKeyForUser.mockResolvedValue(null);
  await expect(verifiedTenantMailKey("own-tenant", "general")).rejects.toThrow("Koppel eerst");
  expect(mocks.callAsAppUser).not.toHaveBeenCalled();
});