import { createFileRoute } from '@tanstack/react-router';
import { authenticateCronRequest } from '@/integrations/supabase/cron-auth';

export const Route = createFileRoute('/api/public/aankoopfacturen/peppol')({
  server: { handlers: { POST: async ({ request }) => {
    const denied = await authenticateCronRequest(request);
    if (denied) return denied;
    try {
      const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
      const { receivePeppolInvoices } = await import('@/lib/peppol-receive.server');
      const { runForHomeTenant, openTenantIds, isHomeTenant, tenantDb } = await import('@/lib/tenant.server');
      const total = { imported: 0, skipped: 0, errors: 0 };
      const add = (r: { imported: number; skipped: number; errors: string[] } | null) => { if (r) { total.imported += r.imported; total.skipped += r.skipped; total.errors += r.errors.length; } };
      // De sleutel op serverniveau is die van het eerste bedrijf (Riory): nooit voor een ander bedrijf inlezen.
      if (process.env['PEPPYRUS_API_KEY']) add(await runForHomeTenant(supabaseAdmin, (db) => receivePeppolInvoices(db)));
      // Elk ander bedrijf leest alleen zijn eigen postvak, met zijn eigen sleutel; een fout bij één bedrijf houdt de andere niet tegen.
      const { receiveTenantPeppol } = await import('@/lib/tenant-peppol.server');
      for (const id of await openTenantIds(supabaseAdmin)) {
        if (await isHomeTenant(id)) continue;
        try { add(await receiveTenantPeppol(tenantDb(supabaseAdmin, id), `t/${id}/`)); }
        catch { total.errors++; console.error('Peppol-ontvangst mislukt voor bedrijf', id); }
      }
      const result = { imported: total.imported, skipped: total.skipped, errors: { length: total.errors } };
      return Response.json({ imported: result.imported, skipped: result.skipped, errors: result.errors.length }, { status: result.errors.length ? 500 : 200 });
    } catch {
      console.error('Automatische Peppol-ontvangst mislukt');
      return Response.json({ error: 'Peppol ophalen mislukt' }, { status: 500 });
    }
  } } },
});