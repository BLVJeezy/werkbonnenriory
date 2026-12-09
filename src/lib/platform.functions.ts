import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { DEFAULT_LOCKED_MODULES, newTenantSchema } from "./platform";

/**
 * Een nieuw bedrijf met zijn eerste beheerder. De databasefunctie controleert zelf of de aanvrager platformbeheerder is en
 * maakt het bedrijf met lege eigen instellingen aan; hier komt alleen de login bij, die meteen aan dat bedrijf hangt.
 * Mislukt de login, dan blijft het bedrijf gesloten staan zodat er nooit een open bedrijf zonder beheerder bestaat.
 */
export const createTenant = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => newTenantSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: allowed } = await context.supabase.rpc("is_platform_admin");
    if (allowed !== true) throw new Error("Alleen voor platformbeheer.");
    const { data: tenantId, error } = await context.supabase.rpc("platform_create_tenant", { p_name: data.name, p_contact_email: data.contactEmail });
    if (error || !tenantId) throw new Error(error?.message?.includes("tenants_name_key") ? "Er bestaat al een bedrijf met deze naam." : error?.message ?? "Bedrijf aanmaken mislukt.");
    const close = () => context.supabase.rpc("platform_update_tenant", { p_id: tenantId, p_status: "voorbereiding", p_locked_modules: DEFAULT_LOCKED_MODULES });
    const { error: lockError } = await context.supabase.rpc("platform_update_tenant", { p_id: tenantId, p_status: "open", p_locked_modules: DEFAULT_LOCKED_MODULES });
    if (lockError) { await close(); throw new Error("Bedrijf aanmaken mislukt."); }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { tenantDb } = await import("./tenant.server");
    const { data: created, error: userError } = await supabaseAdmin.auth.admin.createUser({ email: data.adminEmail, password: data.adminPassword, email_confirm: true });
    if (userError || !created.user) {
      await close();
      throw new Error(userError?.message?.includes("already") ? "Dit e-mailadres heeft al een login. Het bedrijf is aangemaakt maar staat nog gesloten." : "De login aanmaken mislukte. Het bedrijf is aangemaakt maar staat nog gesloten.");
    }
    const { error: roleError } = await tenantDb(supabaseAdmin, tenantId).from("user_roles").insert({ user_id: created.user.id, role: "admin" });
    if (roleError) {
      await supabaseAdmin.auth.admin.deleteUser(created.user.id);
      await close();
      throw new Error("De beheerder koppelen mislukte. Het bedrijf is aangemaakt maar staat nog gesloten.");
    }
    return { id: tenantId as string };
  });
