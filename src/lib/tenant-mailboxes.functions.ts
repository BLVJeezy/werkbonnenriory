import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ownSettings } from "@/lib/tenant-settings";
import { cleanMailboxAddress } from "./mail-senders";

const input = z.object({ invoice: z.string().max(254), appointment: z.string().max(254), general: z.string().max(254) });

async function isHome(userId: string) {
  const { resolveTenantId } = await import("./tenant.server");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("tenants").select("is_home").eq("id", await resolveTenantId({ userId })).maybeSingle();
  return data?.is_home === true;
}

/** The addresses this company filled in for its own mailboxes. */
export const tenantMailboxes = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await ownSettings(context.supabase.from("settings").select("company_email,mailbox_invoice,mailbox_appointment,mailbox_general")).maybeSingle();
    if (error) throw new Error("Mailboxen konden niet worden geladen");
    return { companyEmail: data?.company_email ?? "", invoice: data?.mailbox_invoice ?? "", appointment: data?.mailbox_appointment ?? "", general: data?.mailbox_general ?? "" };
  });

export const saveTenantMailboxes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value) => input.parse(value))
  .handler(async ({ data, context }) => {
    const { data: admin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (!admin) throw new Error("Alleen de beheerder kan de mailboxen wijzigen");
    if (await isHome(context.userId)) throw new Error("De mailboxen van Riory liggen vast.");
    const patch = { mailbox_invoice: cleanMailboxAddress(data.invoice), mailbox_appointment: cleanMailboxAddress(data.appointment), mailbox_general: cleanMailboxAddress(data.general) };
    const { data: rows, error } = await ownSettings(context.supabase.from("settings").update(patch)).select("id");
    if (error || rows?.length !== 1) throw new Error("Mailboxen konden niet worden opgeslagen");
    return { saved: true };
  });
