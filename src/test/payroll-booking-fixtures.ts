/** Entirely fictional payroll invoice, annex and chart of accounts. No real document, person or amount is used. */
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { ChartAccount, MappingRow } from "../lib/payroll-booking/rules";

export const SUPPLIER_VAT = "BE0413278990";
export const EMPLOYER_VAT = "BE0123456749";
export type FixRow = { code: string; label: string; debit?: string; credit?: string };
export type FixDept = { code: string; name: string; rows: FixRow[]; total?: [string, string] | null };
export type FixAnnex = {
  supplier?: string; employer?: string; documentId?: string | null; period?: string | null; invoiceNumber?: string; invoiceDate?: string;
  departments?: FixDept[]; diversTotal?: [string, string] | null; aankoop?: FixRow[]; aankoopTotal?: [string, string] | null;
  extraHeader?: string[]; extraDivers?: string[]; directDebit?: boolean; omitAankoop?: boolean;
};

export const DEPARTMENTS: FixDept[] = [
  { code: "001", name: "Arbeiders", total: ["6.600,00", "6.600,00"], rows: [
    { code: "620300", label: "Bezoldigingen arbeiders", debit: "5.000,00" }, { code: "621000", label: "Werkgeversbijdragen RSZ", debit: "1.500,00" },
    { code: "623000", label: "Werkkledij en verplaatsing", debit: "100,00" }, { code: "453110", label: "Bedrijfsvoorheffing", credit: "900,00" },
    { code: "454000", label: "RSZ te betalen", credit: "2.150,00" }, { code: "455000", label: "Nettolonen", credit: "3.550,00" } ] },
  { code: "002", name: "Bedienden", total: ["3.800,00", "3.800,00"], rows: [
    { code: "620200", label: "Bezoldigingen bedienden", debit: "3.000,00" }, { code: "621000", label: "Werkgeversbijdragen RSZ", debit: "800,00" },
    { code: "453110", label: "Bedrijfsvoorheffing", credit: "600,00" }, { code: "454000", label: "RSZ te betalen", credit: "1.190,00" }, { code: "455000", label: "Nettolonen", credit: "2.010,00" } ] },
  { code: "003", name: "Bestuurder", total: ["2.000,00", "2.000,00"], rows: [
    { code: "618001", label: "Bezoldiging bestuurder", debit: "2.000,00" }, { code: "453110", label: "Bedrijfsvoorheffing", credit: "700,00" }, { code: "455000", label: "Nettolonen", credit: "1.300,00" } ] },
];
export const AANKOOP: FixRow[] = [
  { code: "454100", label: "RSZ werknemersbijdragen", debit: "1.040,00" }, { code: "454200", label: "RSZ werkgeversbijdragen", debit: "2.300,00" },
  { code: "454300", label: "Fonds voor bestaanszekerheid", debit: "60,00" }, { code: "453100", label: "Bedrijfsvoorheffing doorstorting", debit: "2.200,00" },
  { code: "613500", label: "Beheerskost", debit: "150,00" }, { code: "411000", label: "Btw 21%", debit: "31,50" }, { code: "440000", label: "Leverancier sociaal secretariaat", credit: "5.781,50" },
];
export const INVOICE = { number: "FICT-2031-0042", date: "2031-04-05", net: 5750, vat: 31.5, total: 5781.5, period: "2031-03", documentId: "BK-2031-000777" };

const DEBIT_X = 400, CREDIT_X = 480;
/** Draws the annex as a real PDF so the tests go through the real text extraction. Amounts are right-aligned under their column. */
export async function annexPdf(o: FixAnnex = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  let page = doc.addPage([595, 842]); let y = 800;
  const t = (s: string, x: number) => page.drawText(s, { x, y, size: 8, font });
  const amount = (s: string | undefined, col: number) => { if (s) page.drawText(s, { x: col + 40 - font.widthOfTextAtSize(s, 8), y, size: 8, font }); };
  const nl = (n = 12) => { y -= n; if (y < 60) { page = doc.addPage([595, 842]); y = 800; columns(); } };
  const columns = () => { t("Code", 30); t("Omschrijving", 90); t("Debet", DEBIT_X); t("Credit", CREDIT_X); nl(); };
  const row = (r: FixRow) => { t(r.code, 30); t(r.label, 90); amount(r.debit, DEBIT_X); amount(r.credit, CREDIT_X); nl(); };
  const total = (label: string, v: [string, string]) => { t(label, 30); amount(v[0], DEBIT_X); amount(v[1], CREDIT_X); nl(); };
  t("Boekhoudbijlage bij loonfactuur", 200); nl(20);
  t("Sociaal secretariaat:", 30); t(o.supplier ?? "Fictief Loonkantoor VZW BE 0413.278.990", 130); nl();
  t("Werkgever:", 30); t(o.employer ?? "Fictief Bedrijf BV BE 0123.456.749", 130); nl();
  if (o.documentId !== null) { t("Documentnummer:", 30); t(o.documentId ?? INVOICE.documentId, 130); nl(); }
  if (o.period !== null) { t("Loonperiode:", 30); t(o.period ?? "03/2031", 130); nl(); }
  t("Factuurnummer:", 30); t(o.invoiceNumber ?? INVOICE.number, 130); nl();
  t("Factuurdatum:", 30); t(o.invoiceDate ?? "05/04/2031", 130); nl();
  if (o.directDebit) { t("Betaalwijze:", 30); t("Domiciliering", 130); nl(); }
  for (const h of o.extraHeader ?? []) { t(h, 30); nl(); }
  nl(8); t("DIVERS DAGBOEK", 30); nl(); columns();
  for (const d of o.departments ?? DEPARTMENTS) {
    t(`Afdeling ${d.code} ${d.name}`, 30); nl();
    d.rows.forEach(row);
    if (d.total !== null && d.total) total(`Totaal afdeling ${d.code}`, d.total);
  }
  for (const x of o.extraDivers ?? []) { t(x, 30); nl(); }
  if (o.diversTotal !== null) total("Totaal (niet boeken)", o.diversTotal ?? ["12.400,00", "12.400,00"]);
  if (!o.omitAankoop) {
    nl(8); t("AANKOOPDAGBOEK", 30); nl(); columns();
    (o.aankoop ?? AANKOOP).forEach(row);
    if (o.aankoopTotal !== null) total("Totaal (niet boeken)", o.aankoopTotal ?? ["5.781,50", "5.781,50"]);
  }
  return doc.save();
}

const b64 = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
export type FixUbl = {
  root?: "Invoice" | "CreditNote"; typeCode?: string; currency?: string; number?: string; date?: string; supplierVat?: string; customerVat?: string; supplierCountry?: string;
  lines?: { net: string; percent: string }[]; subtotals?: { taxable: string; tax: string; percent: string; category?: string }[];
  excl?: string; tax?: string; incl?: string; payable?: string; attachments?: Uint8Array[]; paymentMeans?: string;
};
export function ublXml(o: FixUbl = {}): string {
  const cur = o.currency ?? "EUR", root = o.root ?? "Invoice";
  const lines = o.lines ?? [{ net: "3400.00", percent: "0" }, { net: "2200.00", percent: "0" }, { net: "150.00", percent: "21" }];
  const subs = o.subtotals ?? [{ taxable: "5600.00", tax: "0.00", percent: "0", category: "E" }, { taxable: "150.00", tax: "31.50", percent: "21", category: "S" }];
  const party = (vat: string, country: string) => `<cac:Party><cac:PostalAddress><cac:Country><cbc:IdentificationCode>${country}</cbc:IdentificationCode></cac:Country></cac:PostalAddress><cac:PartyTaxScheme><cbc:CompanyID>${vat}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme></cac:Party>`;
  return `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="urn:cac" xmlns:cbc="urn:cbc">
<cbc:CustomizationID>urn:fictief</cbc:CustomizationID><cbc:ID>${o.number ?? INVOICE.number}</cbc:ID><cbc:IssueDate>${o.date ?? INVOICE.date}</cbc:IssueDate>
<cbc:InvoiceTypeCode>${o.typeCode ?? "380"}</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>
${(o.attachments ?? []).map((a, i) => `<cac:AdditionalDocumentReference><cbc:ID>bijlage-${i}</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="bijlage-${i}.pdf">${b64(a)}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`).join("")}
<cac:AccountingSupplierParty>${party(o.supplierVat ?? SUPPLIER_VAT, o.supplierCountry ?? "BE")}</cac:AccountingSupplierParty>
<cac:AccountingCustomerParty>${party(o.customerVat ?? EMPLOYER_VAT, "BE")}</cac:AccountingCustomerParty>
<cac:PaymentMeans><cbc:PaymentMeansCode>${o.paymentMeans ?? "30"}</cbc:PaymentMeansCode></cac:PaymentMeans>
<cac:TaxTotal><cbc:TaxAmount currencyID="${cur}">${o.tax ?? "31.50"}</cbc:TaxAmount>${subs.map((s) => `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="${cur}">${s.taxable}</cbc:TaxableAmount><cbc:TaxAmount currencyID="${cur}">${s.tax}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>${s.category ?? "S"}</cbc:ID><cbc:Percent>${s.percent}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`).join("")}</cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="${cur}">${o.excl ?? "5750.00"}</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="${cur}">${o.excl ?? "5750.00"}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="${cur}">${o.incl ?? "5781.50"}</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="${cur}">${o.payable ?? o.incl ?? "5781.50"}</cbc:PayableAmount></cac:LegalMonetaryTotal>
${lines.map((l, i) => `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="${cur}">${l.net}</cbc:LineExtensionAmount><cac:Item><cbc:Name>Lijn ${i + 1}</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>${l.percent}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="${cur}">${l.net}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`).join("")}
</${root}>`;
}

/** The fictional company's chart: the supplier control account is 440110, there is no 440000. */
export const CHART: ChartAccount[] = [
  ["411000", "Terug te vorderen btw"], ["440110", "Leveranciers"], ["453110", "Ingehouden bedrijfsvoorheffing"], ["454000", "Rijksdienst voor sociale zekerheid"],
  ["455000", "Te betalen nettolonen"], ["613500", "Erelonen sociaal secretariaat"], ["618001", "Bezoldiging zaakvoerder"], ["620200", "Bezoldigingen bedienden"],
  ["620300", "Bezoldigingen arbeiders"], ["621000", "Werkgeversbijdragen sociale verzekeringen"], ["621200", "Aanvullende sociale bijdragen"], ["623000", "Werkkledij en verplaatsingen"],
  ["550200", "Zichtrekening"], ["700000", "Omzet"],
].map(([number = "", name = ""]) => ({ number, name, active: true }));
const nameOf = (n: string) => CHART.find((a) => a.number === n)?.name ?? "";
const m = (code: string, label: string, role: MappingRow["role"], account: string): MappingRow => ({ code, label, role, account, accountName: nameOf(account) });
/** Payroll-office codes on the left, this company's accounts on the right; the two number ranges are not the same thing. */
export const MAPPING: MappingRow[] = [
  m("620300", "Bezoldigingen arbeiders", "kost", "620300"), m("620200", "Bezoldigingen bedienden", "kost", "620200"), m("618001", "Bezoldiging bestuurder", "kost", "618001"),
  m("621000", "Werkgeversbijdragen RSZ", "kost", "621000"), m("623000", "Werkkledij en verplaatsing", "kost", "623000"),
  m("453110", "Bedrijfsvoorheffing", "bv", "453110"), m("454000", "RSZ te betalen", "rsz", "454000"), m("455000", "Nettolonen", "netto", "455000"),
  m("454100", "RSZ werknemersbijdragen", "rsz", "454000"), m("454200", "RSZ werkgeversbijdragen", "rsz", "454000"), m("454300", "Fonds voor bestaanszekerheid", "rsz", "454000"),
  m("453100", "Bedrijfsvoorheffing doorstorting", "bv", "453110"), m("613500", "Beheerskost", "beheerskost", "613500"), m("411000", "Btw 21%", "btw", "411000"),
  m("440000", "Leverancier sociaal secretariaat", "leverancier", "440110"),
];
