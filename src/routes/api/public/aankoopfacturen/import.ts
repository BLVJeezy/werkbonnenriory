import { createFileRoute } from "@tanstack/react-router";
import { authenticateCronRequest } from "@/integrations/supabase/cron-auth";

/** Scheduled receipt: Peppol first, then missing accounting-mail attachments. */
export const Route = createFileRoute("/api/public/aankoopfacturen/import")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const denied = await authenticateCronRequest(request);
        if (denied) return denied;
        try {
          const lovableKey = process.env['LOVABLE_API_KEY'];
          if (!lovableKey) throw new Error("LOVABLE_API_KEY ontbreekt");
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { getConnectionKeyForUser } = await import("@/lib/appUserConnections.server");
          const { INVOICE_MAILBOX_KEY } = await import("@/lib/mail-senders");
          const { importPurchaseInvoicesFromMail } = await import("@/lib/purchase-import.server");
          const { runPerTenant, mergeResults } = await import("@/lib/tenant.server");
          const results = await runPerTenant(supabaseAdmin, async (db, tenantId) => {
            const { data: admins } = await db.from("user_roles").select("user_id").eq("role", "admin");
            let key: string | null = null;
            for (const a of admins ?? []) { key = await getConnectionKeyForUser(a.user_id, INVOICE_MAILBOX_KEY); if (key) break; }
            if (!key) return { skipped: "mailbox niet gekoppeld" } as Record<string, unknown>;
            return (await importPurchaseInvoicesFromMail(db, key, lovableKey, await (await import("@/lib/tenant.server")).storagePrefix(tenantId))) as Record<string, unknown>;
          });
          return Response.json(mergeResults(results));
        } catch (e) {
          console.error("aankoopfacturen import", e);
          return Response.json({ error: e instanceof Error ? e.message : "import mislukt" }, { status: 500 });
        }
      },
    },
  },
});
