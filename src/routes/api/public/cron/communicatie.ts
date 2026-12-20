import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Scheduled entry point for automatic customer communication. No schedule calls it by default, and it does nothing
 * for a company that has not switched automatic linking on after verifying its sources. Returns counts only.
 */
export const Route = createFileRoute("/api/public/cron/communicatie")({ server: { handlers: { POST: async ({ request }) => {
  const denied = await authenticateCronRequest(request);
  if (denied) return denied;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { openTenantIds, tenantDb } = await import("@/lib/tenant.server");
  const { runCommunicationSync } = await import("@/lib/communication-sync.server");
  let tenantIds: string[];
  try { tenantIds = await openTenantIds(supabaseAdmin); } catch { return Response.json({ error: "Bedrijven lezen mislukt" }, { status: 500 }); }
  const totals = { ran: 0, ok: 0, failed: 0, blocked: 0, linked: 0, purged: 0, errors: 0 };
  for (const tenantId of tenantIds) {
    try {
      const r = await runCommunicationSync(tenantDb(supabaseAdmin, tenantId), tenantId);
      totals.ran += r.ran; totals.ok += r.ok; totals.failed += r.failed; totals.blocked += r.blocked; totals.linked += r.linked; totals.purged += r.purged;
    } catch { totals.errors++; console.error("communicatie: synchronisatie mislukt voor bedrijf", tenantId); }
  }
  // A failing source is reported once inside the app (source health); the job itself stays quiet.
  return Response.json(totals, { status: totals.errors ? 502 : 200 });
} } } });
