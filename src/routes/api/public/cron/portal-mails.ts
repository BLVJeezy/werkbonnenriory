import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/** Hourly: klantenportaal mails (appointment reminder, review request, maintenance). All off by default. */
export const Route = createFileRoute("/api/public/cron/portal-mails")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const { processPortalAutomations } = await import("@/lib/customer-portal-extras.server");
        const { sendViaRioryMailbox } = await import("@/lib/customer-portal.server");
        try {
          const result = await processPortalAutomations(supabaseAdmin, (to, subject, text) =>
            sendViaRioryMailbox(supabaseAdmin, to, subject, text),
          );
          return Response.json(result, { status: result.errors.length ? 502 : 200 });
        } catch (e) {
          console.error("portal-mails", e);
          return Response.json({ error: "Portaalmails mislukt" }, { status: 500 });
        }
      },
    },
  },
});
