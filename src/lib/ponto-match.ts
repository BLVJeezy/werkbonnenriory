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

/** Verkoopfactuur in de eigenaarscontrole. Alleen `local` (een factuur uit deze app) kan een ontvangst krijgen. */
export type SalesDoc = OpenInvoice & { local: boolean };

const reference = <T extends OpenInvoice>(tx: PontoTransaction, docs: T[]) =>
  isCardText(tx.counterpartName, tx.remittanceInformation) ? null : referencedDocs(tx.remittanceInformation, docs);

/** De mededeling verwijst naar minstens één verkoopfactuur, betaald of niet, ook als niet duidelijk is welke. */
export function referencesSales(tx: PontoTransaction, docs: OpenInvoice[]): boolean {
  const kind = reference(tx, docs)?.kind;
  return kind === "document" || kind === "tegenstrijdig";
}

/**
 * Pure: matches an incoming bank transaction to an invoice. Pass ALL sales invoices of the company, paid ones included: the remittance
 * must point to exactly one of them (structured reference first, else the full invoice number), and only then must the amount
 * equal its open balance to the cent. Card payouts never carry a customer or invoice reference, so they are never matched here.
 */
export function matchInvoice<T extends OpenInvoice & { local?: boolean }>(tx: PontoTransaction, docs: T[]): T | null {
  if (!(tx.amount > 0)) return null;
  const ref = reference(tx, docs);
  const inv = ref?.kind === "document" && ref.docs.length === 1 ? ref.docs[0] : undefined;
  if (!inv || inv.local === false) return null;
  const due = Math.round((inv.total - inv.paidAmount) * 100) / 100;
  return due > 0 && Math.abs(tx.amount - due) < 0.005 ? inv : null;
}
