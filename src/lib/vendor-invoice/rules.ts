/**
 * Lovable's own invoices from the yordi@riory.be mailbox → unbooked review drafts in
 * Aankoopfacturen. Pure rules: which mail and attachment may be touched, how the invoice PDF is
 * read, and when a document is refused. Nothing here trusts a file name or a sender label alone:
 * the PDF itself must name the vendor, Riory as the customer with its VAT number, and reconcile.
 * No amount is converted, no tax is added on top, nothing is marked paid or booked.
 */
import { linesOf, type PdfPage } from "@/lib/payroll/order-list";

export type VendorIntakeSettings = { enabled: boolean; mailbox: string; approvedSenders: string[]; billToName: string; billToVat: string; backfillFrom: string | null };
export const VENDOR_NAME = "Lovable Labs Incorporated";
export const SUBJECT = /^Your receipt from Lovable Labs Incorporated #[A-Za-z0-9-]{4,40}$/;
export const INVOICE_FILE = /^Invoice-([A-Z0-9]{4,16}-\d{1,8})\.pdf$/;
export const MAX_INVOICE_BYTES = 10 * 1024 * 1024;
const lower = (v: string) => v.trim().toLowerCase();
const compact = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

export type MailVerdict = { accept: true } | { accept: false; reason: string };
export type VendorMail = { mailbox: string; from: string; subject: string; hasAttachments: boolean; authenticationResults: string | null };

export function judgeVendorMail(mail: VendorMail, settings: VendorIntakeSettings): MailVerdict {
  if (!settings.enabled) return { accept: false, reason: "intake_disabled" };
  if (settings.approvedSenders.length === 0 || !settings.billToVat.trim() || !settings.billToName.trim()) return { accept: false, reason: "not_configured" };
  // What the connection itself reports for the signed-in mailbox, never a label on the message.
  if (lower(mail.mailbox) !== lower(settings.mailbox)) return { accept: false, reason: "wrong_mailbox" };
  if (!settings.approvedSenders.map(lower).includes(lower(mail.from))) return { accept: false, reason: "sender_not_approved" };
  if (!SUBJECT.test(mail.subject.trim())) return { accept: false, reason: "subject_not_matching" }; // also excludes news, forecasts, support, forwards and replies
  if (!mail.hasAttachments) return { accept: false, reason: "no_attachments" };
  // Delivered sender proof must be present and pass for the sender's own domain (the Apple relay signs as itself).
  const auth = mail.authenticationResults?.toLowerCase() ?? null;
  if (auth === null) return { accept: false, reason: "authentication_missing" };
  const domain = lower(mail.from).split("@")[1] ?? "";
  const org = domain.split(".").slice(-2).join(".");
  const aligned = [...auth.matchAll(/header\.(?:from|d)=([a-z0-9.-]+)/g)].some((m) => m[1] === domain || m[1] === org || m[1]?.endsWith(`.${org}`));
  const pass = (key: string) => new RegExp(`\\b${key}=pass\\b`).test(auth);
  if (/\b(dmarc|spf|dkim)=fail\b/.test(auth) || !aligned || !(pass("dmarc") || (pass("spf") && pass("dkim")))) return { accept: false, reason: "authentication_failed" };
  return { accept: true };
}

export type VendorAttachment = { name: string; contentType: string; size: number; isInline: boolean };
/** Only the original invoice PDF. Receipts, pay links, images and anything else are never opened. Returns the number in the file name. */
export function invoiceAttachment(a: VendorAttachment): string | null {
  if (a.isInline || a.size <= 0 || a.size > MAX_INVOICE_BYTES) return null;
  if (lower(a.contentType).split(";")[0] !== "application/pdf") return null;
  return INVOICE_FILE.exec(a.name)?.[1] ?? null;
}
export const isPdf = (head: Uint8Array) => head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46 && head[4] === 0x2d;

export type VendorHints = { reverseCharge: boolean; paidByCard: boolean; amountDueCents: number | null; linesSummarised: boolean };
export type VendorInvoice = {
  invoiceNumber: string; invoiceDate: string; dueDate: string | null; currency: "EUR";
  netCents: number; vatCents: number; totalCents: number; vatRate: number;
  lines: { description: string; quantity: number; unitCents: number; amountCents: number }[];
  hints: VendorHints;
};
export type ParseResult = { ok: true; invoice: VendorInvoice } | { ok: false; reason: string; detail?: string };

const MONTHS: Record<string, string> = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };
function isoDate(text: string): string | null {
  const m = /^([A-Za-z]+) (\d{1,2}), (\d{4})$/.exec(text.trim());
  const month = m?.[1] ? MONTHS[m[1].toLowerCase()] : undefined;
  if (!m || !month) return null;
  const iso = `${m[3]}-${month}-${(m[2] ?? "").padStart(2, "0")}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}
const MONEY = /(?:(€|\$|US\$)\s?(-?\d{1,3}(?:,\d{3})*\.\d{2})|(-?\d{1,3}(?:,\d{3})*\.\d{2})\s?(EUR|USD))/g;
type Money = { cents: number; currency: "EUR" | "USD" };
function moneyIn(text: string): Money[] {
  return [...text.matchAll(MONEY)].map((m) => {
    const raw = (m[2] ?? m[3] ?? "").replace(/,/g, "");
    const [whole = "0", frac = "00"] = raw.replace("-", "").split(".");
    const cents = (Number(whole) * 100 + Number(frac)) * (raw.startsWith("-") ? -1 : 1);
    return { cents, currency: (m[1] === "€" || m[4] === "EUR" ? "EUR" : "USD") as "EUR" | "USD" };
  });
}

/**
 * Reads the invoice from positioned PDF text and checks it against the owner's configuration.
 * Refuses instead of guessing: an unknown layout, another customer, another currency or sums
 * that do not reconcile never become a draft.
 */
export function readVendorInvoice(pages: PdfPage[], settings: Pick<VendorIntakeSettings, "billToName" | "billToVat">, fileNumber: string): ParseResult {
  const lines = pages.flatMap((p) => linesOf(p).map((l) => l.text.replace(/\s+/g, " ").trim()));
  const text = lines.join("\n");
  if (text.trim().length < 40) return { ok: false, reason: "no_text" };
  if (lines.some((l) => /^Receipt( number)?\b/.test(l)) || !lines.some((l) => /^Invoice$/.test(l))) return { ok: false, reason: "not_an_invoice" };
  if (!text.includes(VENDOR_NAME)) return { ok: false, reason: "vendor_not_confirmed" };
  const number = /Invoice number\s*:?\s*([A-Z0-9]{4,16}-\d{1,8})\b/.exec(text)?.[1];
  if (!number) return { ok: false, reason: "invoice_number_missing" };
  if (number !== fileNumber) return { ok: false, reason: "number_differs_from_file" };
  // The invoice must be addressed to Riory: the exact VAT number and the company name, both from the owner's settings.
  if (!compact(text).includes(compact(settings.billToVat)) || compact(settings.billToVat).length < 8) return { ok: false, reason: "bill_to_vat_mismatch" };
  if (!compact(text).includes(compact(settings.billToName))) return { ok: false, reason: "bill_to_name_mismatch" };
  const issued = /Date of issue\s*:?\s*([A-Za-z]+ \d{1,2}, \d{4})/.exec(text)?.[1];
  const invoiceDate = issued ? isoDate(issued) : null;
  if (!invoiceDate) return { ok: false, reason: "invoice_date_missing" };
  const due = /Date due\s*:?\s*([A-Za-z]+ \d{1,2}, \d{4})/.exec(text)?.[1];
  const dueDate = due ? isoDate(due) : null;

  const amountOn = (label: RegExp): Money | null | "many" => {
    const hits = lines.filter((l) => label.test(l)).map((l) => moneyIn(l).at(-1)).filter((m): m is Money => !!m);
    const distinct = new Set(hits.map((h) => `${h.cents}${h.currency}`));
    return distinct.size === 0 ? null : distinct.size > 1 ? "many" : hits[0] ?? null;
  };
  const subtotal = amountOn(/^Subtotal\b/), total = amountOn(/^Total\b(?! excluding)/), exTax = amountOn(/^Total excluding tax\b/);
  const due_ = amountOn(/^Amount due\b/), paid = amountOn(/^Amount paid\b/);
  if (subtotal === "many" || total === "many" || exTax === "many" || due_ === "many") return { ok: false, reason: "amounts_ambiguous" };
  if (!total) return { ok: false, reason: "total_missing" };
  const net = exTax ?? subtotal;
  if (!net) return { ok: false, reason: "subtotal_missing" };
  const everyMoney = moneyIn(text);
  if (everyMoney.some((m) => m.currency !== "EUR")) return { ok: false, reason: "currency_not_eur", detail: "USD" };
  if (total.cents <= 0 || net.cents <= 0) return { ok: false, reason: "credit_or_zero_amount" };
  const reverseCharge = /reverse[- ]charge/i.test(text);
  const taxLines = lines.filter((l) => /^(VAT|Tax|BTW)\b/i.test(l) && !/reverse/i.test(l) && !/^Tax to be paid/i.test(l));
  const taxAmounts = taxLines.map((l) => moneyIn(l).at(-1)?.cents).filter((c): c is number => c !== undefined);
  const vatCents = taxAmounts.reduce((s, c) => s + c, 0);
  if (net.cents + vatCents !== total.cents) return { ok: false, reason: "amounts_do_not_reconcile" };
  if (reverseCharge && vatCents !== 0) return { ok: false, reason: "reverse_charge_with_tax" };
  const rate = vatCents === 0 ? 0 : Math.round((vatCents / net.cents) * 10000) / 100;
  if (vatCents !== 0 && ![6, 12, 21].includes(rate)) return { ok: false, reason: "tax_rate_unclear" };

  // Item rows between the table header and the subtotal: "<description> <qty> <unit price> [<tax %>] <amount>".
  const start = lines.findIndex((l) => /^Description\b/.test(l)), end = lines.findIndex((l) => /^Subtotal\b/.test(l));
  const rows: VendorInvoice["lines"] = [];
  if (start >= 0 && end > start) {
    let pending = "";
    for (const line of lines.slice(start + 1, end)) {
      const m = /^(.*?)\s+(\d+(?:\.\d+)?)\s+\S*\d\.\d{2}\S*(?:\s+\d+(?:\.\d+)?%)?\s+\S*\d\.\d{2}\S*$/.exec(line);
      const money = moneyIn(line);
      if (m && money.length >= 2) { rows.push({ description: `${pending} ${m[1] ?? ""}`.trim(), quantity: Number(m[2]), unitCents: money[0]?.cents ?? 0, amountCents: money.at(-1)?.cents ?? 0 }); pending = ""; }
      else if (money.length === 0) { if (rows.length > 0 && !pending) { const last = rows[rows.length - 1]; if (last) last.description = `${last.description} ${line}`.trim(); } else pending = `${pending} ${line}`.trim(); }
    }
  }
  const summed = rows.reduce((s, r) => s + r.amountCents, 0);
  const linesSummarised = rows.length === 0 || summed !== net.cents;
  return { ok: true, invoice: {
    invoiceNumber: number, invoiceDate, dueDate, currency: "EUR", netCents: net.cents, vatCents, totalCents: total.cents, vatRate: rate,
    lines: linesSummarised ? [{ description: "Lovable (zie originele factuur)", quantity: 1, unitCents: net.cents, amountCents: net.cents }] : rows,
    hints: { reverseCharge, paidByCard: paid !== null && paid !== "many" && paid.cents > 0, amountDueCents: due_ ? due_.cents : null, linesSummarised },
  } };
}

const eur = (cents: number) => cents / 100;
/** The document handed to the existing purchase intake. Tax exactly as printed; nothing is added. */
export function toPurchaseDocument(invoice: VendorInvoice) {
  return {
    supplierName: VENDOR_NAME, supplierVat: null, supplierIban: null, supplierBic: null, invoiceNumber: invoice.invoiceNumber, invoiceDate: invoice.invoiceDate, dueDate: invoice.dueDate,
    lines: invoice.lines.map((l) => {
      const vat = Math.round(l.amountCents * invoice.vatRate) / 100;
      return { description: l.description, quantity: l.quantity, unit: "st", unitPrice: eur(l.unitCents), amount: eur(l.amountCents), vatRate: invoice.vatRate, net: eur(l.amountCents), vat: Math.round(vat) / 100, total: null, discountPercent: null, discountAmount: null };
    }),
    net: eur(invoice.netCents), vat: eur(invoice.vatCents), total: eur(invoice.totalCents), paymentRef: null,
  };
}

export const REASON_LABEL: Record<string, string> = {
  no_text: "Geen leesbare tekst in de PDF", not_an_invoice: "Dit is een ontvangstbewijs, geen factuur", vendor_not_confirmed: "De PDF noemt Lovable Labs Incorporated niet",
  invoice_number_missing: "Factuurnummer niet gevonden", number_differs_from_file: "Het nummer in de PDF wijkt af van de bestandsnaam", bill_to_vat_mismatch: "Het btw-nummer van Riory staat niet op de factuur",
  bill_to_name_mismatch: "De factuur is niet aan Riory gericht", invoice_date_missing: "Factuurdatum niet gevonden", amounts_ambiguous: "Meer dan één verschillend totaal gevonden",
  total_missing: "Totaal niet gevonden", subtotal_missing: "Bedrag zonder btw niet gevonden", currency_not_eur: "De factuur is niet in euro; bedragen worden nooit omgerekend",
  credit_or_zero_amount: "Creditnota of nulbedrag: zelf nakijken", amounts_do_not_reconcile: "Netto en btw tellen niet op tot het totaal", reverse_charge_with_tax: "Btw verlegd, maar er staat toch btw op",
  tax_rate_unclear: "Btw-tarief niet duidelijk", already_present: "Deze factuur stond al in Aankoopfacturen of in de boekhouding", version_conflict: "Zelfde factuurnummer, ander bestand: nakijken",
  pdf_unreadable: "PDF kon niet gelezen worden", not_a_pdf: "Bijlage is geen PDF",
};
