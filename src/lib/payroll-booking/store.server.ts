/**
 * BookingStore on a database client. Two variants share every read:
 *  - the owner's: the signed-in admin's own client, so row-level security and the owner functions decide;
 *  - the unattended one: the server's privileged client, every read scoped to the one company that
 *    switched unattended booking on, and writing only through the two service-only database functions.
 */
import { normalizeVat } from "./annex";
import type { BookingRow, BookingStore, PostResult, StoredInvoice } from "./process";
import { BOOKING_SOURCE, PAYROLL_COST, TRUSTED_SUPPLIER_VAT, bankWindowEnd, centsOfNumber, lastDayOf, referenceKey, sameInvoiceEntry, supplierControlAccount, type Reason, type Settings } from "./rules";

const BUCKET = "aankoopfacturen";
const fail = (error: { message: string } | null) => { if (error) throw new Error(error.message); };
const INVOICE_COLUMNS = "id,source,kind,supplier_name,supplier_vat,invoice_number,invoice_date,net,vat,total,peppyrus_message_id,original_ubl_path,created_at";
type InvoiceDbRow = { id: string; source: string; kind: string; supplier_name: string; supplier_vat: string | null; invoice_number: string | null; invoice_date: string | null; net: number; vat: number; total: number; peppyrus_message_id: string | null; original_ubl_path: string | null; created_at?: string | null };
/** Calendar day in Belgium of a timestamp. */
export const brusselsDate = (iso: string | Date | null | undefined) => { const d = iso ? new Date(iso) : null; return d && !Number.isNaN(d.getTime()) ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels" }).format(d) : null; };
export const toStoredInvoice = (p: InvoiceDbRow): StoredInvoice => ({
  id: p.id, source: p.source, kind: p.kind, supplierName: p.supplier_name, supplierVat: p.supplier_vat, invoiceNumber: p.invoice_number, invoiceDate: p.invoice_date,
  netCents: centsOfNumber(Number(p.net)), vatCents: centsOfNumber(Number(p.vat)), totalCents: centsOfNumber(Number(p.total)), peppolMessageId: p.peppyrus_message_id, ublPath: p.original_ubl_path,
  receivedDate: brusselsDate(p.created_at),
});
export const toBookingRow = (b: { status: string; payroll_period: string | null; annex_sha256: string | null; ubl_sha256: string | null; reasons: unknown }): BookingRow => ({
  status: b.status === "geboekt" ? "geboekt" : "te_controleren", period: b.payroll_period ? String(b.payroll_period).slice(0, 7) : null,
  annexSha256: b.annex_sha256, ublSha256: b.ubl_sha256, reasons: Array.isArray(b.reasons) ? (b.reasons as Reason[]) : [],
});
export const toSettings = (d: { enabled?: boolean; employer_vat?: string | null; mapping?: unknown; unattended_enabled?: boolean; unattended_from?: string | null } | null | undefined): Settings => ({
  enabled: d?.enabled === true, employerVat: d?.employer_vat ?? null, mapping: Array.isArray(d?.mapping) ? (d.mapping as Settings["mapping"]) : [],
  unattended: d?.unattended_enabled === true, unattendedFrom: d?.unattended_from ? String(d.unattended_from).slice(0, 10) : null,
});
/** Coarse lower bound for a timestamp filter; the exact Belgian calendar day is checked afterwards and again in the database. */
const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
const VAT_FILTER = "%0413%278%990%";
const trusted = (rows: { id: string; supplier_vat: string | null }[] | null) => (rows ?? []).filter((p) => normalizeVat(p.supplier_vat) === TRUSTED_SUPPLIER_VAT).map((p) => p.id);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the booking tables are not in the generated types until the pending database file is applied
type Db = any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Is this invoice already in the purchase journal? Gathers what sameInvoiceEntry needs for every entry tied to the invoice or
 * carrying its number as reference (white space and case aside). The database decides again, the same way, before it books.
 */
async function bookedElsewhere(db: Db, companyId: string, invoice: StoredInvoice): Promise<boolean> {
  const entries = () => db.from("fin_journal_entries").select("id,source,source_ref,reference,description,fin_journal_lines(account,debit,credit)").eq("company_id", companyId).eq("journal", "aankoop");
  const direct = await entries().eq("source_ref", invoice.id).limit(1); fail(direct.error);
  if ((direct.data ?? []).length) return true;
  const key = referenceKey(invoice.invoiceNumber);
  if (!key) return false;
  // Coarse filter (any characters between those of the number); the exact comparison follows in sameInvoiceEntry.
  const byNumber = await entries().ilike("reference", `%${[...key].map((ch) => (/[%_\\]/.test(ch) ? `\\${ch}` : ch)).join("%")}%`).order("id").limit(100); fail(byNumber.error);
  type E = { source: string; source_ref: string | null; reference: string | null; description: string | null; fin_journal_lines: { account: string; debit: number; credit: number }[] | null };
  const rows = ((byNumber.data ?? []) as E[]).filter((e) => referenceKey(e.reference) === key);
  if (!rows.length) return false;
  const ids = [...new Set(rows.map((e) => e.source_ref).filter((r): r is string => !!r && UUID.test(r)))];
  const simplaRefs = [...new Set(rows.filter((e) => e.source === "simpla" && e.source_ref).map((e) => e.source_ref as string))];
  const purchases = ids.length ? await db.from("purchase_invoices").select("id,supplier_vat,supplier_name").in("id", ids) : { data: [], error: null }; fail(purchases.error);
  const finance = ids.length ? await db.from("fin_invoices").select("id,counterparty").eq("company_id", companyId).in("id", ids) : { data: [], error: null }; fail(finance.error);
  const simpla = simplaRefs.length ? await db.from("fin_invoices").select("source_ref,counterparty").eq("company_id", companyId).eq("source", "simpla").in("source_ref", simplaRefs) : { data: [], error: null }; fail(simpla.error);
  const purchaseOf = new Map<string, { supplierVat: string | null; supplierName: string | null }>((purchases.data ?? []).map((q: { id: string; supplier_vat: string | null; supplier_name: string | null }) => [q.id, { supplierVat: q.supplier_vat, supplierName: q.supplier_name }]));
  const financeOf = new Map<string, string | null>((finance.data ?? []).map((f: { id: string; counterparty: string | null }) => [f.id, f.counterparty]));
  const simplaOf = new Map<string, string | null>((simpla.data ?? []).map((f: { source_ref: string; counterparty: string | null }) => [f.source_ref, f.counterparty]));
  return rows.some((e) => sameInvoiceEntry({
    sourceRef: e.source_ref, reference: e.reference, description: e.description, linkedPurchase: (e.source_ref && purchaseOf.get(e.source_ref)) || null,
    linkedCounterparty: (e.source_ref && (financeOf.get(e.source_ref) ?? (e.source === "simpla" ? simplaOf.get(e.source_ref) : null))) || null,
    lines: (e.fin_journal_lines ?? []).map((l) => ({ account: l.account, debit: Number(l.debit), credit: Number(l.credit) })),
  }, { id: invoice.id, invoiceNumber: invoice.invoiceNumber, supplierVat: invoice.supplierVat, supplierName: invoice.supplierName, totalCents: invoice.totalCents }));
}

type Shared = Omit<BookingStore, "mode" | "company" | "candidates" | "post" | "markReview">;
function shared(db: Db): Shared {
  const chartOf = async (companyId: string) => {
    const { data, error } = await db.from("fin_accounts").select("number,name,active").eq("company_id", companyId).order("number"); fail(error);
    return (data ?? []) as { number: string; name: string; active: boolean }[];
  };
  return {
    async settings(companyId) {
      const { data, error } = await db.from("payroll_booking_settings").select("enabled,employer_vat,mapping,unattended_enabled,unattended_from").eq("company_id", companyId).maybeSingle(); fail(error);
      return toSettings(data);
    },
    chart: chartOf,
    async invoice(id) {
      const { data, error } = await db.from("purchase_invoices").select(INVOICE_COLUMNS).eq("id", id).maybeSingle(); fail(error);
      return data ? toStoredInvoice(data) : null;
    },
    async booking(invoiceId) {
      const { data, error } = await db.from("payroll_invoice_bookings").select("status,payroll_period,annex_sha256,ubl_sha256,reasons").eq("purchase_invoice_id", invoiceId).maybeSingle(); fail(error);
      return data ? toBookingRow(data) : null;
    },
    async ledger(companyId, invoice, period) {
      const booked = await db.from("payroll_invoice_bookings").select("purchase_invoice_id,payroll_period,annex_sha256").eq("company_id", companyId).eq("status", "geboekt"); fail(booked.error);
      const invoiceBookedElsewhere = await bookedElsewhere(db, companyId, invoice);
      let otherPayrollLines = 0, bankPayrollLines = 0;
      if (period) {
        const lines = (from: string, to: string) => db.from("fin_journal_lines").select("account,debit,credit,fin_journal_entries!inner(entry_date,journal,source)").eq("company_id", companyId)
          .gte("fin_journal_entries.entry_date", from).lte("fin_journal_entries.entry_date", to);
        type L = { account: string; debit: number; credit: number; fin_journal_entries: { journal: string; source: string } };
        const other = await lines(`${period}-01`, lastDayOf(period)).not("fin_journal_entries.journal", "in", "(bank,aankoop,verkoop)").neq("fin_journal_entries.source", BOOKING_SOURCE)
          .or("and(credit.gt.0,account.like.45%),and(debit.gt.0,account.like.618%),and(debit.gt.0,account.like.62%)").order("id").limit(50); fail(other.error);
        otherPayrollLines = (other.data ?? []).filter((l: L) => (Number(l.credit) > 0 && /^45[345]/.test(l.account)) || (Number(l.debit) > 0 && /^(618|62)/.test(l.account))).length;
        // Read-only look at the bank journal: wages or advances already booked straight to a payroll cost account.
        const bank = await lines(`${period}-01`, bankWindowEnd(period, invoice.invoiceDate)).eq("fin_journal_entries.journal", "bank").gt("debit", 0)
          .or("account.like.618%,account.like.620%,account.like.621%,account.like.623%").order("id").limit(50); fail(bank.error);
        bankPayrollLines = (bank.data ?? []).filter((l: L) => Number(l.debit) > 0 && PAYROLL_COST.test(l.account)).length;
      }
      // Bank entries already tied to this invoice: anything but a plain payment of the supplier account is not ours to interpret.
      const [alloc, tx, chart] = await Promise.all([
        db.from("fin_bank_allocations").select("entry_id").eq("company_id", companyId).eq("purchase_invoice_id", invoice.id).not("entry_id", "is", null),
        db.from("fin_bank_tx").select("entry_id").eq("company_id", companyId).eq("matched_purchase_invoice_id", invoice.id).not("entry_id", "is", null),
        chartOf(companyId),
      ]); fail(alloc.error); fail(tx.error);
      const linked = [...new Set<string>([...(alloc.data ?? []), ...(tx.data ?? [])].map((r: { entry_id: string }) => r.entry_id))];
      let settlementConflicts = 0;
      if (linked.length) {
        const control = supplierControlAccount(chart);
        const hit = await db.from("fin_journal_lines").select("account,debit").eq("company_id", companyId).in("entry_id", linked).gt("debit", 0).order("id").limit(200); fail(hit.error);
        settlementConflicts = (hit.data ?? []).filter((l: { account: string }) => l.account !== control).length;
      }
      const closed = await db.from("fin_journal_entries").select("entry_date").eq("company_id", companyId).eq("source", "jaarafsluiting"); fail(closed.error);
      const months = await db.from("fin_months").select("month").eq("company_id", companyId).eq("costs_complete", true); fail(months.error);
      return {
        booked: (booked.data ?? []).map((b: { purchase_invoice_id: string; payroll_period: string; annex_sha256: string | null }) => ({ invoiceId: b.purchase_invoice_id, period: String(b.payroll_period).slice(0, 7), annexSha256: b.annex_sha256 })),
        invoiceBookedElsewhere, otherPayrollLines, bankPayrollLines, settlementConflicts,
        closedYears: [...new Set<string>((closed.data ?? []).map((r: { entry_date: string }) => String(r.entry_date).slice(0, 4)))],
        lockedMonths: (months.data ?? []).map((r: { month: string }) => String(r.month).slice(0, 7)),
      };
    },
    async readFile(path) {
      const { data, error } = await db.storage.from(BUCKET).download(path);
      return error || !data ? null : new Uint8Array(await data.arrayBuffer());
    },
    async pdfPages(bytes) { const { extractAnnexPages } = await import("./annex-pdf.server"); return extractAnnexPages(bytes); },
  };
}
const rpc = async (db: Db, name: string, args: Record<string, unknown>) => { const { data, error } = await db.rpc(name, args); fail(error); return data as PostResult; };

/** The signed-in owner: row-level security and the owner database functions decide what is allowed. */
export function supabaseBookingStore(db: Db): BookingStore {
  return {
    ...shared(db), mode: "eigenaar",
    async company() {
      const { data, error } = await db.from("companies").select("id,name"); fail(error);
      const own = (data ?? []).filter((c: { name: string }) => c.name.trim().toLowerCase() === "riory bv");
      return own.length === 1 ? { id: own[0].id as string } : null;
    },
    async candidates(companyId) {
      const { data, error } = await db.from("purchase_invoices").select("id,supplier_vat").eq("source", "peppol").eq("kind", "factuur").ilike("supplier_vat", VAT_FILTER).order("invoice_date").limit(200); fail(error);
      const { data: done, error: e2 } = await db.from("payroll_invoice_bookings").select("purchase_invoice_id").eq("company_id", companyId).eq("status", "geboekt"); fail(e2);
      const booked = new Set((done ?? []).map((d: { purchase_invoice_id: string }) => d.purchase_invoice_id));
      return trusted(data).filter((id) => !booked.has(id));
    },
    post: (companyId, invoiceId, source, divers, aankoop) => rpc(db, "payroll_booking_post", { _company: companyId, _invoice: invoiceId, _source: source, _divers: divers, _aankoop: aankoop }),
    markReview: (companyId, invoiceId, source, reasons) => rpc(db, "payroll_booking_mark_review", { _company: companyId, _invoice: invoiceId, _source: source, _reasons: reasons }),
  };
}

/**
 * The unattended run. `admin` is the server's privileged client and is never handed a user's input:
 * the company comes from the owner's own setting, invoices from the database, amounts from the
 * stored Peppol original. The database functions it calls take no company and re-check the scope.
 */
export function serviceBookingStore(admin: Db): BookingStore {
  const base = shared(admin);
  return {
    ...base, mode: "automaat",
    async company() {
      const { data, error } = await admin.from("payroll_booking_settings").select("company_id,companies!inner(name)").eq("enabled", true).eq("unattended_enabled", true); fail(error);
      const own = (data ?? []).filter((r: { companies: { name: string } }) => r.companies.name.trim().toLowerCase() === "riory bv");
      return own.length === 1 ? { id: own[0].company_id as string } : null;
    },
    async candidates(companyId) {
      const from = (await base.settings(companyId)).unattendedFrom;
      if (!from) return [];
      const { data, error } = await admin.from("purchase_invoices").select("id,supplier_vat").eq("source", "peppol").eq("kind", "factuur").ilike("supplier_vat", VAT_FILTER)
        .gte("invoice_date", from).gte("created_at", `${dayBefore(from)}T00:00:00Z`).order("invoice_date").limit(25); fail(error);
      const ids = trusted(data);
      if (!ids.length) return [];
      // Each invoice gets one unattended attempt; whatever went to review waits for the owner.
      const { data: seen, error: e2 } = await admin.from("payroll_invoice_bookings").select("purchase_invoice_id").in("purchase_invoice_id", ids); fail(e2);
      const known = new Set((seen ?? []).map((d: { purchase_invoice_id: string }) => d.purchase_invoice_id));
      return ids.filter((id) => !known.has(id));
    },
    post: (_companyId, invoiceId, source, divers, aankoop) => rpc(admin, "payroll_booking_service_post", { _invoice: invoiceId, _source: source, _divers: divers, _aankoop: aankoop }),
    markReview: (_companyId, invoiceId, source, reasons) => rpc(admin, "payroll_booking_service_review", { _invoice: invoiceId, _source: source, _reasons: reasons }),
  };
}
