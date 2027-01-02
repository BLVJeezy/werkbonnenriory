import { expect, it } from 'vitest';
import { paymentDifferenceText, receivedPayment, removePaymentPatch } from './work-order-payment';
it('verwijdert bedrag, betaalwijze en betaaldatum', () => {
  expect(removePaymentPatch()).toEqual({ paid_method: null, paid_amount: null, paid_at: null });
});
it('behoudt afgeronde status en handtekening', () => {
  const row = {status:'afgetekend', signature:'handtekening', signed_at:'2026-10-28',paid_amount:203.57};
  expect({...row,...removePaymentPatch()}).toEqual({status:'afgetekend',signature:'handtekening',signed_at:'2026-10-28',paid_amount:null,paid_method:null,paid_at:null});
});
import { invoicePaidAfterRemoval } from './work-order-payment';
describe('invoicePaidAfterRemoval', () => {
  it('haalt alleen de verwijderde werkbonbetaling van de factuur', () => { expect(invoicePaidAfterRemoval(749.26, 374.63)).toBe(374.63); });
  it('gaat nooit onder nul', () => { expect(invoicePaidAfterRemoval(100, 374.63)).toBe(0); });
});

it('werkelijk ontvangen 371,46 op een werkbon van 371,66: 0,20 verschil blijft zichtbaar, niets wordt gelijkgezet', () => {
  expect(receivedPayment('371,46', 371.66)).toEqual({ amount: 371.46, difference: 0.2, error: null });
  expect(paymentDifferenceText(0.2, (n) => n.toFixed(2))).toBe('0.20 minder ontvangen dan het werkbontotaal');
  expect(receivedPayment('€ 372.00', 371.66)).toEqual({ amount: 372, difference: -0.34, error: null });
  expect(paymentDifferenceText(-0.34, (n) => n.toFixed(2))).toBe('0.34 meer ontvangen dan het werkbontotaal');
});
it('gelijk bedrag geeft geen verschiltekst; leeg, nul of onleesbaar wordt geweigerd', () => {
  expect(receivedPayment('184.12', 184.12)).toEqual({ amount: 184.12, difference: 0, error: null });
  expect(paymentDifferenceText(0, String)).toBe('');
  for (const v of ['', '0', 'abc', '12,345', '-5']) expect(receivedPayment(v, 100).error).toMatch(/werkelijk ontvangen/);
});
