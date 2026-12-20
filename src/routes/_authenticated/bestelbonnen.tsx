import { createFileRoute, Link, useRouter } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { queryOptions, useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { CustomerPicker } from '@/components/CustomerPicker';
import { SearchSelect } from '@/components/SearchSelect';
import { supabase } from '@/integrations/supabase/client';
import { invoiceSalesOrder, listSalesOrders, saveSalesOrder, salesOrderPdf } from '@/lib/sales-orders.functions';
import { ORDER_STATUS, orderTotals, salesOrderInput, type OrderLine, type SalesOrder, type SalesOrderInput } from '@/lib/sales-orders';
import { useCompanyDocuments } from '@/lib/use-company-documents';
import { useRole } from '@/lib/use-role';
import { useVatExempt } from '@/lib/use-vat-exempt';
import { vatRateForCustomer } from '@/lib/vat-number';
import { deliverFile } from '@/lib/file-download';

const ordersQuery = (page: number) => queryOptions({ queryKey: ['bestelbonnen', page], queryFn: () => listSalesOrders({ data: { page } }) });
const pageNumber = (raw: number | undefined) => Math.max(0, Math.min(100000, Math.floor(raw || 0)));
export const Route = createFileRoute('/_authenticated/bestelbonnen')({
  validateSearch: (s: Record<string, unknown>): { page?: number } => ({ ...(Number.isFinite(Number(s['page'])) ? { page: Number(s['page']) } : {}) }),
  loaderDeps: ({ search }) => ({ page: pageNumber(search.page) }),
  loader: async ({ context, deps }) => { await context.queryClient.ensureQueryData(ordersQuery(deps.page)); },
  errorComponent: ({ error, reset }) => {
    const router = useRouter();
    return <div className="space-y-3"><p role="alert">{error instanceof Error ? error.message : 'Bestelbonnen laden mislukt.'}</p><Button onClick={async () => { await router.invalidate(); reset(); }}>Opnieuw proberen</Button></div>;
  },
  notFoundComponent: () => <p>Bestelbon niet gevonden.</p>,
  head: () => ({ meta: [{ title: 'Bestelbonnen — Bedrijfsportaal' }, { name: 'description', content: 'Bestellingen van klanten vastleggen met producten, aantallen en prijzen, zonder interventie.' }, { property: 'og:title', content: 'Bestelbonnen — Bedrijfsportaal' }, { property: 'og:description', content: 'Bestellingen van klanten vastleggen zonder interventie.' }, { property: 'og:type', content: 'website' }, { name: 'twitter:card', content: 'summary' }, { name: 'robots', content: 'noindex' }] }),
  component: OrdersPage,
});
const money = (n: number) => n.toLocaleString('nl-BE', { style: 'currency', currency: 'EUR' });
function OrdersPage() {
  const page = pageNumber(Route.useSearch().page);
  const { data } = useSuspenseQuery(ordersQuery(page));
  const role = useRole();
  const documents = useCompanyDocuments();
  const [editing, setEditing] = useState<SalesOrder | 'new' | null>(null);
  if (role !== 'admin') return <p>Bestelbonnen zijn alleen beschikbaar voor de beheerder.</p>;
  return <div className="space-y-5">
    <header className="space-y-2"><h1 className="text-3xl font-black uppercase">Bestelbonnen</h1><p className="text-sm text-muted-foreground">Producten die een klant bestelt, zonder interventie. Een bestelbon is geen factuur.</p>
      <Button disabled={!documents.ready || documents.mode === 'werkbon'} onClick={() => setEditing('new')}>Nieuwe bestelbon</Button></header>
    {data.orders.length === 0 ? <div className="rounded-lg border bg-card p-6"><p>Nog geen bestelbonnen.</p><p className="mt-1 text-sm text-muted-foreground">Maak een bestelbon met een klant en de bestelde producten.</p></div> :
      <ul className="space-y-3">{data.orders.map(order => <li key={order.id} className="space-y-3 rounded-lg border bg-card p-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3"><div className="min-w-0"><p className="font-bold">{order.number} · {order.customer.name}</p><p className="text-sm text-muted-foreground">{order.order_date} · {ORDER_STATUS[order.status]}</p></div><p className="font-mono font-semibold">{money(order.total)}</p></div>
        <OrderInvoice order={order} />
        <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" onClick={() => setEditing(order)}>Bekijken / aanpassen</Button><OrderDownload order={order} /></div>
      </li>)}</ul>}
    <div className="flex items-center gap-3"><Button variant="outline" asChild disabled={page === 0}><Link to="/bestelbonnen" search={{ page: Math.max(0, page-1) }} aria-disabled={page === 0}>Vorige</Link></Button><span className="text-sm">Pagina {page+1} · {data.count} bestelbonnen</span><Button variant="outline" asChild disabled={(page+1)*25 >= data.count}><Link to="/bestelbonnen" search={{ page: page+1 }} aria-disabled={(page+1)*25 >= data.count}>Volgende</Link></Button></div>
    {editing && <OrderEditor order={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
  </div>;
}
function OrderInvoice({ order }: { order: SalesOrder }) {
  const qc = useQueryClient();
  const invoice = useServerFn(invoiceSalesOrder);
  const [confirming, setConfirming] = useState(false);
  const mutation = useMutation({ mutationFn: () => invoice({ data: { id: order.id } }), onSuccess: async result => {
    await Promise.all([qc.invalidateQueries({ queryKey: ['bestelbonnen'] }), qc.invalidateQueries({ queryKey: ['facturen'] })]);
    setConfirming(false);
    toast.success(`Factuur ${result.number} staat klaar als concept bij Facturen.`);
  } });
  if (order.invoice_id) return <div className="flex flex-wrap items-center gap-2"><span className="text-sm">Factuur aangemaakt</span><Button variant="outline" size="sm" asChild><Link to="/facturen">Naar facturen</Link></Button></div>;
  if (order.status === 'geannuleerd') return <p className="text-sm text-muted-foreground">Geannuleerde bestelbonnen kunnen niet gefactureerd worden.</p>;
  return <div className="space-y-2">
    <Button size="sm" disabled={mutation.isPending} onClick={() => { mutation.reset(); setConfirming(true); }}>Factuur maken</Button>
    {confirming && <div className="space-y-3 rounded-md border p-3">
      <p className="text-sm">Maak van {order.number} een conceptfactuur voor {money(order.total)}? Klant, producten, btw en opmerking worden overgenomen. Er wordt niets verstuurd of betaald.</p>
      {mutation.isError && <p role="alert" className="text-sm text-destructive">{mutation.error.message}</p>}
      <div className="flex flex-wrap gap-2"><Button size="sm" disabled={mutation.isPending} onClick={() => mutation.mutate()}>{mutation.isPending ? 'Factuur maken…' : 'Conceptfactuur aanmaken'}</Button><Button variant="outline" size="sm" disabled={mutation.isPending} onClick={() => setConfirming(false)}>Annuleren</Button></div>
    </div>}
  </div>;
}
function OrderDownload({ order }: { order: SalesOrder }) {
  const pdf = useServerFn(salesOrderPdf);
  const [file, setFile] = useState<{ blob: Blob; filename: string } | null>(null);
  const prepare = useMutation({ mutationFn: () => pdf({ data: { id: order.id } }), onSuccess: data => {
    const bytes = Uint8Array.from(atob(data.base64), c => c.charCodeAt(0));
    setFile({ blob: new Blob([bytes], { type: 'application/pdf' }), filename: data.filename });
  }, onError: e => toast.error(e.message) });
  return file ? <Button variant="outline" size="sm" onClick={() => { void deliverFile(file.blob, file.filename); }}>PDF downloaden</Button> : <Button variant="outline" size="sm" disabled={prepare.isPending} onClick={() => prepare.mutate()}>{prepare.isPending ? 'PDF maken…' : 'PDF voorbereiden'}</Button>;
}
function OrderEditor({ order, onClose }: { order: SalesOrder | null; onClose: () => void }) {
  const qc = useQueryClient();
  const exempt = useVatExempt();
  const [customerId, setCustomerId] = useState(order?.customer_id ?? '');
  const [lines, setLines] = useState<OrderLine[]>(order?.lines ?? []);
  const [note, setNote] = useState(order?.note ?? '');
  const [status, setStatus] = useState<SalesOrderInput['status']>(order?.status ?? 'concept');
  const [problem, setProblem] = useState('');
  const choices = useQuery({ queryKey: ['bestelbon-keuzes'], queryFn: async () => {
    const customers: { id: string; name: string; street: string | null; house_number: string | null; postal_code: string | null; city: string | null; default_vat_rate: number | null; vat_number: string | null; vrij_beroep: boolean }[] = [];
    for (let offset = 0; ; ) {
      const { data, error } = await supabase.from('customers').select('id,name,street,house_number,postal_code,city,default_vat_rate,vat_number,vrij_beroep').order('created_at', { ascending: false }).order('id').range(offset, offset+999);
      if (error) throw error; if (!data.length) break; customers.push(...data); offset += data.length;
    }
    const products: { id: string; name: string; description: string; unit: string; price: number }[] = [];
    for (let offset = 0; ; ) {
      const { data, error } = await supabase.from('products').select('id,name,description,unit,price').order('id').range(offset, offset+999);
      if (error) throw error; if (!data.length) break; products.push(...data); offset += data.length;
    }
    return { customers, products };
  } });
  const customer = choices.data?.customers.find(c => c.id === customerId);
  const rate = exempt ? 0 : vatRateForCustomer(customer?.vat_number, Number(customer?.default_vat_rate ?? 21), undefined, { postalCode: customer?.postal_code, vrijBeroep: customer?.vrij_beroep ?? false });
  const totals = orderTotals(lines);
  const save = useServerFn(saveSalesOrder);
  const mutation = useMutation({ mutationFn: save, onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['bestelbonnen'] }); toast.success('Bestelbon opgeslagen'); onClose(); }, onError: e => setProblem(e.message) });
  const patch = (index: number, next: Partial<OrderLine>) => { setProblem(''); setLines(rows => rows.map((row,i) => i === index ? { ...row, ...next } : row)); };
  const submit = () => {
    const result = salesOrderInput.safeParse({ id: order?.id ?? null, customerId, lines, note, status });
    if (!result.success) { setProblem(result.error.issues[0]?.message ?? 'Controleer de bestelbon.'); return; }
    setProblem(''); mutation.mutate({ data: result.data });
  };
  return <Dialog open onOpenChange={open => { if (!open && !mutation.isPending) onClose(); }}><DialogContent className="max-h-[90dvh] w-[calc(100vw_-_1rem)] overflow-y-auto p-4 sm:max-w-4xl sm:p-6"><DialogHeader><DialogTitle>{order?.number ?? 'Nieuwe bestelbon'}</DialogTitle></DialogHeader>
    <div className="min-w-0 space-y-4">
      <div className="space-y-2"><Label htmlFor="bestelbon-klant">Klant</Label><CustomerPicker id="bestelbon-klant" customers={choices.data?.customers ?? []} value={customerId} placeholder="Kies klant" onChange={id => { setCustomerId(id); setProblem(''); }} /></div>
      {choices.isPending && <p className="text-sm text-muted-foreground">Klanten en producten laden…</p>}
      {choices.isError && <p role="alert" className="text-destructive">Klanten en producten laden mislukt. <Button variant="outline" onClick={() => void choices.refetch()}>Opnieuw proberen</Button></p>}
      <div className="space-y-2"><Label>Product toevoegen</Label><SearchSelect options={(choices.data?.products ?? []).map(p => ({ value: p.id, label: p.name, search: p.description }))} value="" placeholder="Kies product" modal onChange={id => {
        const p = choices.data?.products.find(p => p.id === id); if (p) setLines(rows => [...rows, { description: [p.name,p.description].filter(Boolean).join('\n'), quantity: 1, unit: p.unit, unitPrice: Number(p.price), vatRate: rate as OrderLine['vatRate'] }]);
      }} /><Button variant="outline" size="sm" disabled={lines.length >= 100} onClick={() => setLines(rows => [...rows, { description: '', quantity: 1, unit: 'st', unitPrice: 0, vatRate: rate as OrderLine['vatRate'] }])}>Vrije productlijn</Button></div>
      {lines.map((line,i) => <div key={i} className="space-y-3 rounded-md border p-3">
        <div className="space-y-1"><Label htmlFor={`order-desc-${i}`}>Product {i+1}</Label><Textarea id={`order-desc-${i}`} value={line.description} onChange={e => patch(i,{ description: e.target.value })} /></div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="min-w-0"><Label htmlFor={`order-qty-${i}`}>Aantal</Label><Input id={`order-qty-${i}`} type="number" min="0.001" step="any" value={line.quantity} onChange={e => patch(i,{ quantity: Number(e.target.value) })} /></div>
          <div className="min-w-0"><Label htmlFor={`order-unit-${i}`}>Eenheid</Label><Input id={`order-unit-${i}`} value={line.unit} onChange={e => patch(i,{ unit: e.target.value })} /></div>
          <div className="min-w-0"><Label htmlFor={`order-price-${i}`}>Prijs excl. btw</Label><Input id={`order-price-${i}`} type="number" min="0" step="0.01" value={line.unitPrice} onChange={e => patch(i,{ unitPrice: Number(e.target.value) })} /></div>
          <div className="min-w-0"><Label htmlFor={`order-vat-${i}`}>Btw</Label><select id={`order-vat-${i}`} className="h-10 w-full rounded-md border bg-background px-2" disabled={exempt} value={line.vatRate} onChange={e => patch(i,{ vatRate: Number(e.target.value) as OrderLine['vatRate'] })}>{(exempt ? [0] : [0,6,12,21]).map(v => <option key={v} value={v}>{v}%</option>)}</select></div>
        </div>
        <div className="flex items-center justify-between gap-2"><span className="font-mono text-sm">{money(totals.lines[i]?.amount ?? 0)} excl. btw</span><Button variant="outline" size="sm" aria-label={`Productlijn ${i+1} verwijderen`} onClick={() => setLines(rows => rows.filter((_,j) => j!==i))}>Verwijderen</Button></div>
      </div>)}
      <div className="space-y-1"><Label htmlFor="order-status">Status</Label><select id="order-status" className="h-10 w-full min-w-0 max-w-full rounded-md border bg-background px-3" value={status} onChange={e => setStatus(e.target.value as SalesOrderInput['status'])}>{Object.entries(ORDER_STATUS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</select></div>
      <div><Label htmlFor="order-note">Opmerking</Label><Textarea id="order-note" value={note} onChange={e => setNote(e.target.value)} /></div>
      <div className="rounded-md bg-muted p-3 text-right text-sm"><p>Subtotaal {money(totals.net)}</p><p>Btw {money(totals.vat)}</p><p className="mt-1 text-lg font-bold">Totaal {money(totals.total)}</p></div>
      <p className="text-sm text-muted-foreground">Bewaren maakt geen interventie, factuur, betaling of voorraadbeweging. Een factuur maak je later met de knop op de bestelbon.{order?.invoice_id && ' De bestaande factuur verandert niet mee als je deze bestelbon aanpast.'}</p>
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>Annuleren</Button><Button disabled={mutation.isPending || choices.isPending || choices.isError} onClick={submit}>{mutation.isPending ? 'Bewaren…' : 'Bestelbon opslaan'}</Button></div>
    </div>
  </DialogContent></Dialog>;
}
