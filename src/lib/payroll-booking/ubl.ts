/**
 * Facts of the received Peppol document that payroll booking checks against the annex. Read from
 * the stored original UBL, never from edited invoice lines. Amounts are integer cents.
 */
import { normalizeVat } from "./annex";

export type UblFacts = {
  root: string; documentCount: number; typeCode: string | null; currency: string | null; otherCurrencies: string[];
  invoiceNumber: string | null; issueDate: string | null;
  supplierVat: string | null; supplierCountry: string | null; customerVat: string | null; customerCountry: string | null;
  exclCents: number | null; inclCents: number | null; payableCents: number | null; taxCents: number | null;
  subtotals: { percent: number | null; category: string | null; taxableCents: number; taxCents: number }[];
  lines: { netCents: number; percent: number | null }[];
  paymentMeansCodes: string[];
};

const blocks = (xml: string, tag: string) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}>`, "g"))].map((m) => m[1] ?? "");
const first = (xml: string, tag: string) => blocks(xml, tag)[0]?.trim() ?? null;
/** "1234.50" → 123450; UBL amounts use a dot and at most two decimals here. */
export function ublCents(text: string | null): number | null {
  if (text === null || !/^-?\d+(\.\d{1,2})?$/.test(text.trim())) return null;
  const neg = text.trim().startsWith("-");
  const [whole = "0", frac = ""] = text.trim().replace("-", "").split(".");
  const c = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return neg ? -c : c;
}
const pct = (text: string | null) => (text !== null && /^\d+(\.\d+)?$/.test(text.trim()) ? Number(text) : null);

export function ublFacts(xml: string): UblFacts {
  const root = /<(?:[\w-]+:)?(Invoice|CreditNote)\b/.exec(xml)?.[1] ?? "";
  const documentCount = (xml.match(/<(?:[\w-]+:)?(?:Invoice|CreditNote)[\s>]/g) ?? []).length;
  const withoutLines = xml.replace(/<(?:[\w-]+:)?InvoiceLine\b[\s\S]*?<\/(?:[\w-]+:)?InvoiceLine>/g, "");
  const head = withoutLines.replace(/<(?:[\w-]+:)?(AccountingSupplierParty|AccountingCustomerParty|AdditionalDocumentReference|PaymentMeans|TaxTotal|LegalMonetaryTotal)\b[\s\S]*?<\/(?:[\w-]+:)?\1>/g, "");
  const party = (tag: string) => {
    const p = first(withoutLines, tag) ?? "";
    const tax = blocks(p, "PartyTaxScheme").map((b) => first(b, "CompanyID")).find(Boolean) ?? null;
    return { vat: normalizeVat(tax), country: first(first(p, "Country") ?? "", "IdentificationCode") };
  };
  const supplier = party("AccountingSupplierParty"), customer = party("AccountingCustomerParty");
  const taxTotal = first(withoutLines, "TaxTotal") ?? "";
  const money = first(withoutLines, "LegalMonetaryTotal") ?? "";
  const currencies = [...new Set([...xml.matchAll(/currencyID="([^"]+)"/g)].map((m) => m[1] ?? ""))];
  const currency = first(head, "DocumentCurrencyCode");
  return {
    root, documentCount, typeCode: first(head, "InvoiceTypeCode"), currency, otherCurrencies: currencies.filter((c) => c !== currency),
    invoiceNumber: first(head, "ID"), issueDate: first(head, "IssueDate"),
    supplierVat: supplier.vat, supplierCountry: supplier.country, customerVat: customer.vat, customerCountry: customer.country,
    exclCents: ublCents(first(money, "TaxExclusiveAmount")), inclCents: ublCents(first(money, "TaxInclusiveAmount")), payableCents: ublCents(first(money, "PayableAmount")),
    taxCents: ublCents(first(taxTotal.replace(/<(?:[\w-]+:)?TaxSubtotal\b[\s\S]*?<\/(?:[\w-]+:)?TaxSubtotal>/g, ""), "TaxAmount")),
    subtotals: blocks(taxTotal, "TaxSubtotal").map((s) => ({ percent: pct(first(s, "Percent")), category: first(first(s, "TaxCategory") ?? "", "ID"),
      taxableCents: ublCents(first(s, "TaxableAmount")) ?? NaN, taxCents: ublCents(first(s, "TaxAmount")) ?? NaN })),
    lines: blocks(xml, "InvoiceLine").map((l) => ({ netCents: ublCents(first(l, "LineExtensionAmount")) ?? NaN, percent: pct(first(first(l, "ClassifiedTaxCategory") ?? "", "Percent")) })),
    paymentMeansCodes: blocks(withoutLines, "PaymentMeansCode").map((c) => c.trim()),
  };
}

/** Every PDF embedded in the Peppol document, as base64, in document order. */
export const embeddedPdfs = (xml: string) =>
  [...xml.matchAll(/<(?:[\w-]+:)?EmbeddedDocumentBinaryObject[^>]*mimeCode="application\/pdf"[^>]*>([\s\S]*?)<\//gi)].map((m) => (m[1] ?? "").replace(/\s/g, "")).filter(Boolean);
