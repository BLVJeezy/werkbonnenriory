import { originSearchTerm } from './credit-note-document';
import type { HistoricChoice } from './historic-rebill';
/** Query under the caller's RLS, additionally filtered to their tenant and owned accounting companies. Short API pages do not truncate the result. */
export async function searchHistoricChoices(db: any, userId: string, input: { kind: string; query: string; offset: number }): Promise<{ rows: HistoricChoice[]; next: number | null }> {
  const { data: tenant, error: te } = await db.rpc('current_tenant_id');
  if (te || !tenant) throw new Error('Bedrijf niet beschikbaar');
  const { data: companies, error: ce } = await db.from('companies').select('id').eq('tenant_id', tenant).eq('user_id', userId).order('id');
  if (ce) throw new Error('Boekhouding kon niet gelezen worden');
  const ids = (companies ?? []).map((c: any) => c.id);
  const q = originSearchTerm(input.query);
  if (q.length < 2) return { rows: [], next: null };
  if (['original','bank'].includes(input.kind) && !ids.length) throw new Error('Geen eigen boekhouding beschikbaar');
  let offset = input.offset;
  const rows: HistoricChoice[] = [];
  let more = false;
  while (rows.length < 20) {
    let request;
    if (input.kind === 'original') {
      request = db.from('fin_invoices').select('id,number,counterparty,invoice_date,paid_amount,status,source_ref,fin_invoice_lines(ex_vat,vat)', { count: 'exact' }).eq('tenant_id', tenant).in('company_id', ids).eq('source', 'simpla').eq('direction','verkoop').eq('doc_type','factuur').ilike('number', `%${q}%`);
    } else if (input.kind === 'bank') {
      request = db.from('fin_bank_tx').select('id,amount,counterparty,description,tx_date,entry_id,matched_invoice_id', { count: 'exact' }).eq('tenant_id',tenant).in('company_id',ids).gt('amount',0);
      const number = Number(q.replace(',', '.'));
      request = Number.isFinite(number) ? request.eq('amount', number) : request.ilike('description', `%${q}%`);
    } else if (input.kind === 'customer') {
      request = db.from('customers').select('id,name,vat_number,street,house_number,postal_code,city', { count: 'exact' }).eq('tenant_id',tenant).ilike('name',`%${q}%`);
    } else {
      request = db.from('invoices').select('id,number,customer,issue_date,total,paid_amount', { count: 'exact' }).eq('tenant_id',tenant).eq('kind','factuur').ilike('number', `%${q}%`);
    }
    const { data, error, count } = await request.order('id').range(offset, offset + 19 - rows.length);
    if (error) throw new Error(`Zoeken mislukt: ${error.message}`);
    if (!Array.isArray(data) || count === null) throw new Error('Zoekresultaten zijn onvolledig; probeer opnieuw');
    if (!data.length) { more = false; break; }
    for (const r of data) {
      const customer = r.counterparty ?? r.name ?? r.customer?.name ?? '';
      const amount = input.kind === 'original' ? (r.fin_invoice_lines ?? []).reduce((sum: number,l: any) => sum + Number(l.ex_vat) + Number(l.vat),0) : Number(r.amount ?? r.total ?? 0);
      const extra = input.kind === 'bank' ? `${r.description ?? ''} — ${r.entry_id ? 'Geboekt' : 'Nog niet geboekt'} — ${r.matched_invoice_id ? 'Aan factuur gekoppeld' : 'Niet gekoppeld'}` : input.kind === 'customer' ? [r.street,r.house_number,r.postal_code,r.city].filter(Boolean).join(' ') : input.kind === 'original' ? `${r.status === 'betaald' ? 'Betaald' : 'Open'} in de boekhouding — ${r.source_ref ?? ''}` : r.source_ref ?? '';
      rows.push({ id: r.id, label: `${r.number ?? ''} ${customer}`.trim(), number: r.number ?? '', customer, date: r.invoice_date ?? r.tx_date ?? r.issue_date ?? null, amount: Math.round(amount*100)/100, paid: Number(r.paid_amount ?? 0), extra, vat: r.vat_number ?? r.customer?.vatNumber ?? null, ...(input.kind === 'bank' ? { linked: r.matched_invoice_id ?? null, booked: Boolean(r.entry_id) } : {}), ...(input.kind === 'original' ? { status: String(r.status ?? '') } : {}) });
    }
    offset += data.length;
    more = offset < count;
    if (!more) break;
  }
  return { rows, next: more ? offset : null };
}
