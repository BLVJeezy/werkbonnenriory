import { describe, expect, it } from 'vitest';
import { creditOffsetCandidates, invoiceCreditCandidates, creditOffsetPreview, paymentStateMap, purchaseOpenAmount } from './purchase-credit';

const invoice = { id: 'f', kind: 'factuur', status: 'goedgekeurd', total: 1000, supplier_id: 's', supplier_name: 'Facq' };
const credit = { id: 'c', kind: 'creditnota', status: 'goedgekeurd', total: 250, supplier_id: 's', supplier_name: 'Facq' };

describe('aankoopcreditnota afboeken', () => {
  it('kiest vanuit de factuur alleen beschikbare goedgekeurde creditnota’s van dezelfde leverancier', () => {
    const rows = [invoice, credit, { ...credit, id: 'other', supplier_id: 'x' }, { ...credit, id: 'review', status: 'te_controleren' }, { ...credit, id: 'paid', status: 'betaald' }, { ...credit, id: 'full' }, { ...credit, id: 'partial', total: -300 }];
    const states = paymentStateMap([{ id: 'full', paid: 250, credited: 250 }, { id: 'partial', paid: 100, credited: 100 }]);
    expect(invoiceCreditCandidates(invoice, rows, states).map((x) => [x.row.id, x.open])).toEqual([['c', 250], ['partial', 200]]);
  });
  it('laat na afboeking alleen het saldo over om te betalen', () => {
    expect(purchaseOpenAmount(invoice, { paid: 250 })).toBe(750);
    expect(purchaseOpenAmount(invoice)).toBe(1000);
  });
  it('rekent een creditnota met negatief bedrag als positief saldo', () => { expect(purchaseOpenAmount({ ...credit, total: -250 }, { paid: 100 })).toBe(150); });
  it('toont niets meer open bij een betaald document', () => { expect(purchaseOpenAmount({ ...invoice, status: 'betaald' })).toBe(0); });
  it('stelt alleen open, goedgekeurde facturen van dezelfde leverancier voor', () => {
    const rows = [invoice, { ...invoice, id: 'other', supplier_id: 'x' }, { ...invoice, id: 'paid', status: 'betaald' }, { ...invoice, id: 'review', status: 'te_controleren' }, { ...invoice, id: 'staged', status: 'betaling_klaargezet' }, { ...invoice, id: 'full' }, credit];
    const states = paymentStateMap([{ id: 'full', paid: 1000, credited: 0 }]);
    expect(creditOffsetCandidates(credit, rows, states).map((x) => x.row.id)).toEqual(['f', 'staged']);
  });
  it('vergelijkt op naam wanneer een leverancierskoppeling ontbreekt', () => {
    expect(creditOffsetCandidates({ ...credit, supplier_id: null }, [{ ...invoice, supplier_name: ' FACQ ' }], new Map())).toHaveLength(1);
    expect(creditOffsetCandidates({ ...credit, supplier_id: null, supplier_name: '' }, [{ ...invoice, supplier_name: '' }], new Map())).toHaveLength(0);
  });
  it('weigert meer af te boeken dan de creditnota of de factuur toelaat', () => {
    expect(creditOffsetPreview(250, 1000, 300).error).toMatch(/creditnota/);
    expect(creditOffsetPreview(250, 100, 250).error).toMatch(/factuur/);
    expect(creditOffsetPreview(250, 1000, 0).error).toMatch(/groter dan 0/);
  });
  it('berekent beide restsaldi', () => { expect(creditOffsetPreview(250, 1000, 250)).toEqual({ error: null, creditRemaining: 0, invoiceRemaining: 750 }); });
});
