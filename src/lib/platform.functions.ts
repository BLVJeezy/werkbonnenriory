import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { DEFAULT_LOCKED_MODULES, newPlatformAdminSchema, newTenantSchema, tenantIdSchema, tenantLoginSchema } from "./platform";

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

/** De logins die het beheerportaal mogen openen. Alleen voor wie er zelf in mag. */
export const listPlatformAdmins = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: rows, error } = await context.supabase.rpc("platform_admin_list");
    if (error) throw new Error("Beheerders ophalen mislukt.");
    if (!rows?.length) return [];
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return Promise.all(rows.map(async (r) => {
      const { data } = await supabaseAdmin.auth.admin.getUserById(r.user_id);
      return { id: r.user_id, email: data.user?.email ?? "onbekend", companyLogin: r.company_login, self: r.user_id === context.userId };
    }));
  });

/**
 * Een globale beheerder is altijd een nieuwe login zonder bedrijf: de databasefunctie weigert elke login die al bij een
 * bedrijf hoort, zodat een bedrijfslogin nooit in het beheerportaal komt. Mislukt de koppeling, dan verdwijnt de login weer.
 */
export const createPlatformAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => newPlatformAdminSchema.parse(input))
  .handler(async ({ data, context }) => {
    // Een login die bij een bedrijf hoort mag het portaal openen, maar nooit een globale beheerder aanmaken.
    const { data: allowed, error: authError } = await context.supabase.rpc("is_global_admin", { _user_id: context.userId });
    if (authError || allowed !== true) throw new Error("Alleen een globale beheerder kan een globale beheerder toevoegen.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({ email: data.email, password: data.password, email_confirm: true });
    if (error || !created.user) throw new Error(error?.message?.includes("already") ? "Dit e-mailadres heeft al een login in deze app. Kies een adres dat nog niet gebruikt wordt." : "De login aanmaken mislukte.");
    const { error: addError } = await context.supabase.rpc("platform_add_admin", { p_user: created.user.id });
    if (addError) { await supabaseAdmin.auth.admin.deleteUser(created.user.id); throw new Error("De globale beheerder koppelen mislukte."); }
    return { ok: true as const };
  });

/** Only a global admin can submit a bounded, verified trial archive. SQL imports it atomically. */
export const importTenantTrial = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: FormData) => {
    const file = input.get("archive");
    if (!(file instanceof File) || file.size > 2_000_000) throw new Error("Kies een geldige proefexport van maximaal 2 MB.");
    return input;
  })
  .handler(async ({ data, context }) => {
    const { data: allowed, error: authError } = await context.supabase.rpc("is_global_admin", { _user_id: context.userId });
    if (authError || allowed !== true) throw new Error("Alleen voor globale beheerders.");
    const file = data.get("archive");
    if (!(file instanceof File)) throw new Error("Export ontbreekt.");
    const { readTrialZip } = await import("./tenant-trial-import");
    const { payload, hash } = await readTrialZip(new Uint8Array(await file.arrayBuffer()));
    const { data: id, error } = await context.supabase.rpc("platform_import_trial", { p_payload: payload, p_hash: hash });
    if (error || !id) throw new Error(error?.message ?? "Proefimport mislukt; er is niets overgezet.");
    return { id, name: payload.name };
  });

/** De logins van één bedrijf, alleen voor de globale beheerder. Globale beheerders die er tijdelijk in werken, tellen niet mee. */
export const listTenantLogins = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => tenantIdSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: allowed, error: authError } = await context.supabase.rpc("is_global_admin", { _user_id: context.userId });
    if (authError || allowed !== true) throw new Error("Alleen voor globale beheerders.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { tenantDb } = await import("./tenant.server");
    const [{ data: roles, error }, { data: globals }] = await Promise.all([
      tenantDb(supabaseAdmin, data.tenantId).from("user_roles").select("user_id, role").eq("tenant_id", data.tenantId),
      supabaseAdmin.from("platform_admins").select("user_id").eq("company_login", false),
    ]);
    if (error) throw new Error("Logins ophalen mislukt.");
    const skip = new Set((globals ?? []).map((g) => g.user_id));
    return Promise.all((roles ?? []).filter((r) => !skip.has(r.user_id)).map(async (r) => {
      const { data: found } = await supabaseAdmin.auth.admin.getUserById(r.user_id);
      return { id: r.user_id, email: found.user?.email ?? "onbekend", role: r.role as string };
    }));
  });

/**
 * Een beheerder voor een bestaand bedrijf (bv. na een proefimport, die zonder logins start). Altijd een nieuwe login:
 * een adres dat al een login heeft, hoort bij een bedrijf of bij het beheerportaal en wordt geweigerd.
 */
export const createTenantLogin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => tenantLoginSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: allowed, error: authError } = await context.supabase.rpc("is_global_admin", { _user_id: context.userId });
    if (authError || allowed !== true) throw new Error("Alleen voor globale beheerders.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { tenantDb } = await import("./tenant.server");
    const { data: tenant } = await supabaseAdmin.from("tenants").select("id").eq("id", data.tenantId).maybeSingle();
    if (!tenant) throw new Error("Bedrijf niet gevonden.");
    const { data: created, error } = await supabaseAdmin.auth.admin.createUser({ email: data.email, password: data.password, email_confirm: true });
    if (error || !created.user) throw new Error(error?.message?.includes("already") ? "Dit e-mailadres heeft al een login in deze app. Kies een adres dat nog niet gebruikt wordt." : "De login aanmaken mislukte.");
    const { error: roleError } = await tenantDb(supabaseAdmin, data.tenantId).from("user_roles").insert({ user_id: created.user.id, role: "admin" });
    if (roleError) { await supabaseAdmin.auth.admin.deleteUser(created.user.id); throw new Error("De beheerder koppelen mislukte; er is geen login aangemaakt."); }
    return { ok: true as const };
  });
