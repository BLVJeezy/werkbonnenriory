/**
 * Een factuur in "Facturen zonder gekoppelde betaling" mag alleen ongedaan gemaakt worden als er werkelijk niets
 * op betaald of verrekend is: geen (deel)betaling, geen creditnota-verrekening en geen toewijzing van een bankverrichting.
 * Anders moet eerst die betaling of verrekening zelf teruggedraaid worden.
 */
export function canUndoUnpaidInvoice(
  inv: { id: string; review_status?: string | null; status?: string | null; paid_amount?: number | string | null },
  allocations: readonly { invoice_id?: string | null }[],
): boolean {
  if (inv.review_status !== "goedgekeurd" || inv.status === "betaald") return false;
  if (Math.abs(Number(inv.paid_amount ?? 0)) >= 0.005) return false;
  return !allocations.some((a) => a.invoice_id === inv.id);
}
