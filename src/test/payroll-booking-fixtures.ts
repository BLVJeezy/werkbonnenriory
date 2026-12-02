/**
 * Entirely fictional payroll invoice: a generated multi-page PDF in the layout of the payroll
 * office's original (invoice page, terms, one "Journaalposten" page per department, a last page
 * "Totaal (niet boeken)"), the Peppol UBL that embeds it, and a chart of accounts. No real
 * document, company, person or amount is used.
 */
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import { amountCents } from "../lib/payroll-booking/annex";
import type { ChartAccount, MappingRow } from "../lib/payroll-booking/rules";

export const SUPPLIER_VAT = "BE0413278990";
export const EMPLOYER_VAT = "BE0123456749";
export const EMPLOYER_NAME = "Fictief Bedrijf BV";
/** `dx` shifts the amount sideways (a tampered or misaligned row). */
export type FixRow = { code: string; label: string; debit?: string; credit?: string; dx?: number };
export type FixDept = { code: string; name: string; divers: FixRow[]; aankoop: FixRow[]; diversTotal?: [string, string] | null; aankoopTotal?: [string, string] | null };
export type FixAggregate = { divers: FixRow[]; aankoop: FixRow[]; diversTotal: [string, string] | null; aankoopTotal: [string, string] | null };
export type FixDoc = {
  number?: string; printedNumber?: string; journalNumber?: string; date?: string; journalDate?: string; period?: string; firstPagePeriod?: string;
  employerLine?: string; firstPageVats?: string[]; directDebit?: boolean; firstPageTitle?: string;
  departments?: FixDept[]; aggregate?: Partial<FixAggregate> | null;
  /** The Aankoopdagboek repeats its own Debet/Credit header (default: only the Divers dagboek has one). */
  aankoopHeader?: boolean;
  /** Each department's Aankoopdagboek starts on a new page with the page header repeated. */
  splitPages?: boolean;
  sequences?: boolean; skipSequence?: boolean; extraDiversLine?: string; journalPageAfterAggregate?: boolean; omitFirstPage?: boolean; thousands?: "." | " ";
  /** Column headings on the title's baseline (as measured, default) or on a line of their own; shifted sideways; an extra item next to the title. */
  headings?: "same-row" | "own-line"; headingsDx?: number; titleExtra?: string;
  /** Account and description as two text items instead of one. */
  splitRowItems?: boolean;
  /** Page 1: label text and position of the VAT numbers, a number in VAT form without a label. */
  vatLabel?: string; vatLabelAbove?: boolean; unlabelledVat?: string;
  /** Page 1 header: the whole block shifted, the values further below the labels, the number outside its column, a second row of values. */
  headerDx?: number; headerValuesDy?: number; printedNumberDx?: number; secondTriplet?: boolean;
};

export const DEPARTMENTS: FixDept[] = [
  { code: "001", name: "Arbeiders",
    divers: [{ code: "620030", label: "Bezoldigingen arbeiders", debit: "5.000,00" }, { code: "621200", label: "Werkgeversbijdragen RSZ", debit: "1.500,00" }, { code: "623030", label: "Werkkledij", debit: "100,00" },
      { code: "453000", label: "Bedrijfsvoorheffing", credit: "900,00" }, { code: "454000", label: "RSZ", credit: "2.150,00" }, { code: "455000", label: "Nettolonen", credit: "3.550,00" }],
    aankoop: [{ code: "454000", label: "RSZ werknemersbijdragen", debit: "650,00" }, { code: "454000", label: "RSZ werkgeversbijdragen", debit: "1.440,00" }, { code: "454000", label: "Fonds voor bestaanszekerheid", debit: "60,00" },
      { code: "453000", label: "Bedrijfsvoorheffing", debit: "900,00" }, { code: "613500", label: "Beheerskost", debit: "90,00" }, { code: "411000", label: "Btw 21%", debit: "18,90" }, { code: "440000", label: "Leveranciers", credit: "3.158,90" }] },
  { code: "002", name: "Bedienden",
    divers: [{ code: "620020", label: "Bezoldigingen bedienden", debit: "3.000,00" }, { code: "621200", label: "Werkgeversbijdragen RSZ", debit: "800,00" },
      { code: "453000", label: "Bedrijfsvoorheffing", credit: "600,00" }, { code: "454000", label: "RSZ", credit: "1.190,00" }, { code: "455000", label: "Nettolonen", credit: "2.010,00" }],
    aankoop: [{ code: "454000", label: "RSZ werknemersbijdragen", debit: "390,00" }, { code: "454000", label: "RSZ werkgeversbijdragen", debit: "800,00" },
      { code: "453000", label: "Bedrijfsvoorheffing", debit: "600,00" }, { code: "613500", label: "Beheerskost", debit: "40,00" }, { code: "411000", label: "Btw 21%", debit: "8,40" }, { code: "440000", label: "Leveranciers", credit: "1.838,40" }] },
  { code: "003", name: "Bestuurder",
    divers: [{ code: "618000", label: "Bezoldiging bestuurder", debit: "2.000,00" }, { code: "453000", label: "Bedrijfsvoorheffing", credit: "700,00" }, { code: "455000", label: "Nettolonen", credit: "1.300,00" }],
    aankoop: [{ code: "453000", label: "Bedrijfsvoorheffing", debit: "700,00" }, { code: "613500", label: "Beheerskost", debit: "20,00" }, { code: "411000", label: "Btw 21%", debit: "4,20" }, { code: "440000", label: "Leveranciers", credit: "724,20" }] },
];
/** Full number as in the Peppol document and on the journal pages: the year of the invoice date and a six-digit serial. Page 1 prints only the serial. */
export const INVOICE = { number: "2031005147", printed: "005147", date: "2031-04-05", net: 5690, vat: 31.5, total: 5721.5, period: "2031-03" };

const fmt = (cents: number, sep = ".") => { const s = String(Math.abs(cents)).padStart(3, "0"); return `${s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, sep)},${s.slice(-2)}`; };
const cents = (s: string | undefined) => (s ? amountCents(s) ?? 0 : 0);
const totalOf = (rows: FixRow[]): [string, string] => [fmt(rows.reduce((n, r) => n + cents(r.debit), 0)), fmt(rows.reduce((n, r) => n + cents(r.credit), 0))];
/** The "Totaal (niet boeken)" page that belongs to these departments: every line added up per code and description. */
export function aggregateOf(departments: FixDept[]): FixAggregate {
  const add = (section: "divers" | "aankoop") => {
    const out: { code: string; label: string; d: number; c: number }[] = [];
    for (const r of departments.flatMap((d) => d[section])) {
      const hit = out.find((o) => o.code === r.code && o.label === r.label) ?? (out.push({ code: r.code, label: r.label, d: 0, c: 0 }), out[out.length - 1]!);
      hit.d += cents(r.debit); hit.c += cents(r.credit);
    }
    return out.map((o): FixRow => ({ code: o.code, label: o.label, ...(o.d ? { debit: fmt(o.d) } : {}), ...(o.c ? { credit: fmt(o.c) } : {}) }));
  };
  const divers = add("divers"), aankoop = add("aankoop");
  return { divers, aankoop, diversTotal: totalOf(divers), aankoopTotal: totalOf(aankoop) };
}

/**
 * Geometry as measured on the real layout (positions only; every value here is invented): the title of
 * a journal at x56 with "Debet" (x401) and "Credit" (x497) as separate items on the same baseline, the
 * amounts right-aligned on 428.5 and 526, account and description as one item at x66. Page 1: the
 * labels at x337 / x401 / x479 on one row with the values 14 points below at x341 / x395 / x480.
 */
const DEBIT_R = 428.5, CREDIT_R = 526, DEBIT_HEAD = 401, CREDIT_HEAD = 497, TITLE_X = 56, ROW_X = 66, SIZE = 8;
/** Draws the supplier's PDF for real, so the tests go through the real text extraction with positions and widths. */
export async function invoicePdf(o: FixDoc = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font: PDFFont = await doc.embedFont(StandardFonts.Helvetica);
  const sep = o.thousands ?? ".";
  const number = o.number ?? INVOICE.number, dateText = o.date ?? "05/04/2031", periodText = o.period ?? "maart 2031";
  let page = undefined as unknown as PDFPage; let y = 800; let journalPage = 0;
  const t = (s: string, x: number) => page.drawText(s, { x, y, size: SIZE, font });
  const right = (s: string, edge: number) => page.drawText(s, { x: edge - font.widthOfTextAtSize(s, SIZE), y, size: SIZE, font });
  const nl = (n = 12) => { y -= n; };
  const money = (s: string) => (sep === "." ? s : s.replace(/\./g, sep));
  const row = (r: FixRow) => {
    if (o.splitRowItems) { t(r.code, ROW_X); t(r.label, ROW_X + 60); } else t(`${r.code} ${r.label}`, ROW_X);
    if (r.debit) right(money(r.debit), DEBIT_R + (r.dx ?? 0)); if (r.credit) right(money(r.credit), CREDIT_R + (r.dx ?? 0)); nl();
  };
  const total = (label: string, v: [string, string]) => { t(label, ROW_X); right(money(v[0]), DEBIT_R); right(money(v[1]), CREDIT_R); nl(); };
  const heads = () => { t("Debet", DEBIT_HEAD + (o.headingsDx ?? 0)); t("Credit", CREDIT_HEAD + (o.headingsDx ?? 0)); };
  /** The title of a journal; the column headings on the same baseline, or (older assumption) on a line of their own. */
  const title = (name: string, withHeads: boolean) => {
    t(name, TITLE_X);
    if (withHeads && o.headings !== "own-line") { heads(); if (o.titleExtra) t(o.titleExtra, 300); }
    nl();
    if (withHeads && o.headings === "own-line") { t("Rekening", ROW_X); t("Omschrijving", ROW_X + 60); heads(); nl(); }
  };

  if (!o.omitFirstPage) {
    page = doc.addPage([595, 842]);
    t(o.firstPageTitle ?? "FACTUUR", 30); nl(20);
    t("Fictief Loonkantoor VZW", 30); t(EMPLOYER_NAME, 330); nl();
    t("Voorbeeldstraat 1, 9999 Nergenshuizen", 30); t("Verzonnenlaan 2, 9998 Elders", 330); nl();
    const vats = o.firstPageVats ?? ["(BE)-0413.278.990", "(BE)-0123.456.749"];
    if (o.vatLabelAbove) { vats.forEach((_v, i) => t("BTW-nummer", i === 0 ? 30 : 330 + (i - 1) * 110)); nl(11); vats.forEach((v, i) => t(v, i === 0 ? 30 : 330 + (i - 1) * 110)); }
    else vats.forEach((v, i) => { const x = i === 0 ? 30 : 330 + (i - 1) * 110; if (i === 0) { t(o.vatLabel ?? "BTW", x); t(v, x + 24); } else t(`${o.vatLabel ?? "BTW"}: ${v}`, x); });
    if (o.unlabelledVat) { nl(); t(o.unlabelledVat, 30); }
    nl(30);
    // The header row shares its baselines with the recognition block on the left and a string far right.
    const dx = o.headerDx ?? 0;
    t("Erkend sociaal secretariaat nr. 000", 30); t("NUMMER", 337 + dx); t("DATUM", 401 + dx); t("LOONPERIODE", 479 + dx); t("1/6", 565); nl(7);
    t("Lid van een verzonnen federatie", 30); nl((o.headerValuesDy ?? 14) - 7);
    t("Tel. 000 00 00 00", 30); t(o.printedNumber ?? INVOICE.printed, 341 + dx + (o.printedNumberDx ?? 0)); t(dateText, 395 + dx); t(o.firstPagePeriod ?? periodText, 480 + dx); t("EUR", 565);
    if (o.secondTriplet) { nl(5); t("000001", 341 + dx); t("01/01/2030", 395 + dx); t("januari 2030", 480 + dx); nl(-5); }
    nl(28 - (o.headerValuesDy ?? 14));
    // The dossier row: a number, a date and a month in the same columns, but it is not invoice data.
    t("Dossier", 30); t("123456", 341 + dx); t("01/01/2030", 395 + dx); t("januari 2030", 480 + dx); nl(30);
    t("Omschrijving", 30); right("Bedrag", CREDIT_R); nl();
    for (const [label, amount] of [["Sociale bijdragen", "3.340,00"], ["Bedrijfsvoorheffing", "2.200,00"], ["Beheerskost", "150,00"], ["Btw 21%", "31,50"], ["Te betalen", "5.721,50"]] as const) { t(label, 30); right(amount, CREDIT_R); nl(); }
    nl(20); if (o.directDebit) { t("GEDOMICILIEERD", 30); nl(); }
    // Page 2: general terms. The word "creditnota" here is ordinary small print, not a correction.
    page = doc.addPage([595, 842]); y = 800;
    t("Algemene voorwaarden", 30); nl(20);
    for (const line of ["1. Facturen zijn betaalbaar op de vervaldag.", "2. Een eventuele creditnota wordt afzonderlijk bezorgd.", "3. Klachten binnen de acht dagen."]) { t(line, 30); nl(); }
  }

  const journalHead = (deptLine: string) => {
    page = doc.addPage([595, 842]); y = 800; journalPage++;
    t("Journaalposten", 250); nl(18);
    t(o.employerLine ?? `Werkgever: 123456 ${EMPLOYER_NAME}`, TITLE_X); nl();
    t(`Betreft factuurnummer: ${o.journalNumber ?? number} van ${o.journalDate ?? dateText}`, TITLE_X); t(`Periode: ${periodText}`, 380); nl();
    t(`Afdeling: ${deptLine}`, TITLE_X); nl(18);
    const save = y; y = 30;
    t("Fictief Loonkantoor VZW - Voorbeeldstraat 1 - 9999 Nergenshuizen", 30);
    if (o.sequences !== false) t(`-${String(journalPage + (o.skipSequence && journalPage > 1 ? 1 : 0)).padStart(4, "0")}-`, 285);
    y = save;
  };
  const sections = (name: string, divers: FixRow[], aankoop: FixRow[], dTotal: [string, string] | null, aTotal: [string, string] | null, first: boolean) => {
    journalHead(name);
    title("Divers dagboek", true);
    divers.forEach(row);
    if (first && o.extraDiversLine) { t(o.extraDiversLine, ROW_X); nl(); }
    if (dTotal) total("Totaal", dTotal);
    nl(10);
    if (!aankoop.length && !aTotal) return;
    if (o.splitPages) journalHead(name);
    title("Aankoopdagboek", !!(o.aankoopHeader || o.splitPages));
    aankoop.forEach(row);
    if (aTotal) total("Totaal", aTotal);
    nl(6); total("Algemeen Totaal", [fmt(cents(dTotal?.[0]) + cents(aTotal?.[0])), fmt(cents(dTotal?.[1]) + cents(aTotal?.[1]))]);
  };
  const departments = o.departments ?? DEPARTMENTS;
  departments.forEach((d, i) => sections(`${d.code} ${d.name}`, d.divers, d.aankoop, d.diversTotal === undefined ? totalOf(d.divers) : d.diversTotal, d.aankoopTotal === undefined ? totalOf(d.aankoop) : d.aankoopTotal, i === 0));
  if (o.aggregate !== null) {
    const a = { ...aggregateOf(departments), ...o.aggregate };
    sections("Totaal (niet boeken)", a.divers, a.aankoop, a.diversTotal, a.aankoopTotal, false);
  }
  if (o.journalPageAfterAggregate) { const d = departments[0]!; sections(`009 Extra`, d.divers, d.aankoop, totalOf(d.divers), totalOf(d.aankoop), false); }
  return doc.save();
}

const b64 = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
export type FixUbl = {
  root?: "Invoice" | "CreditNote"; typeCode?: string; currency?: string; number?: string; date?: string; supplierVat?: string; customerVat?: string; customerName?: string; supplierCountry?: string;
  /** `name` defaults to "Lijn n"; `extra` is raw XML inside the line (an allowance or charge on the line). */
  lines?: FixUblLine[]; subtotals?: { taxable: string; tax: string; percent: string; category?: string }[];
  excl?: string; tax?: string; incl?: string; payable?: string; attachments?: Uint8Array[]; paymentMeans?: string;
  /** Raw extra AdditionalDocumentReference blocks (another file type, a link to a file elsewhere). */
  extraReferences?: string;
  /** Sum of the lines as stated (default: excl.), raw XML inside LegalMonetaryTotal (allowance, charge, prepaid, rounding) and raw XML on the document (an allowance or charge). */
  lineExtension?: string; moneyExtra?: string; documentExtra?: string;
};
export type FixUblLine = { net: string; percent: string; name?: string; category?: string; extra?: string };
/** The same fictional invoice with social security split over three lines (employee, employer, sector fund) next to one withholding-tax line and the fee. */
export const DETAILED_LINES: FixUblLine[] = [
  { net: "1040.00", percent: "0", name: "RSZ werknemersbijdragen", category: "E" }, { net: "2240.00", percent: "0", name: "RSZ werkgeversbijdragen", category: "E" },
  { net: "60.00", percent: "0", name: "Fonds voor bestaanszekerheid", category: "E" }, { net: "2200.00", percent: "0", name: "Bedrijfsvoorheffing", category: "E" },
  { net: "150.00", percent: "21", name: "Beheerskost", category: "S" },
];
export function ublXml(o: FixUbl = {}): string {
  const cur = o.currency ?? "EUR", root = o.root ?? "Invoice";
  const lines = o.lines ?? [{ net: "3340.00", percent: "0" }, { net: "2200.00", percent: "0" }, { net: "150.00", percent: "21" }];
  const subs = o.subtotals ?? [{ taxable: "5540.00", tax: "0.00", percent: "0", category: "E" }, { taxable: "150.00", tax: "31.50", percent: "21", category: "S" }];
  const party = (vat: string, country: string, name: string) => `<cac:Party><cac:PostalAddress><cac:Country><cbc:IdentificationCode>${country}</cbc:IdentificationCode></cac:Country></cac:PostalAddress><cac:PartyTaxScheme><cbc:CompanyID>${vat}</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>${name}</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party>`;
  return `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2" xmlns:cac="urn:cac" xmlns:cbc="urn:cbc">
<cbc:CustomizationID>urn:fictief</cbc:CustomizationID><cbc:ID>${o.number ?? INVOICE.number}</cbc:ID><cbc:IssueDate>${o.date ?? INVOICE.date}</cbc:IssueDate>
<cbc:InvoiceTypeCode>${o.typeCode ?? "380"}</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>${cur}</cbc:DocumentCurrencyCode>
${(o.attachments ?? []).map((a, i) => `<cac:AdditionalDocumentReference><cbc:ID>bijlage-${i}</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="factuur-${i}.pdf">${b64(a)}</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>`).join("")}${o.extraReferences ?? ""}
<cac:AccountingSupplierParty>${party(o.supplierVat ?? SUPPLIER_VAT, o.supplierCountry ?? "BE", "Fictief Loonkantoor VZW")}</cac:AccountingSupplierParty>
<cac:AccountingCustomerParty>${party(o.customerVat ?? EMPLOYER_VAT, "BE", o.customerName ?? EMPLOYER_NAME)}</cac:AccountingCustomerParty>
<cac:PaymentMeans><cbc:PaymentMeansCode>${o.paymentMeans ?? "30"}</cbc:PaymentMeansCode></cac:PaymentMeans>
${o.documentExtra ?? ""}<cac:TaxTotal><cbc:TaxAmount currencyID="${cur}">${o.tax ?? "31.50"}</cbc:TaxAmount>${subs.map((s) => `<cac:TaxSubtotal><cbc:TaxableAmount currencyID="${cur}">${s.taxable}</cbc:TaxableAmount><cbc:TaxAmount currencyID="${cur}">${s.tax}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>${s.category ?? "S"}</cbc:ID><cbc:Percent>${s.percent}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`).join("")}</cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="${cur}">${o.lineExtension ?? o.excl ?? "5690.00"}</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="${cur}">${o.excl ?? "5690.00"}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="${cur}">${o.incl ?? "5721.50"}</cbc:TaxInclusiveAmount>${o.moneyExtra ?? ""}<cbc:PayableAmount currencyID="${cur}">${o.payable ?? o.incl ?? "5721.50"}</cbc:PayableAmount></cac:LegalMonetaryTotal>
${lines.map((l, i) => `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="${cur}">${l.net}</cbc:LineExtensionAmount>${l.extra ?? ""}<cac:Item><cbc:Name>${l.name ?? `Lijn ${i + 1}`}</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>${l.category ?? "S"}</cbc:ID><cbc:Percent>${l.percent}</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="${cur}">${l.net}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`).join("")}
</${root}>`;
}

/** The fictional company's chart, named like the proposal expects: the supplier control account is 440110 (there is no 440000), and its own 621200 is something else than the payroll office's 621200. */
export const CHART: ChartAccount[] = [
  ["411000", "Terug te vorderen btw"], ["440110", "Leveranciers"], ["453110", "Ingehouden bedrijfsvoorheffing"], ["454000", "Rijksdienst voor sociale zekerheid"],
  ["455000", "Te betalen nettolonen"], ["613310", "Sociaal secretariaat"], ["618001", "Bezoldiging bestuurder"], ["620200", "Bezoldigingen bedienden"],
  ["620300", "Bezoldigingen arbeiders"], ["621200", "Aanvullende sociale bijdragen"], ["621210", "Werkgeversbijdragen sociale zekerheid"], ["621310", "Andere werkgeversbijdragen"],
  ["623030", "Werkkledij"], ["610000", "Huur"], ["550200", "Zichtrekening"], ["700000", "Omzet"],
].map(([number = "", name = ""]) => ({ number, name, active: true }));
const nameOf = (n: string) => CHART.find((a) => a.number === n)?.name ?? "";
const m = (code: string, label: string, role: MappingRow["role"], account: string): MappingRow => ({ code, label, role, account, accountName: nameOf(account) });
/** Payroll-office line (code + description) on the left, this company's account on the right; the two number ranges are not the same thing. */
export const MAPPING: MappingRow[] = [
  m("620030", "Bezoldigingen arbeiders", "kost", "620300"), m("621200", "Werkgeversbijdragen RSZ", "kost", "621210"), m("623030", "Werkkledij", "kost", "623030"),
  m("453000", "Bedrijfsvoorheffing", "bv", "453110"), m("454000", "RSZ", "rsz", "454000"), m("455000", "Nettolonen", "netto", "455000"),
  m("454000", "RSZ werknemersbijdragen", "rsz", "454000"), m("454000", "RSZ werkgeversbijdragen", "rsz", "454000"), m("454000", "Fonds voor bestaanszekerheid", "rsz", "454000"),
  m("613500", "Beheerskost", "beheerskost", "613310"), m("411000", "Btw 21%", "btw", "411000"), m("440000", "Leveranciers", "leverancier", "440110"),
  m("620020", "Bezoldigingen bedienden", "kost", "620200"), m("618000", "Bezoldiging bestuurder", "kost", "618001"),
];
export const MAPPING_INPUT = MAPPING.map(({ code, label, role, account }) => ({ code, label, role, account }));
