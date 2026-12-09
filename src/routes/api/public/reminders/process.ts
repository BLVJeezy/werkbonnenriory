import { createFileRoute } from '@tanstack/react-router';
import { authenticateCronRequest } from '@/integrations/supabase/cron-auth';
export const Route = createFileRoute('/api/public/reminders/process')({ server: { handlers: { POST: async ({ request }) => {
  const denied = await authenticateCronRequest(request); if (denied) return denied;
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const { processAutoReminders } = await import('@/lib/auto-reminders.server');
  const { runPerTenant, mergeResults } = await import('@/lib/tenant.server');
  return Response.json(mergeResults(await runPerTenant(supabaseAdmin, (db) => processAutoReminders(db))));
} } } });
