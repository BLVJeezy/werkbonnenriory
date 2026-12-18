import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { loginInvitationEmailSchema, loginInvitationMessage, accountMailInvitationUrl } from "./login-invitation-email";

export const sendLoginInvitationEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => loginInvitationEmailSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { data: admin, error } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    if (error || !admin) throw new Error("Alleen de beheerder kan uitnodigen.");
    const { adminDbForUser } = await import("./tenant.server");
    const db = await adminDbForUser(context.userId);
    const crew = data.kind === "crew";
    const account = data.kind === "admin" || data.kind === "marketing";
    const result = account ? await db.from("user_roles").select("user_id,tenant_id").eq("user_id", data.id).eq("role", data.kind === "admin" ? "admin" : "marketing").maybeSingle() : crew
      ? await db.from("technicians").select("id,name,user_id,tenant_id,external_planning").eq("id", data.id).maybeSingle()
      : await db.from("tk_employees").select("id,name,user_id,tenant_id,active").eq("id", data.id).maybeSingle();
    const found = result.data;
    let person = found && "name" in found ? found : null;
    let accountEmail = "";
    if (account && found?.user_id && found.tenant_id) {
      if (data.kind === "marketing") {
        const { data: adminRole, error: adminRoleError } = await db.from("user_roles").select("user_id").eq("user_id", found.user_id).eq("role", "admin").maybeSingle();
        if (adminRoleError || adminRole) throw new Error("Gebruik voor een beheerder de beheerderuitnodiging naar het geregistreerde e-mailadres.");
      }
      const { data: global, error: globalError } = await db.from("platform_admins").select("user_id").eq("user_id", found.user_id).eq("company_login", false).maybeSingle();
      if (globalError || global) throw new Error("Een globale beheerlogin kan hier niet uitgenodigd worden.");
      const { data: user, error: userError } = await db.auth.admin.getUserById(found.user_id);
      if (userError || !user.user?.email) throw new Error("Geen login gevonden.");
      accountEmail = user.user.email;
      if (data.kind === "admin" && data.email.toLowerCase() !== accountEmail.toLowerCase()) throw new Error("Een beheerderuitnodiging gaat alleen naar het geregistreerde e-mailadres van die beheerder.");
      person = { id: found.user_id, user_id: found.user_id, tenant_id: found.tenant_id, name: accountEmail.replace(/@ploeg\.riory\.local$/, ""), active: true };
    }
    if (result.error || !person?.user_id || !person.tenant_id || ("external_planning" in person && person.external_planning) || ("active" in person && !person.active)) {
      throw new Error("Geen actieve interne login gevonden in dit bedrijf. Maak eerst een login aan.");
    }
    const { verifiedTenantMailKey } = await import("./tenant-mailbox.server");
    const { key, address } = await verifiedTenantMailKey(person.tenant_id, "general");
    const { data: settings, error: settingsError } = await db.from("settings").select("company_name").maybeSingle();
    if (settingsError || !settings?.company_name?.trim()) throw new Error("Vul eerst de bedrijfsnaam in bij Instellingen → Bedrijf.");
    const { issueCrewInvitation, issueEmployeeInvitation } = await import("./crew-invitation.server");
    let setupUrl: string;
    if (account) {
      const { data: link, error: linkError } = await db.auth.admin.generateLink({ type: "recovery", email: accountEmail });
      if (linkError || !link.properties?.hashed_token) throw new Error("Uitnodiging aanmaken mislukt.");
      setupUrl = accountMailInvitationUrl(link.properties.hashed_token, data.kind === "admin" ? "admin" : "marketing");
    } else {
      const invitation = crew ? await issueCrewInvitation(db, person.id) : await issueEmployeeInvitation(db, person.id);
      setupUrl = invitation.setupUrl;
    }
    const { callAsAppUser, appUserReconnectRequired } = await import("@/integrations/lovable/appUserConnector");
    const { WERKBON_MAIL_SCOPES } = await import("./outlook-scopes");
    const response = await callAsAppUser({
      gatewayBaseUrl: "https://connector-gateway.lovable.dev", connectionAPIKey: key, connectorId: "microsoft_outlook", path: "/me/sendMail",
      init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: loginInvitationMessage(person.name, settings.company_name, data.email, setupUrl, data.kind), saveToSentItems: true }) },
      requiredScopes: WERKBON_MAIL_SCOPES,
    });
    if (await appUserReconnectRequired(response)) throw new Error(`Koppel de mailbox ${address} opnieuw.`);
    if (!response.ok) {
      console.error("Uitnodigingsmail geweigerd", response.status, await response.text());
      throw new Error("Outlook heeft de uitnodiging niet aanvaard. Controleer de mailboxkoppeling.");
    }
    return { accepted: true, email: data.email };
  });