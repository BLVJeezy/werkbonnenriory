/** Removing a payment never reopens a completed work order or clears its signature. */
export function removePaymentPatch() {
  return { paid_method: null, paid_amount: null, paid_at: null };
}
/** Invoice paid amount after a work-order payment is removed: only that payment comes off, never below zero. */
export function invoicePaidAfterRemoval(invoicePaid: number, workOrderPaid: number) {
  return Math.max(0, Math.round((Number(invoicePaid || 0) - Number(workOrderPaid || 0)) * 100) / 100);
}

export type ReceivedPayment = { amount: number; difference: number; error: string | null };
/**
 * Het werkelijk ontvangen bedrag zoals het is ingevuld, naast het werkbontotaal. Het wordt nooit gelijkgezet aan het totaal:
 * `difference` = totaal min ontvangen (positief: te weinig ontvangen) en blijft zichtbaar.
 */
export function receivedPayment(input: string, total: number): ReceivedPayment {
  const text = input.trim().replace(/\s|€/g, "").replace(",", ".");
  const amount = /^\d+(\.\d{1,2})?$/.test(text) ? Math.round(Number(text) * 100) / 100 : NaN;
  if (!Number.isFinite(amount) || amount <= 0) return { amount: 0, difference: 0, error: "Vul het werkelijk ontvangen bedrag in (bijvoorbeeld 371,46)." };
  return { amount, difference: Math.round((Number(total || 0) - amount) * 100) / 100, error: null };
}
/** Tekst bij een verschil tussen werkbontotaal en werkelijk ontvangen bedrag; leeg wanneer ze gelijk zijn. */
export function paymentDifferenceText(difference: number, format: (n: number) => string): string {
  if (Math.abs(difference) < 0.005) return "";
  return `${format(Math.abs(difference))} ${difference > 0 ? "minder" : "meer"} ontvangen dan het werkbontotaal`;
}
