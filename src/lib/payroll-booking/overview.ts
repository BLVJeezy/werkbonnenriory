import type { MappingRow, Reason } from "./rules";

export type OverviewInvoice = {
  id: string; invoiceNumber: string | null; invoiceDate: string | null; total: number; source: string; kind: string;
  status: "nieuw" | "te_controleren" | "geboekt"; period: string | null; annexDocumentId: string | null; reasons: Reason[]; postedAt: string | null;
};
export type Overview = {
  /** False until the database part of this feature has been applied. */
  ready: boolean; enabled: boolean; employerVat: string | null; mapping: MappingRow[]; mappingProblems: Reason[];
  chart: { number: string; name: string }[]; supplierAccount: string | null; invoices: OverviewInvoice[];
};
