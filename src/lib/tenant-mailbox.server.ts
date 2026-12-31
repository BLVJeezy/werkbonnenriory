import { getConnectionKeyForUser } from "./appUserConnections.server";
import { DeliveryRejected, isRejection } from "./invoice-issue";
import { INVOICE_MAILBOX_KEY, assertInvoiceMailbox, mailboxAddress, type MailboxPurpose } from "./mail-senders";
import { WERKBON_MAIL_SCOPES } from "./outlook-scopes";

const GATEWAY = "https://connector-gateway.lovable.dev";

/** The mailbox a company uses for one purpose: fixed for the home tenant, otherwise what it filled in (its company e-mail when left empty). */
export async function tenantSender(tenantId: string, purpose: MailboxPurpose = "invoice"): Promise<{ home: boolean; address: string }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: tenant } = await supabaseAdmin.from("tenants").select("is_home").eq("id", tenantId).maybeSingle();
  if (!tenant) throw new Error("Bedrijf onbekend");
  const home = tenant.is_home === true;
  if (home) return { home, address: mailboxAddress(true, null, purpose) };
  const { data: s } = await supabaseAdmin.from("settings").select("company_email,mailbox_invoice,mailbox_appointment,mailbox_general").eq("tenant_id", tenantId).maybeSingle();
  return { home, address: mailboxAddress(false, s?.company_email, purpose, { invoice: s?.mailbox_invoice, appointment: s?.mailbox_appointment, general: s?.mailbox_general }) };
}

/**
 * The connection of one of this company's own admins, checked against the mailbox the company must send from,
 * so a company can never send through another company's mailbox or a private account.
 */
export async function verifiedTenantMailKey(tenantId: string, purpose: MailboxPurpose = "invoice"): Promise<{ key: string; address: string; home: boolean }> {
  const { tenantAdmins } = await import("./tenant.server");
  const { home, address } = await tenantSender(tenantId, purpose);
  const connectionName = purpose === "general" ? "microsoft_outlook_werkbon" : INVOICE_MAILBOX_KEY;
  let key: string | null = null;
  for (const a of await tenantAdmins({ tenantId })) { key = await getConnectionKeyForUser(a.user_id, connectionName); if (key) break; }
  if (!key) throw new Error(`Koppel eerst de mailbox ${address}`);
  const { callAsAppUser, appUserReconnectRequired } = await import("@/integrations/lovable/appUserConnector");
  const profile = await callAsAppUser({ gatewayBaseUrl: GATEWAY, connectionAPIKey: key, connectorId: "microsoft_outlook", path: "/me?$select=mail,userPrincipalName", requiredScopes: WERKBON_MAIL_SCOPES });
  if (await appUserReconnectRequired(profile)) throw new Error(`Koppel de mailbox ${address} opnieuw`);
  if (!profile.ok) throw new Error(`Mailbox controleren mislukt [${profile.status}]: ${await profile.text()}`);
  assertInvoiceMailbox(await profile.json(), address);
  return { key, address, home };
}

/** Sends one Graph sendMail payload from the company's verified mailbox; `beforeSend` runs right before the message is handed over and may still stop it. */
export async function sendFromTenantMailbox(tenantId: string, payload: unknown, beforeSend?: () => Promise<void>): Promise<void> {
  const { key, address } = await verifiedTenantMailKey(tenantId);
  const { callAsAppUser, appUserReconnectRequired } = await import("@/integrations/lovable/appUserConnector");
  await beforeSend?.();
  const res = await callAsAppUser({
    gatewayBaseUrl: GATEWAY, connectionAPIKey: key, connectorId: "microsoft_outlook", path: "/me/sendMail",
    init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    requiredScopes: WERKBON_MAIL_SCOPES,
  });
  if (await appUserReconnectRequired(res)) throw new DeliveryRejected(`Koppel de mailbox ${address} opnieuw`);
  if (!res.ok) {
    const body = await res.text();
    console.error(`Mail versturen mislukt [${res.status}]: ${body}`);
    const message = `Mail versturen mislukt [${res.status}]: ${body}`;
    throw isRejection(res.status) ? new DeliveryRejected(message) : new Error(message);
  }
}


/** Resolve from the verified user's company, never from a browser-supplied address. */
export async function expectedTenantMailbox(userId: string, purpose: MailboxPurpose): Promise<string> {
  const { resolveTenantId } = await import("./tenant.server");
  return (await tenantSender(await resolveTenantId({ userId }), purpose)).address;
}
