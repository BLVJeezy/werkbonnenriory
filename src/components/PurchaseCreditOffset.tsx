import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { toast } from 'sonner';
import { Scale } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/SearchableSelect';
import { euro } from '@/lib/billing';
import { creditOffsetCandidates, creditOffsetPreview, purchaseOpenAmount, type PurchaseDoc, type PurchasePaymentState } from '@/lib/purchase-credit';
import { offsetPurchaseCreditNote, undoPurchaseCreditOffset } from '@/lib/purchase-credit.functions';

type Row = PurchaseDoc & { invoice_number: string | null; invoice_date: string | null; due_date: string | null };
const day = (v: string | null) => (v ? new Date(v).toLocaleDateString('nl-BE') : '—');
const parse = (v: string) => Number(v.replace(',', '.'));

/** Aankoopcreditnota afboeken tegen een open factuur van dezelfde leverancier; het saldo blijft over voor het betaalbestand. */
export function PurchaseCreditOffset({ credit, rows, states, disabled = false, onSaved }: { credit: Row; rows: Row[]; states: Map<string, PurchasePaymentState>; disabled?: boolean; onSaved: () => Promise<unknown> }) {
  const offset = useServerFn(offsetPurchaseCreditNote);
  const undo = useServerFn(undoPurchaseCreditOffset);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [replaceFile, setReplaceFile] = useState(false);
  const [undoId, setUndoId] = useState<string | null>(null);
  const creditOpen = purchaseOpenAmount(credit, states.get(credit.id));
  const candidates = useMemo(() => creditOffsetCandidates(credit, rows, states), [credit, rows, states]);
  const chosen = candidates.find((c) => c.row.id === invoiceId);
  const staged = chosen?.row.status === 'betaling_klaargezet';
  const preview = chosen ? creditOffsetPreview(creditOpen, chosen.open, parse(amount)) : null;
  const { data: applied = [], refetch } = useQuery({
    queryKey: ['purchase_credit_allocations', credit.id], enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.from('purchase_credit_allocations').select('id,invoice_id,amount,created_at').eq('credit_id', credit.id).order('created_at');
      if (error) throw new Error(error.message);
      return data ?? [];
    },
  });
  const hasApplied = Number(states.get(credit.id)?.credited ?? 0) > 0;
  if (credit.status === 'te_controleren' || (creditOpen <= 0 && !hasApplied)) return null;

  function pick(id: string) {
    setInvoiceId(id); setReplaceFile(false);
    const c = candidates.find((x) => x.row.id === id);
    setAmount(c ? String(Math.min(creditOpen, c.open).toFixed(2)) : '');
  }
  async function save() {
    if (!chosen || !preview || preview.error || busy) return;
    setBusy(true);
    try {
      const r = await offset({ data: { creditId: credit.id, invoiceId: chosen.row.id, amount: Math.round(parse(amount) * 100) / 100, replacePaymentFile: staged && replaceFile, confirmed: true } });
      await Promise.all([onSaved(), refetch()]);
      toast.success(r.invoiceRemaining > 0 ? `${euro(r.amount)} afgeboekt; ${euro(r.invoiceRemaining)} blijft te betalen` : `${euro(r.amount)} afgeboekt; de factuur is volledig voldaan`);
      setInvoiceId(''); setAmount(''); setReplaceFile(false);
      if (r.creditRemaining <= 0) setOpen(false);
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Afboeken mislukt'); }
    finally { setBusy(false); }
  }
  async function undoOne(id: string) {
    setBusy(true);
    try {
      await undo({ data: { allocationId: id, confirmed: true } });
      await Promise.all([onSaved(), refetch()]);
      setUndoId(null); toast.success('Afboeking ongedaan gemaakt');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Ongedaan maken mislukt'); }
    finally { setBusy(false); }
  }

  return <>
    <Button size="sm" variant={creditOpen > 0 ? 'default' : 'outline'} disabled={disabled || busy} onClick={() => setOpen(true)}><Scale className="size-4" />{creditOpen > 0 ? 'Afboeken met factuur' : 'Afboeking bekijken'}</Button>
    <Dialog open={open} onOpenChange={(value) => { if (!busy) setOpen(value); }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100vw_-_1rem)] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Creditnota afboeken</DialogTitle>
          <DialogDescription>{credit.supplier_name} · {credit.invoice_number ?? 'zonder nummer'} · nog {euro(creditOpen)} van {euro(Math.abs(Number(credit.total)))} beschikbaar</DialogDescription>
        </DialogHeader>
        {applied.length > 0 && (
          <div className="space-y-2 rounded border border-border p-3 text-sm">
            <p className="font-bold">Al afgeboekt</p>
            {applied.map((a) => {
              const inv = rows.find((r) => r.id === a.invoice_id);
              return (
                <div key={a.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                  <span className="min-w-0 truncate">{euro(Number(a.amount))} op factuur <span className="font-mono">{inv?.invoice_number ?? '—'}</span> · {day(a.created_at)}</span>
                  {undoId === a.id
                    ? <span className="flex gap-1"><Button size="sm" variant="destructive" disabled={busy} onClick={() => undoOne(a.id)}>Bevestigen</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setUndoId(null)}>Annuleren</Button></span>
                    : <Button size="sm" variant="outline" className="text-destructive" disabled={busy} onClick={() => setUndoId(a.id)}>Ongedaan maken</Button>}
                </div>
              );
            })}
          </div>
        )}
        {creditOpen > 0 && (candidates.length ? (
          <fieldset disabled={busy} className="min-w-0 space-y-3">
            <div className="space-y-1">
              <Label htmlFor={`offset-invoice-${credit.id}`}>Openstaande factuur van {credit.supplier_name}</Label>
              <SearchableSelect id={`offset-invoice-${credit.id}`} className="w-full rounded border border-border bg-background p-2 text-sm" value={invoiceId} onChange={(e) => pick(e.target.value)}>
                <option value="">Kies een factuur…</option>
                {candidates.map((c) => <option key={c.row.id} value={c.row.id}>{c.row.invoice_number ?? 'zonder nummer'} · {day(c.row.invoice_date)} · open {euro(c.open)}{c.row.status === 'betaling_klaargezet' ? ' · betaalbestand gemaakt' : ''}</option>)}
              </SearchableSelect>
            </div>
            {chosen && <>
              <div className="space-y-1">
                <Label htmlFor={`offset-amount-${credit.id}`}>Af te boeken bedrag (€)</Label>
                <Input id={`offset-amount-${credit.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
              {preview?.error
                ? <p className="text-sm font-bold text-destructive">{preview.error}</p>
                : preview && <div className="rounded bg-muted p-3 text-sm">
                    <p>Saldo factuur na afboeking: <strong>{euro(preview.invoiceRemaining)}</strong>{preview.invoiceRemaining > 0 ? ' — dit bedrag komt in het SEPA-betaalbestand.' : ' — er hoeft niets meer betaald te worden.'}</p>
                    <p>Resterend op de creditnota: <strong>{euro(preview.creditRemaining)}</strong></p>
                  </div>}
              {staged && (
                <label className="flex items-start gap-2 rounded border border-destructive p-3 text-sm">
                  <Checkbox checked={replaceFile} onCheckedChange={(v) => setReplaceFile(v === true)} className="mt-0.5" />
                  <span>Voor deze factuur is al een betaalbestand met het volledige bedrag gemaakt. Ik gebruik dat bestand niet meer bij de bank en maak een nieuw bestand voor het saldo.</span>
                </label>
              )}
            </>}
          </fieldset>
        ) : <p className="text-sm text-muted-foreground">Er is geen goedgekeurde, openstaande factuur van deze leverancier. Keur de factuur eerst goed om ze hier te kunnen kiezen.</p>)}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Sluiten</Button>
          {creditOpen > 0 && candidates.length > 0 && <Button disabled={busy || !chosen || !preview || !!preview.error || (staged && !replaceFile)} onClick={save}>{busy ? 'Afboeken…' : 'Afboeken'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
