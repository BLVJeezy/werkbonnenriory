/** BookingStore on the signed-in admin's own database client: row-level security and the database functions decide what is allowed. */
import { normalizeVat } from "./annex";
import type { BookingRow, BookingStore, StoredInvoice } from "./process";
import { BOOKING_SOURCE, TRUSTED_SUPPLIER_VAT, centsOfNumber, lastDayOf, type Reason, type Settings } from "./rules";

const BUCKET = "aankoopfacturen";
const fail = (error: { message: string } | null) => { if (error) throw new Error(error.message); };
const INVOICE_COLUMNS = "id,source,kind,supplier_name,supplier_vat,invoice_number,invoice_date,net,vat,total,peppyrus_message_id,original_ubl_path";
type InvoiceDbRow = { id: string; source: string; kind: string; supplier_name: string; supplier_vat: string | null; invoice_number: string | null; invoice_date: string | null; net: number; vat: number; total: number; peppyrus_message_id: string | null; original_ubl_path: string | null };
export const toStoredInvoice = (p: InvoiceDbRow): StoredInvoice => ({
  id: p.id, source: p.source, kind: p.kind, supplierName: p.supplier_name, supplierVat: p.supplier_vat, invoiceNumber: p.invoice_number, invoiceDate: p.invoice_date,
  netCents: centsOfNumber(Number(p.net)), vatCents: centsOfNumber(Number(p.vat)), totalCents: centsOfNumber(Number(p.total)), peppolMessageId: p.peppyrus_message_id, ublPath: p.original_ubl_path,
});
export const toBookingRow = (b: { status: string; payroll_period: string | null; annex_document_id: string | null; annex_sha256: string | null; annex_path: string | null; reasons: unknown }): BookingRow => ({
  status: b.status === "geboekt" ? "geboekt" : "te_controleren", period: b.payroll_period ? String(b.payroll_period).slice(0, 7) : null,
  annexDocumentId: b.annex_document_id, annexSha256: b.annex_sha256, annexPath: b.annex_path, reasons: Array.isArray(b.reasons) ? (b.reasons as Reason[]) : [],
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the booking tables are not in the generated types until the pending database file is applied
export function supabaseBookingStore(db: any): BookingStore {
  return {
    async company() {
      const { data, error } = await db.from("companies").select("id,name"); fail(error);
      const own = (data ?? []).filter((c: { name: string }) => c.name.trim().toLowerCase() === "riory bv");
      return own.length === 1 ? { id: own[0].id as string } : null;
    },
    async settings(companyId): Promise<Settings> {
      const { data, error } = await db.from("payroll_booking_settings").select("enabled,employer_vat,mapping").eq("company_id", companyId).maybeSingle(); fail(error);
      return { enabled: data?.enabled === true, employerVat: data?.employer_vat ?? null, mapping: Array.isArray(data?.mapping) ? data.mapping : [] };
    },
    async chart(companyId) {
      const { data, error } = await db.from("fin_accounts").select("number,name,active").eq("company_id", companyId).order("number"); fail(error);
      return data ?? [];
    },
    async invoice(id) {
      const { data, error } = await db.from("purchase_invoices").select(INVOICE_COLUMNS).eq("id", id).maybeSingle(); fail(error);
      return data ? toStoredInvoice(data) : null;
    },
    async candidates(companyId) {
      const { data, error } = await db.from("purchase_invoices").select("id,supplier_vat").eq("source", "peppol").eq("kind", "factuur").ilike("supplier_vat", "%0413%278%990%").order("invoice_date").limit(200); fail(error);
      const { data: done, error: e2 } = await db.from("payroll_invoice_bookings").select("purchase_invoice_id").eq("company_id", companyId).eq("status", "geboekt"); fail(e2);
      const booked = new Set((done ?? []).map((d: { purchase_invoice_id: string }) => d.purchase_invoice_id));
      return (data ?? []).filter((p: { id: string; supplier_vat: string | null }) => normalizeVat(p.supplier_vat) === TRUSTED_SUPPLIER_VAT && !booked.has(p.id)).map((p: { id: string }) => p.id);
    },
    async booking(invoiceId) {
      const { data, error } = await db.from("payroll_invoice_bookings").select("status,payroll_period,annex_document_id,annex_sha256,annex_path,reasons").eq("purchase_invoice_id", invoiceId).maybeSingle(); fail(error);
      return data ? toBookingRow(data) : null;
    },
    async ledger(companyId, invoice, period) {
      const booked = await db.from("payroll_invoice_bookings").select("purchase_invoice_id,payroll_period,annex_document_id").eq("company_id", companyId).eq("status", "geboekt"); fail(booked.error);
      const own = await db.from("fin_journal_entries").select("id,reference,source_ref").eq("company_id", companyId).eq("journal", "aankoop")
        .or(`source_ref.eq.${invoice.id}${invoice.invoiceNumber ? `,reference.eq."${invoice.invoiceNumber.replace(/"/g, "")}"` : ""}`).limit(5); fail(own.error);
      let otherPayrollLines = 0;
      if (period) {
        const lines = await db.from("fin_journal_lines").select("account,debit,credit,fin_journal_entries!inner(entry_date,journal,source)").eq("company_id", companyId)
          .gte("fin_journal_entries.entry_date", `${period}-01`).lte("fin_journal_entries.entry_date", lastDayOf(period)).order("id").limit(1000); fail(lines.error);
        otherPayrollLines = (lines.data ?? []).filter((l: { account: string; debit: number; credit: number; fin_journal_entries: { journal: string; source: string } }) =>
          !["bank", "aankoop", "verkoop"].includes(l.fin_journal_entries.journal) && l.fin_journal_entries.source !== BOOKING_SOURCE
          && ((Number(l.credit) > 0 && /^45[345]/.test(l.account)) || (Number(l.debit) > 0 && /^(618|62)/.test(l.account)))).length;
      }
      const closed = await db.from("fin_journal_entries").select("entry_date").eq("company_id", companyId).eq("source", "jaarafsluiting"); fail(closed.error);
      const months = await db.from("fin_months").select("month").eq("company_id", companyId).eq("costs_complete", true); fail(months.error);
      return {
        booked: (booked.data ?? []).map((b: { purchase_invoice_id: string; payroll_period: string; annex_document_id: string | null }) => ({ invoiceId: b.purchase_invoice_id, period: String(b.payroll_period).slice(0, 7), documentId: b.annex_document_id })),
        invoiceBookedElsewhere: (own.data ?? []).length > 0, otherPayrollLines,
        closedYears: [...new Set<string>((closed.data ?? []).map((r: { entry_date: string }) => String(r.entry_date).slice(0, 4)))],
        lockedMonths: (months.data ?? []).map((r: { month: string }) => String(r.month).slice(0, 7)),
      };
    },
    async readFile(path) {
      const { data, error } = await db.storage.from(BUCKET).download(path);
      return error || !data ? null : new Uint8Array(await data.arrayBuffer());
    },
    async writeFile(path, bytes) {
      const { error } = await db.storage.from(BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: false });
      if (error && !/exists|duplicate|409/i.test(`${error.message} ${(error as { statusCode?: string }).statusCode ?? ""}`)) throw new Error(`Bijlage opslaan mislukt: ${error.message}`);
    },
    async rpc(name, args) { const { data, error } = await db.rpc(name, args); fail(error); return data; },
    async pdfPages(bytes) { const { extractPages } = await import("../payroll/pdf-pages.server"); return extractPages(bytes); },
  };
}
