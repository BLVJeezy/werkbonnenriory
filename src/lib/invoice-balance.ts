/** Open sales balance from the stored payment/settlement allocation. Linked credit notes are never deducted a second time. */
export function invoiceBalance(total: number, paidAmount: number): number {
  if (!Number.isFinite(total) || !Number.isFinite(paidAmount)) throw new Error('Ongeldig factuursaldo');
  return Math.max(0, (Math.round(total * 100) - Math.round(paidAmount * 100)) / 100);
}
