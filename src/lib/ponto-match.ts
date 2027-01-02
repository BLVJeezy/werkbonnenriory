import { isCardText, referencedDocs } from "./payment-evidence";

export type PontoTransaction = {
  amount: number;
  remittanceInformation: string | null;
  executionDate: string | null;
  counterpartName: string | null;
};

export type OpenInvoice = {
  id: string;
  number: string;
  total: number;
  paidAmount: number;
};

/**
 * Pure: matches an incoming bank transaction to an open invoice.
 * The remittance must point to exactly one invoice (structured reference first, else the full invoice number) and the amount must
 * equal its open balance to the cent. Card payouts never carry a customer or invoice reference, so they are never matched here.
 */
export function matchInvoice(tx: PontoTransaction, open: OpenInvoice[]): OpenInvoice | null {
  if (!(tx.amount > 0) || isCardText(tx.counterpartName, tx.remittanceInformation)) return null;
  const ref = referencedDocs(tx.remittanceInformation, open);
  const inv = ref.kind === "document" && ref.docs.length === 1 ? ref.docs[0] : undefined;
  if (!inv) return null;
  const due = Math.round((inv.total - inv.paidAmount) * 100) / 100;
  return due > 0 && Math.abs(tx.amount - due) < 0.005 ? inv : null;
}
