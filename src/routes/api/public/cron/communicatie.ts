import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Scheduled entry point for automatic customer communication, called hourly by the managed schedule
 * "communicatie-sync". It is inert by itself: it does nothing at all unless at least one company has recorded a
 * policy, and for a company it reaches a provider only after that company switched automatic linking on with a
 * retention period, a verified and permitted source and at least one trusted contact. Returns counts only.
 */
export const Route = createFileRoute("/api/public/cron/communicatie")({ server: { handlers: { POST: async ({ request }) => {
  const denied = await authenticateCronRequest(request);
  if (denied) return denied;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { openTenantIds, tenantDb } = await import("@/lib/tenant.server");
  const { runCommunicationSync } = await import("@/lib/communication-sync.server");
  const totals0 = { ran: 0, ok: 0, failed: 0, blocked: 0, linked: 0, purged: 0, errors: 0 };
  // One cheap read decides whether there is anything to do. No company with a recorded policy: nothing else runs.
  const { data: configured, error: configError } = await supabaseAdmin.from("communication_sync_settings").select("tenant_id").or("sync_enabled.eq.true,retention_days.not.is.null");
  if (configError) return Response.json({ error: "Instellingen lezen mislukt" }, { status: 500 });
  const wanted = new Set((configured ?? []).map((r: { tenant_id: string }) => r.tenant_id));
  if (wanted.size === 0) return Response.json({ ...totals0, inert: true });
  let tenantIds: string[];
  try { tenantIds = (await openTenantIds(supabaseAdmin)).filter((id) => wanted.has(id)); } catch { return Response.json({ error: "Bedrijven lezen mislukt" }, { status: 500 }); }
  const totals = totals0;
  for (const tenantId of tenantIds) {
    try {
      const r = await runCommunicationSync(tenantDb(supabaseAdmin, tenantId), tenantId);
      totals.ran += r.ran; totals.ok += r.ok; totals.failed += r.failed; totals.blocked += r.blocked; totals.linked += r.linked; totals.purged += r.purged;
    } catch { totals.errors++; console.error("communicatie: synchronisatie mislukt voor bedrijf", tenantId); }
  }
  // A failing source is reported once inside the app (source health); the job itself stays quiet.
  return Response.json({ ...totals, inert: false }, { status: totals.errors ? 502 : 200 });
} } } });
