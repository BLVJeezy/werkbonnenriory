import type { MappingRow, Reason } from "./rules";

export type OverviewInvoice = {
  id: string; invoiceNumber: string | null; invoiceDate: string | null; total: number; source: string; kind: string;
  status: "nieuw" | "te_controleren" | "geboekt"; period: string | null; reasons: Reason[]; postedAt: string | null;
  /** Who booked it: the owner, or the unattended run. */
  postedMode: "eigenaar" | "automaat" | null;
  /** Status of the same document in Aankoopfacturen; booking here never changes it. */
  purchaseStatus: string | null;
};
export type Overview = {
  /** False until the database part of this feature has been applied. */
  ready: boolean; enabled: boolean; employerVat: string | null; mapping: MappingRow[]; mappingProblems: Reason[];
  unattended: boolean; unattendedFrom: string | null;
  chart: { number: string; name: string }[]; supplierAccount: string | null; invoices: OverviewInvoice[];
};
