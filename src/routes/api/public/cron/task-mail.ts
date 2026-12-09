import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

export const Route = createFileRoute("/api/public/cron/task-mail")({
  server: { handlers: { POST: async ({ request }) => {
    const denied = await authenticateCronRequest(request);
    if (denied) return denied;
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { importTaskMailbox } = await import("@/lib/task-mail-import.server");
    const { openTenantIds, tenantDb } = await import("@/lib/tenant.server");
    let imported = 0;
    const errors: string[] = [];
    let tenantIds: string[];
    try { tenantIds = await openTenantIds(supabaseAdmin); } catch { return Response.json({ error: "Bedrijven lezen mislukt" }, { status: 500 }); }
    // Per bedrijf: alleen de eigen beheerders, hun eigen mailbox, en taken die bij dat bedrijf terechtkomen.
    for (const tenantId of tenantIds) {
    const db = tenantDb(supabaseAdmin, tenantId);
    const { data: admins, error } = await db.from("user_roles").select("user_id").eq("role", "admin");
    if (error) { if (tenantIds.length === 1) return Response.json({ error: "Beheerders lezen mislukt" }, { status: 500 }); errors.push("Beheerders lezen mislukt"); continue; }
    // Only verified admin owners with their own appointment-mailbox connection.
    for (const owner of admins ?? []) {
      const { data: connection, error: connectionError } = await db.from("app_user_connections").select("user_id").eq("user_id", owner.user_id).eq("connector_id", "microsoft_outlook").maybeSingle();
      if (connectionError) { errors.push("Mailboxverbinding lezen mislukt"); continue; }
      if (!connection) continue;
      try {
        const result = await importTaskMailbox(db, owner.user_id);
        imported += result.imported;
        errors.push(...(result.errors ?? []));
      } catch (e) { errors.push(e instanceof Error ? e.message : "Afspraakmails lezen mislukt"); }
    }
    }
    return Response.json({ imported, errors }, { status: errors.length ? 502 : 200 });
  } } },
});