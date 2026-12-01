import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Unattended booking of payroll invoices. NOT scheduled: nothing calls this until a schedule is
 * created on purpose, and the run itself stops while the owner has unattended booking switched off
 * or its start date has not come. The request body is never read: no company, invoice or amount
 * can be passed in. Only counts are returned and logged.
 */
export const Route = createFileRoute("/api/public/cron/loonfacturen")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { runUnattendedPayrollBooking } = await import("@/lib/payroll-booking/unattended.server");
          return Response.json(await runUnattendedPayrollBooking(supabaseAdmin));
        } catch {
          console.error("payroll invoice booking run failed");
          return Response.json({ error: "verwerking mislukt" }, { status: 500 });
        }
      },
    },
  },
});
