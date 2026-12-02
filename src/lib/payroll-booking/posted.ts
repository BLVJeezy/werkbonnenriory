/**
 * "Already booked through Loonfacturen boeken", for the ordinary screens (Aankoopfacturen, Boekhouding). Read-only and
 * advisory: it only shows a status and keeps an already booked payroll invoice out of the ordinary booking list. The
 * database decides: a second purchase booking of the same invoice is refused inside its own transaction, whatever a screen shows.
 */
import { referenceKey, supplierNamedIn } from "./rules";

export type PostedPayrollInvoice = { purchaseInvoiceId: string; invoiceNumber: string | null; supplierName: string | null; total: number | null; period: string | null; postedAt: string | null };
type Result<T> = PromiseLike<{ data: T[] | null; error: unknown }>;
type Query<T> = { select(columns: string): { eq(column: string, value: string): Result<T>; in(column: string, values: string[]): Result<T> } };
/** The part of the database client this needs; the booking table is not in the generated types until the pending database file is applied. */
export type PostedDb = { from(table: string): unknown };

/** Booked payroll invoices the signed-in user may see. Empty when the feature's tables do not exist yet, or without access: never an error. */
export async function loadPostedPayrollInvoices(db: PostedDb): Promise<PostedPayrollInvoice[]> {
  try {
    type B = { purchase_invoice_id: string; invoice_number: string | null; payroll_period: string | null; posted_at: string | null };
    const booked = await (db.from("payroll_invoice_bookings") as Query<B>).select("purchase_invoice_id,invoice_number,payroll_period,posted_at").eq("status", "geboekt");
    if (booked.error || !booked.data?.length) return [];
    type P = { id: string; supplier_name: string | null; total: number | null };
    const invoices = await (db.from("purchase_invoices") as Query<P>).select("id,supplier_name,total").in("id", booked.data.map((b) => b.purchase_invoice_id));
    const byId = new Map((invoices.data ?? []).map((p) => [p.id, p]));
    return booked.data.map((b) => ({ purchaseInvoiceId: b.purchase_invoice_id, invoiceNumber: b.invoice_number, supplierName: byId.get(b.purchase_invoice_id)?.supplier_name ?? null,
      total: byId.get(b.purchase_invoice_id)?.total == null ? null : Number(byId.get(b.purchase_invoice_id)?.total), period: b.payroll_period ? String(b.payroll_period).slice(0, 7) : null, postedAt: b.posted_at }));
  } catch { return []; }
}

/**
 * The booked payroll invoice a Finance purchase document stands for: same invoice number (white space and case aside) and
 * the same supplier by name or the same total. A bare number is not enough: another supplier may use it.
 */
export function postedPayrollFor(doc: { direction: string; number: string | null; counterparty: string | null; total: number | null }, posted: PostedPayrollInvoice[]): PostedPayrollInvoice | null {
  const key = referenceKey(doc.number);
  if (doc.direction !== "aankoop" || !key) return null;
  return posted.find((p) => referenceKey(p.invoiceNumber) === key
    && (supplierNamedIn(p.supplierName, doc.counterparty) || (p.total !== null && doc.total !== null && p.total > 0 && Math.round(p.total * 100) === Math.round(doc.total * 100)))) ?? null;
}

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
/** "2031-03" → "maart 2031". */
export const periodLabel = (period: string | null) => { const m = /^(\d{4})-(\d{2})$/.exec(period ?? ""); return m ? `${MONTHS[Number(m[2]) - 1] ?? ""} ${m[1]}`.trim() : null; };
