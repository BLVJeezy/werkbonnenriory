import { DeliveryRejected } from './invoice-issue';
import { documentLink, tokenHash, type DocumentType } from './document-tracking';

/**
 * Caller must have authorized access to the source document before invoking.
 * `tenantId` is het bedrijf van het brondocument: het verslag hoort bij hetzelfde bedrijf, wie de verzending ook startte.
 */
export async function prepareDocument(type: DocumentType, id: string, label: string, recipient: string, pdf: string, tenantId?: string | null) {
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  const token = crypto.randomUUID() + crypto.randomUUID();
  const { data, error } = await supabaseAdmin.from('document_deliveries').insert({
    document_type: type, document_id: id, label, recipient, token_hash: await tokenHash(token), pdf_base64: pdf,
    ...(tenantId ? { tenant_id: tenantId } : {}),
  }).select('id').single();
  if (error || !data) throw new Error('Documentlink kon niet voorbereid worden. Er is geen mail verstuurd.');
  return {
    url: documentLink(token),
    async send(action: () => Promise<void>) {
      let accepted = false;
      try {
        await action(); accepted = true;
        const { error: saveError } = await supabaseAdmin.from('document_deliveries').update({ status: 'accepted', sent_at: new Date().toISOString() }).eq('id', data.id);
        if (saveError) console.error('Documentrapport opslaan mislukt', saveError.code);
      } catch (e) {
        await supabaseAdmin.from('document_deliveries').update({ status: accepted ? 'accepted' : e instanceof DeliveryRejected ? 'failed' : 'uncertain' }).eq('id', data.id);
        throw e;
      }
    },
  };
}