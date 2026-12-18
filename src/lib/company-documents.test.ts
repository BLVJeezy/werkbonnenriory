import { describe, expect, it } from 'vitest';
import { documentMode, documentPathEnabled } from './company-documents';
import { orderTotals, salesOrderInput } from './sales-orders';
describe('documentkeuze per bedrijf', () => {
  it('houdt bestaande bedrijven op werkbonnen zonder bestelbonnen aan te zetten', () => { expect(documentMode(undefined)).toBe('werkbon'); expect(documentPathEnabled('/bestelbonnen','werkbon')).toBe(false); expect(documentPathEnabled('/kalender','werkbon')).toBe(true); });
  it('toont bij alleen bestelbonnen geen interventies maar wel klanten en facturen', () => { expect(documentPathEnabled('/bestelbonnen','bestelbon')).toBe(true); expect(documentPathEnabled('/werkbonnen/id','bestelbon')).toBe(false); expect(documentPathEnabled('/kalender','bestelbon')).toBe(false); expect(documentPathEnabled('/facturen','bestelbon')).toBe(true); expect(documentPathEnabled('/klanten','bestelbon')).toBe(true); });
  it('laat beide documentsoorten toe', () => { expect(documentPathEnabled('/bestelbonnen','beide')).toBe(true); expect(documentPathEnabled('/werkbonnen/id','beide')).toBe(true); });
});
describe('bestelling van een klant zonder interventie', () => {
  it('berekent alleen productaantallen en prijzen, zonder arbeid of kilometers', () => { const t = orderTotals([{ description: 'Geschenk', quantity: 3, unit: 'st', unitPrice: 10, vatRate: 21 }]); expect(t.lines).toHaveLength(1); expect(t.net).toBe(30); expect(t.vat).toBe(6.3); expect(t.total).toBe(36.3); });
  it('vraagt een klant en minstens één product', () => { expect(salesOrderInput.safeParse({ customerId:'', lines:[] }).success).toBe(false); });
  it('weigert negatieve aantallen of prijzen', () => { for (const values of [{ quantity: -1, unitPrice: 10 },{ quantity: 1, unitPrice: -10 }]) expect(salesOrderInput.safeParse({ customerId:'00000000-0000-4000-8000-000000000001', lines:[{ description:'Product', unit:'st',vatRate:21,...values }] }).success).toBe(false); });
});
