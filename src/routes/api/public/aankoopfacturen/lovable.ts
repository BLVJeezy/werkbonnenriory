import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/**
 * Background check for Lovable's own invoices in yordi@riory.be. NOT scheduled: nothing calls
 * this until a schedule is created on purpose, and the run itself stops while the owner has the
 * intake switched off. Only counts are returned and logged.
 */
export const Route = createFileRoute("/api/public/aankoopfacturen/lovable")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { getConnectionKeyForUser } = await import("@/lib/appUserConnections.server");
          const { VENDOR_CONNECTION_SLOT, vendorGraph } = await import("@/lib/vendor-invoice/vendor-connection.server");
          // Alleen Riory krijgt Lovable-facturen: mailbox en documenten blijven bij het eerste bedrijf.
          const { openTenantIds, tenantDb } = await import("@/lib/tenant.server");
          const [home] = await openTenantIds(supabaseAdmin);
          if (!home) return Response.json({ skipped: "geen open bedrijf" });
          const db = tenantDb(supabaseAdmin, home);
          const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
          let key: string | null = null;
          for (const a of admins ?? []) { key = await getConnectionKeyForUser(a.user_id, VENDOR_CONNECTION_SLOT); if (key) break; }
          if (!key) return Response.json({ skipped: "mailbox niet gekoppeld" });
          const { runVendorInvoiceIntake, graphVendorSource } = await import("@/lib/vendor-invoice/vendor-intake.server");
          const run = await runVendorInvoiceIntake(db as unknown as import("@/lib/vendor-invoice/vendor-intake.server").VendorClient, graphVendorSource(vendorGraph(key)));
          return Response.json({ state: run.state, imported: run.imported, duplicates: run.duplicates, held: run.held });
        } catch {
          console.error("lovable invoice intake failed");
          return Response.json({ error: "intake mislukt" }, { status: 500 });
        }
      },
    },
  },
});
