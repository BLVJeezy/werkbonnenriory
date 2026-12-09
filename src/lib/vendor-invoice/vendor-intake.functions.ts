import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { authorizeAppUserOAuth, disconnectAppUser, exchangeAppUserOAuthCode } from "@/integrations/lovable/appUserConnector";
import { deleteConnectionKeyForUser, getConnectionKeyForUser, saveConnectionKeyForUser } from "@/lib/appUserConnections.server";
import { VENDOR_CONNECTION_SLOT, VENDOR_MAIL_SCOPES, vendorGraph } from "./vendor-connection.server";

const GATEWAY_BASE_URL = "https://connector-gateway.lovable.dev";
const CONNECTOR = "microsoft_outlook";
export const VENDOR_MAILBOX_ADDRESS = "yordi@riory.be";
type Ctx = { supabase: { rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> }; userId: string };

async function assertAdmin(ctx: Ctx) {
  const { data } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (!data) throw new Error("Alleen de beheerder");
}

export type VendorIntakeState = {
  available: boolean;
  settings?: { enabled: boolean; mailbox: string; approvedSenders: string[]; billToName: string; billToVat: string; backfillFrom: string | null; lastRunAt: string | null; lastRunState: string | null };
  items?: { attachment_key: string; invoice_number: string | null; status: string; reason: string | null; purchase_invoice_id: string | null; hints: { reverseCharge?: boolean; paidByCard?: boolean; linesSummarised?: boolean; amountDueCents?: number | null }; created_at: string }[];
};

export const vendorIntakeState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }): Promise<VendorIntakeState> => {
    const ctx = context as unknown as Ctx;
    await assertAdmin(ctx);
    const { data, error } = await ctx.supabase.rpc("vendor_intake_state");
    // The database part is staged, not applied: until then this simply reports "not available".
    if (error || !data) return { available: false };
    return { available: true, ...(data as Omit<VendorIntakeState, "available">) };
  });

const settingsInput = z.object({
  enabled: z.boolean(), approvedSenders: z.array(z.string().trim().email().max(200)).max(5),
  billToName: z.string().trim().max(120), billToVat: z.string().trim().max(20), backfillFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export const saveVendorIntakeSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((d) => settingsInput.parse(d))
  .handler(async ({ data, context }) => {
    const ctx = context as unknown as Ctx;
    await assertAdmin(ctx);
    const { error } = await ctx.supabase.rpc("vendor_intake_save_settings", { p: { enabled: data.enabled, approved_senders: data.approvedSenders, bill_to_name: data.billToName, bill_to_vat: data.billToVat, backfill_from: data.backfillFrom } });
    if (error) {
      if (error.message.includes("VND_NOT_CONFIGURED")) throw new Error("Vul eerst de afzender, de bedrijfsnaam en het btw-nummer in.");
      throw new Error("Opslaan is niet gelukt.");
    }
    return { ok: true };
  });

/** Manual check by the admin, with the admin's own rights: the same run a later schedule would do. */
export const runVendorIntakeNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    const ctx = context as unknown as Ctx & { supabase: import("./vendor-intake.server").VendorClient };
    await assertAdmin(ctx);
    const key = await getConnectionKeyForUser(ctx.userId, VENDOR_CONNECTION_SLOT);
    if (!key) throw new Error("De mailbox yordi@riory.be is nog niet gekoppeld.");
    const { runVendorInvoiceIntake, graphVendorSource } = await import("./vendor-intake.server");
    return runVendorInvoiceIntake(ctx.supabase, graphVendorSource(vendorGraph(key)));
  });

export const startVendorMailboxConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    const ctx = context as unknown as Ctx;
    await assertAdmin(ctx);
    const clientKey = process.env["MICROSOFT_OUTLOOK_APP_USER_CONNECTOR_CLIENT_API_KEY"];
    if (!clientKey) throw new Error("Mailbox-koppeling is niet ingesteld");
    const request = getRequest();
    const url = new URL(request.url);
    const sandboxHost = url.hostname === "localhost" ? request.headers.get("x-forwarded-host") : null;
    const returnUrl = new URL("/api/oauth/microsoft_outlook/return", sandboxHost ? `https://${sandboxHost}` : url.origin).toString();
    const existing = await getConnectionKeyForUser(ctx.userId, VENDOR_CONNECTION_SLOT);
    const { authorizationUrl } = await authorizeAppUserOAuth({
      gatewayBaseUrl: GATEWAY_BASE_URL, connectorId: CONNECTOR, appUserId: `${ctx.userId}:yordi`, clientAPIKey: clientKey, returnUrl, connectionAPIKey: existing ?? undefined,
      credentialsConfiguration: { scopes: VENDOR_MAIL_SCOPES, prompt: "select_account", login_hint: VENDOR_MAILBOX_ADDRESS },
    });
    return { authorizationUrl };
  });

export const completeVendorMailboxConnect = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: { code: string }) => z.object({ code: z.string().min(1).max(4000) }).parse(input))
  .handler(async ({ data, context }) => {
    const ctx = context as unknown as Ctx;
    await assertAdmin(ctx);
    const { connectionAPIKey, connectorId } = await exchangeAppUserOAuthCode(GATEWAY_BASE_URL, data.code);
    if (connectorId !== CONNECTOR) throw new Error("Verkeerde koppeling teruggekregen");
    // Only the approved mailbox may sit in this slot; any other account is disconnected again.
    const me = await vendorGraph(connectionAPIKey)("/me?$select=mail,userPrincipalName");
    const profile = me.ok ? ((await me.json()) as { mail?: string; userPrincipalName?: string }) : {};
    if ((profile.mail ?? profile.userPrincipalName ?? "").toLowerCase() !== VENDOR_MAILBOX_ADDRESS) {
      await disconnectAppUser({ gatewayBaseUrl: GATEWAY_BASE_URL, connectionAPIKey, connectorId: CONNECTOR }).catch(() => undefined);
      throw new Error(`Meld aan met ${VENDOR_MAILBOX_ADDRESS}; een andere mailbox wordt niet gekoppeld.`);
    }
    await saveConnectionKeyForUser(ctx.userId, VENDOR_CONNECTION_SLOT, connectionAPIKey);
    return { ok: true };
  });

export const vendorMailboxStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    const ctx = context as unknown as Ctx;
    await assertAdmin(ctx);
    const key = await getConnectionKeyForUser(ctx.userId, VENDOR_CONNECTION_SLOT);
    if (!key) return { connected: false as const, mailbox: null };
    const res = await vendorGraph(key)("/me?$select=mail,userPrincipalName");
    if (res.status === 401 || res.status === 403) return { connected: false as const, mailbox: null, reconnectRequired: true };
    if (!res.ok) return { connected: true as const, mailbox: null };
    const me = (await res.json()) as { mail?: string; userPrincipalName?: string };
    return { connected: true as const, mailbox: me.mail ?? me.userPrincipalName ?? null };
  });

export const disconnectVendorMailbox = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    const ctx = context as unknown as Ctx;
    await assertAdmin(ctx);
    const key = await getConnectionKeyForUser(ctx.userId, VENDOR_CONNECTION_SLOT);
    if (key) await disconnectAppUser({ gatewayBaseUrl: GATEWAY_BASE_URL, connectionAPIKey: key, connectorId: CONNECTOR });
    await deleteConnectionKeyForUser(ctx.userId, VENDOR_CONNECTION_SLOT);
    return { ok: true };
  });
