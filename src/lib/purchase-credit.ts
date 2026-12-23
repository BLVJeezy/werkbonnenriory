/** Afboeken van een aankoopcreditnota tegen een aankoopfactuur: zuivere rekenregels, gedeeld door lijst, dialoog en betaalbestand. */
export type PurchaseDoc = { id: string; kind: string; status: string; total: number | string; supplier_id?: string | null; supplier_name?: string | null };
export type PurchasePaymentState = { id: string; paid: number | string; credited: number | string };

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Wat nog openstaat: het documentbedrag min alles wat al voldaan is (bank, verdeling, creditnota). Betaald = niets meer open. */
export function purchaseOpenAmount(doc: Pick<PurchaseDoc, 'status' | 'total'>, state?: Pick<PurchasePaymentState, 'paid'> | null) {
  if (doc.status === 'betaald') return 0;
  return r2(Math.max(0, Math.abs(Number(doc.total)) - Number(state?.paid ?? 0)));
}

export function sameSupplier(a: PurchaseDoc, b: PurchaseDoc) {
  if (a.supplier_id && b.supplier_id) return a.supplier_id === b.supplier_id;
  const name = (v?: string | null) => (v ?? '').trim().toLowerCase();
  return !!name(a.supplier_name) && name(a.supplier_name) === name(b.supplier_name);
}

/** Facturen waartegen deze creditnota afgeboekt kan worden: zelfde leverancier, goedgekeurd of klaargezet, met een open saldo. */
export function creditOffsetCandidates<T extends PurchaseDoc>(credit: PurchaseDoc, rows: T[], states: Map<string, PurchasePaymentState>) {
  return rows
    .filter((r) => r.id !== credit.id && r.kind === 'factuur' && ['goedgekeurd', 'betaling_klaargezet'].includes(r.status) && sameSupplier(credit, r))
    .map((r) => ({ row: r, open: purchaseOpenAmount(r, states.get(r.id)) }))
    .filter((x) => x.open > 0);
}

/** Creditnota's waarmee deze factuur kan worden afgeboekt. */
export function invoiceCreditCandidates<T extends PurchaseDoc>(invoice: PurchaseDoc, rows: T[], states: Map<string, PurchasePaymentState>) {
  return rows
    .filter((r) => r.id !== invoice.id && r.kind === 'creditnota' && r.status === 'goedgekeurd' && sameSupplier(invoice, r))
    .map((r) => ({ row: r, open: purchaseOpenAmount(r, states.get(r.id)) }))
    .filter((x) => x.open > 0);
}

export function creditOffsetPreview(creditOpen: number, invoiceOpen: number, amount: number) {
  const value = r2(amount);
  if (!Number.isFinite(amount) || value <= 0) return { error: 'Vul een bedrag groter dan 0 in' as string | null, creditRemaining: creditOpen, invoiceRemaining: invoiceOpen };
  if (value > creditOpen + 0.001) return { error: 'Bedrag is groter dan het saldo van de creditnota', creditRemaining: creditOpen, invoiceRemaining: invoiceOpen };
  if (value > invoiceOpen + 0.001) return { error: 'Bedrag is groter dan het saldo van de factuur', creditRemaining: creditOpen, invoiceRemaining: invoiceOpen };
  return { error: null, creditRemaining: r2(creditOpen - value), invoiceRemaining: r2(invoiceOpen - value) };
}

export const paymentStateMap = (rows: PurchasePaymentState[] | null | undefined) => new Map((Array.isArray(rows) ? rows : []).map((s) => [s.id, s]));
