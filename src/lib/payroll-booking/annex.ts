/**
 * Reads the payroll office's original PDF as it is embedded in the Peppol document: page 1 is the
 * invoice, then general terms, then one "Journaalposten" page per department with a Divers dagboek
 * and an Aankoopdagboek, and a last page "Afdeling: Totaal (niet boeken)" that is only compared.
 * Nothing is guessed: a line that does not fit, an amount that is not clearly in one column, a
 * negative amount or a correction becomes an issue, and a document with issues is never booked.
 * The layout facts are listed in docs/payroll-invoice-booking.md; no real document was read.
 */
export type AnnexItem = { str: string; x: number; y: number; w?: number };
export type AnnexPage = { items: AnnexItem[] };
export type AnnexSection = "divers" | "aankoop";
export type AnnexRow = { section: AnnexSection; department: string; departmentName: string; code: string; label: string; debitCents: number; creditCents: number; page: number };
export type AnnexTotal = { debitCents: number; creditCents: number };
export type AnnexIssue = { code: string; page?: number; detail?: string };
export type InvoicePage = { vats: string[]; printedNumber: string | null; invoiceDate: string | null; period: string | null; directDebit: boolean };
export type ParsedAnnex = {
  pageCount: number; invoicePage: InvoicePage | null;
  /** 1-based numbers of the "Journaalposten" pages, and the short "-000N-" sequence printed on each (null when absent). */
  journalPages: number[]; pageSequences: (number | null)[];
  /** Header of the journal pages; each must be identical on every journal page. */
  employerLine: string | null; invoiceNumber: string | null; invoiceDate: string | null; period: string | null;
  departments: { code: string; name: string }[];
  rows: AnnexRow[]; sectionTotals: (AnnexTotal & { department: string; section: AnnexSection })[];
  /** The "Totaal (niet boeken)" page: never booked, only compared with the departments. */
  aggregate: { page: number; rows: AnnexRow[]; totals: Partial<Record<AnnexSection, AnnexTotal>> } | null;
  issues: AnnexIssue[];
};
export const AGGREGATE = "totaal";

/** BE0123456789 from any common spelling; null when it is not a Belgian enterprise number. */
export function normalizeVat(value: string | null | undefined): string | null {
  const s = (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const digits = s.startsWith("BE") ? s.slice(2) : s;
  return /^[01]\d{9}$/.test(digits) ? `BE${digits}` : null;
}
/**
 * Page 1 prints the enterprise numbers as "(BE)-0123.456.789" (also "BE 0123.456.789") next to or
 * right below an explicit VAT label. Only such a labelled number counts; the country code is
 * required. A number in that form without a label is never used, and makes the page doubtful
 * unless it repeats a labelled one.
 */
const VAT_VALUE = String.raw`(?:\(BE\)|BE)[\s.-]{0,3}[01]\d{3}[ .]?\d{3}[ .]?\d{3}`;
const VAT_LABEL = String.raw`(?:btw|b\.t\.w\.?|tva|vat|ondernemingsnummer|ondernemingsnr\.?)(?:[-\s]?(?:nummer|nr\.?|n°|id))?`;
const LABELLED_VAT = new RegExp(String.raw`(?<![a-z0-9])${VAT_LABEL}\s?[:.]?\s?(${VAT_VALUE})(?!\d)`, "gi");
const VAT_LABEL_ONLY = new RegExp(String.raw`^${VAT_LABEL}\s?[:.]?$`, "i");
const VAT_VALUE_ONLY = new RegExp(`^${VAT_VALUE}$`, "i");
const ANY_VAT = new RegExp(String.raw`(?<![a-z0-9])${VAT_VALUE}(?!\d)`, "gi");
const CORRECTION = /correctie|regularisatie|rechtzetting|herberekening|creditnota|tegenboeking/i;
const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];

/** "03/2031", "2031-03" or "maart 2031" → "2031-03". Anything else is not a period. */
export function periodOf(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ");
  let m = /^(\d{2})[/.-](\d{4})$/.exec(t);
  if (m) return Number(m[1]) >= 1 && Number(m[1]) <= 12 ? `${m[2]}-${m[1]}` : null;
  m = /^(\d{4})-(\d{2})$/.exec(t);
  if (m) return Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[1]}-${m[2]}` : null;
  m = /^([a-z]+) (\d{4})$/.exec(t);
  if (m) { const i = MONTHS.indexOf(m[1] ?? ""); return i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, "0")}` : null; }
  return null;
}
const dateOf = (text: string) => { const m = /^(\d{2})[/.-](\d{2})[/.-](\d{4})$/.exec(text.trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

/**
 * "1.234,56" → 123456. Thousands as dots or (non-breaking) spaces, exactly two decimals, a minus
 * before or after. Integer cents only. Anything else (also "1234.56") is not an amount.
 */
export function amountCents(text: string): number | null {
  const t = text.trim();
  const m = /^(-?)(\d{1,3}(?:[.\u00a0\u202f ]\d{3})+|\d+),(\d{2})(-?)$/.exec(t);
  if (!m || (m[1] && m[4])) return null;
  const cents = Number((m[2] ?? "").replace(/\D/g, "")) * 100 + Number(m[3]);
  return Number.isSafeInteger(cents) ? (m[1] || m[4] ? -cents : cents) : null;
}

/** Compared exactly after removing spaces and case: the full number on the journal pages against the Peppol document. */
export const normalizeInvoiceNumber = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/\s+/g, "");
/**
 * The only accepted short form of an invoice number: its last group of digits without leading
 * zeros ("2031/000042" → "42"). Used solely for the number printed on page 1, and only when the
 * journal pages carry the full number. No substring or prefix ever matches.
 */
export function shortInvoiceNumber(full: string): string | null {
  const groups = normalizeInvoiceNumber(full).match(/\d+/g);
  const last = groups?.[groups.length - 1]?.replace(/^0+/, "");
  return last ? last : null;
}
/**
 * How the number printed on page 1 relates to the full number of the Peppol document.
 * - "exact": the same after removing spaces and case.
 * - "year_serial": the full number is ten digits, the four-digit year of the invoice date followed
 *   by a six-digit serial ("2031005147"), and page 1 prints exactly those six digits, zero-padded
 *   ("005147"). Reversible: year of the invoice date + printed number gives the full number back.
 *   Not "5147", not another year, not a longer or shorter number.
 * - "alias": for a number with separators only, its last group of digits without leading zeros.
 * The caller accepts a short form only when the journal pages carry the full number.
 */
export function printedNumberMatches(printed: string | null, full: string | null, invoiceDate?: string | null): "exact" | "year_serial" | "alias" | null {
  const p = normalizeInvoiceNumber(printed), f = normalizeInvoiceNumber(full);
  if (!p || !f) return null;
  if (p === f) return "exact";
  if (/^\d{10}$/.test(f)) return /^\d{6}$/.test(p) && f.slice(4) === p && /^\d{4}-\d{2}-\d{2}$/.test(invoiceDate ?? "") && f.slice(0, 4) === (invoiceDate ?? "").slice(0, 4) ? "year_serial" : null;
  return /^\d+$/.test(p) && p.replace(/^0+/, "") !== "" && p.replace(/^0+/, "") === shortInvoiceNumber(f) ? "alias" : null;
}

type Line = { y: number; items: Item[]; text: string };
function linesOf(page: AnnexPage): Line[] {
  const items = page.items.filter((i) => i.str.trim() !== "").map((i) => ({ str: i.str.trim(), x: i.x, y: i.y, w: i.w ?? 0 }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const item of items) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= 2.5) last.items.push(item); else lines.push({ y: item.y, items: [item], text: "" });
  }
  for (const line of lines) { line.items.sort((a, b) => a.x - b.x); line.text = line.items.map((i) => i.str).join(" ").replace(/\s+/g, " ").trim(); }
  return lines;
}

type Item = Required<AnnexItem>;
const LABELS: { key: "printedNumber" | "invoiceDate" | "period"; re: RegExp }[] = [
  { key: "printedNumber", re: /^(factuur)?(nummer|nr\.?)$/i }, { key: "invoiceDate", re: /^(factuur)?datum$/i }, { key: "period", re: /^(loon)?periode$/i },
];
/** A value starts within this distance (points) left or right of the start of its label. */
const HEADER_WINDOW = 12;
/** The values stand one baseline below the labels: between these distances (points). A row further down (the dossier row) is not invoice data. */
const HEADER_BAND = { min: 8, max: 21 };
/**
 * Page 1. The labels number / date / pay period stand on one row, each exactly once, in that order;
 * other text of the page (logo block on the left, strings far right) may share that row. The values
 * are the single row in a narrow band below the labels where each of the three label columns holds
 * exactly one item that reads as a number, a date and a period. Text outside the three column
 * windows and rows that do not form such a triplet are skipped; two triplets are refused.
 */
function readInvoicePage(lines: Line[], issue: (code: string, detail?: string) => void): InvoicePage {
  const out: InvoicePage = { vats: [], printedNumber: null, invoiceDate: null, period: null, directDebit: false };
  const labelled = new Set<string>(), seen = new Set<string>();
  let headerRows = 0;
  const valueOf = (key: "printedNumber" | "invoiceDate" | "period", item: Item, row: Line): string | null => {
    if (key === "printedNumber") return /^[A-Z0-9][A-Z0-9./-]{0,39}$/i.test(item.str) && /\d/.test(item.str) ? item.str : null;
    if (key === "invoiceDate") return dateOf(item.str);
    const next = row.items[row.items.indexOf(item) + 1];
    return periodOf(item.str) ?? (next && next.x - (item.x + item.w) <= 6 ? periodOf(`${item.str} ${next.str}`) : null);
  };
  lines.forEach((line, index) => {
    for (const m of line.text.matchAll(LABELLED_VAT)) { const v = normalizeVat(m[1]); if (v) labelled.add(v); }
    for (const item of line.items) {
      if (!VAT_VALUE_ONLY.test(item.str)) continue;
      // A label right above the number, in the same column, that does not already have its own number next to it.
      const above = lines.slice(0, index).some((l) => l.y - line.y > 0 && l.y - line.y <= 16 && l.items.some((i, n) => VAT_LABEL_ONLY.test(i.str) && Math.abs(i.x - item.x) <= HEADER_WINDOW && !VAT_VALUE_ONLY.test(l.items[n + 1]?.str ?? "")));
      const v = normalizeVat(item.str); if (above && v) labelled.add(v);
    }
    for (const m of line.text.match(ANY_VAT) ?? []) { const v = normalizeVat(m); if (v) seen.add(v); }
    if (/\bgedomicilieerd\b/i.test(line.text)) out.directDebit = true;
    if (CORRECTION.test(line.text)) issue("correction", line.text.slice(0, 60));

    const found = LABELS.map((l) => ({ key: l.key, items: line.items.filter((i) => l.re.test(i.str.replace(/:$/, ""))) }));
    if (found.filter((f) => f.items.length).length < 2) return;
    headerRows++;
    const [n, d, p] = found.map((f) => f.items[0]);
    if (found.some((f) => f.items.length !== 1) || !n || !d || !p || !(n.x < d.x && d.x < p.x)) { issue("header_unreadable", "kolommen"); return; }
    const band = lines.filter((v) => line.y - v.y >= HEADER_BAND.min && line.y - v.y <= HEADER_BAND.max);
    const triplets: Record<"printedNumber" | "invoiceDate" | "period", string>[] = [];
    let doubtful = false;
    for (const row of band) {
      const hits = found.map((f) => { const label = f.items[0] as Item; return row.items.filter((i) => Math.abs(i.x - label.x) <= HEADER_WINDOW).map((i) => valueOf(f.key, i, row)).filter((v): v is string => v !== null); });
      if (hits.some((h) => h.length === 0)) continue; // unrelated text on this baseline
      if (hits.some((h) => h.length > 1)) { doubtful = true; continue; }
      triplets.push({ printedNumber: hits[0]?.[0] ?? "", invoiceDate: hits[1]?.[0] ?? "", period: hits[2]?.[0] ?? "" });
    }
    const values = triplets[0];
    if (doubtful || triplets.length > 1) { issue("header_ambiguous", "waarden"); return; }
    if (!values) { issue("header_unreadable", "waarden"); return; }
    for (const key of ["printedNumber", "invoiceDate", "period"] as const) {
      if (out[key] && out[key] !== values[key]) issue("header_ambiguous", key); else out[key] = values[key];
    }
  });
  if (!headerRows) issue("header_unreadable", "labels");
  if ([...seen].some((v) => !labelled.has(v))) issue("vat_unlabelled");
  out.vats = [...labelled].sort();
  return out;
}

export function parseAnnex(pages: AnnexPage[]): ParsedAnnex {
  const out: ParsedAnnex = { pageCount: pages.length, invoicePage: null, journalPages: [], pageSequences: [], employerLine: null, invoiceNumber: null, invoiceDate: null, period: null,
    departments: [], rows: [], sectionTotals: [], aggregate: null, issues: [] };
  const issue = (code: string, page?: number, detail?: string) => out.issues.push({ code, ...(page ? { page } : {}), ...(detail ? { detail } : {}) });
  const header = (key: "employerLine" | "invoiceNumber" | "invoiceDate" | "period", value: string | null, page: number) => {
    if (!value) issue("header_unreadable", page, key);
    else if (out[key] && out[key] !== value) issue("header_ambiguous", page, key);
    else out[key] = value;
  };
  const state = new Map<string, "open" | "closed">();
  let afterAggregate = false;

  pages.forEach((page, index) => {
    const pageNo = index + 1;
    const lines = linesOf(page);
    const isJournal = lines.some((l) => /^journaalposten\b/i.test(l.text));
    if (pageNo === 1) {
      if (isJournal) { issue("first_page_not_invoice", pageNo); } else { out.invoicePage = readInvoicePage(lines, (code, detail) => issue(code, pageNo, detail)); return; }
    }
    if (!isJournal) {
      // General terms and the like carry no booking data, but they may not hide a journal either.
      if (lines.some((l) => /^(divers dagboek|aankoopdagboek)\b/i.test(l.text) || /^afdeling:/i.test(l.text))) issue("journal_outside_journal_page", pageNo);
      return;
    }
    out.journalPages.push(pageNo);
    let dept: { code: string; name: string } | null = null;
    let section: AnnexSection | null = null;
    // Columns of this page: the two headings, and the right edge on which the amounts under each heading are aligned.
    type Col = { x: number; right: number };
    let cols: { debit: Col; credit: Col } | null = null;
    const anchor: { debit: number | null; credit: number | null } = { debit: null, credit: null };
    let ownColumns = false, sequence: number | null = null, sawEmployer = false, sawSubject = false;
    const setColumns = (items: Item[]): boolean => {
      const d = items.filter((i) => /^debet$/i.test(i.str)), c = items.filter((i) => /^credit$/i.test(i.str));
      const dx = d[0], cx = c[0];
      if (d.length !== 1 || c.length !== 1 || !dx || !cx || dx.w <= 0 || cx.w <= 0 || cx.x <= dx.x + dx.w) { issue("columns_unreadable", pageNo); cols = null; anchor.debit = anchor.credit = null; return false; }
      if (cols && (Math.abs(cols.debit.x - dx.x) > 1 || Math.abs(cols.credit.x - cx.x) > 1)) anchor.debit = anchor.credit = null;
      cols = { debit: { x: dx.x, right: dx.x + dx.w }, credit: { x: cx.x, right: cx.x + cx.w } };
      return true;
    };
    /** An amount belongs to a column when it lies under that heading and ends at most 4 points before or 16 points after the end of the heading; under both or neither it is not read. */
    const sideOf = (a: Item): "debit" | "credit" | null => {
      if (!cols || a.w <= 0) return null;
      const right = a.x + a.w;
      const fits = (h: Col) => a.x < h.right && right > h.x && right >= h.right - 4 && right <= h.right + 16;
      const d = fits(cols.debit), c = fits(cols.credit);
      return d === c ? null : d ? "debit" : "credit";
    };
    /**
     * Amounts are right-aligned: every amount of a column on this page ends on the same right edge (2.5 points),
     * totals included. The edge is taken from a section that carries the headings; a section without its own
     * headings (the Aankoopdagboek) can only reuse an edge already read on this page.
     */
    const aligned = (a: Item, side: "debit" | "credit"): boolean => {
      const right = a.x + a.w, known = anchor[side];
      if (known === null) { if (!ownColumns) return false; anchor[side] = right; return true; }
      return Math.abs(known - right) <= 2.5;
    };

    // Columns are checked on the right edge of each amount, so every text item needs its width from the PDF reader.
    if (lines.some((l) => l.items.some((i) => i.w <= 0 && (amountCents(i.str) !== null || /^(debet|credit)$/i.test(i.str))))) issue("width_missing", pageNo);
    for (const line of lines) {
      const text = line.text, lower = text.toLowerCase();
      if (CORRECTION.test(text)) issue("correction", pageNo, text.slice(0, 60));
      // The short "-000N-" page sequence stands in the footer, alone or next to the footer text. It is not a document number.
      const seq = line.items.map((i) => /^-\s?(\d{3,6})\s?-$/.exec(i.str)).find(Boolean);
      if (seq && !/^\d{6}\b/.test(text)) { sequence = Number(seq[1]); continue; }
      if (/^journaalposten\b/.test(lower) || /^pagina \d+( van \d+)?$/.test(lower) || /^algemeen totaal\b/.test(lower)) continue;
      if (/^werkgever:/.test(lower)) { sawEmployer = true; header("employerLine", text.slice(10).replace(/\s+/g, " ").trim() || null, pageNo); continue; }
      if (/betreft factuurnummer:/.test(lower)) {
        sawSubject = true;
        const m = /betreft factuurnummer:\s*(\S+)\s+van\s+(\d{2}[/.-]\d{2}[/.-]\d{4})/i.exec(text);
        header("invoiceNumber", m?.[1] ?? null, pageNo); header("invoiceDate", m?.[2] ? dateOf(m[2]) : null, pageNo);
        const p = /periode:\s*([a-zé]+ \d{4}|\d{2}[/.-]\d{4})/i.exec(text);
        header("period", p?.[1] ? periodOf(p[1]) : null, pageNo);
        continue;
      }
      if (/^afdeling:/.test(lower)) {
        const value = text.slice(9).trim();
        if (dept || section) { issue("department_repeated", pageNo); continue; }
        if (/^totaal \(niet boeken\)$/i.test(value)) {
          // A continuation page repeats this header; a journal repeated for it is caught as a repeated section.
          if (out.aggregate) out.aggregate.page = pageNo; else out.aggregate = { page: pageNo, rows: [], totals: {} };
          dept = { code: AGGREGATE, name: "Totaal (niet boeken)" }; afterAggregate = true; continue;
        }
        const m = /^(\d{1,6})\s+(.+)$/.exec(value);
        if (!m) { issue("department_unreadable", pageNo); continue; }
        dept = { code: m[1] ?? "", name: (m[2] ?? "").trim() };
        if (afterAggregate) issue("page_after_aggregate", pageNo);
        const known = out.departments.find((d) => d.code === dept?.code);
        if (known && known.name !== dept.name) issue("department_ambiguous", pageNo, dept.code);
        if (!known) out.departments.push(dept);
        continue;
      }
      // The section title; "Debet" and "Credit" may stand on the same baseline as separate items, and nothing else may.
      const heads = line.items.filter((i) => /^(debet|credit)$/i.test(i.str)), others = line.items.filter((i) => !/^(debet|credit)$/i.test(i.str));
      const title = others.map((i) => i.str).join(" ").replace(/\s+/g, " ").toLowerCase();
      if (/^(divers dagboek|aankoopdagboek)\b/.test(title)) {
        if (title !== "divers dagboek" && title !== "aankoopdagboek") { issue("section_title_unreadable", pageNo, text.slice(0, 60)); section = null; continue; }
        const next: AnnexSection = title.startsWith("divers") ? "divers" : "aankoop";
        if (!dept) { issue("section_without_department", pageNo, next); section = null; continue; }
        if (state.get(`${dept.code}:${next}`) === "closed") { issue("section_repeated", pageNo, next); section = null; continue; }
        if (next === "aankoop" && state.get(`${dept.code}:divers`) !== "closed") issue("section_order", pageNo);
        state.set(`${dept.code}:${next}`, "open"); section = next; ownColumns = false;
        if (heads.length) {
          const titleEnd = Math.max(...others.map((i) => i.x + i.w)), firstHead = Math.min(...heads.map((i) => i.x));
          if (titleEnd >= firstHead) { issue("columns_unreadable", pageNo); cols = null; anchor.debit = anchor.credit = null; } else ownColumns = setColumns(line.items);
        }
        continue;
      }
      // The headings on a line of their own (optionally with "Rekening" / "Omschrijving").
      if (heads.length && others.every((i) => /^(rekening|omschrijving)$/i.test(i.str))) { const ok = setColumns(line.items); if (section) ownColumns = ok; continue; }
      const amounts = line.items.filter((i) => amountCents(i.str) !== null);
      const firstWord = /^(\d{6})\b\s*(.*)$/.exec(line.items[0]?.str ?? "");
      if (!section || !dept) {
        if (firstWord && amounts.length) issue("row_outside_section", pageNo, firstWord[1]);
        continue; // repeated page header, address and footer text carry no booking data
      }
      const read = (): AnnexTotal | null => {
        const t = { debitCents: 0, creditCents: 0 }; const seen = new Set<string>();
        for (const a of amounts) {
          const s = sideOf(a), c = amountCents(a.str) ?? -1;
          if (!s || c < 0 || seen.has(s) || !aligned(a, s)) return null;
          seen.add(s); if (s === "debit") t.debitCents = c; else t.creditCents = c;
        }
        return amounts.length ? t : null;
      };
      if (/^totaal\b/.test(lower) && line.items.filter((i) => amountCents(i.str) === null).map((i) => i.str).join(" ").toLowerCase() === "totaal") {
        const t = read();
        if (!t) issue("total_unreadable", pageNo, section);
        else if (dept.code === AGGREGATE && out.aggregate) out.aggregate.totals[section] = t;
        else out.sectionTotals.push({ department: dept.code, section, ...t });
        state.set(`${dept.code}:${section}`, "closed"); section = null; continue;
      }
      if (firstWord) {
        const label = [firstWord[2] ?? "", ...line.items.slice(1).filter((i) => amountCents(i.str) === null).map((i) => i.str)].join(" ").replace(/\s+/g, " ").trim();
        const t = amounts.length === 1 ? read() : null;
        if (!t || !label) { issue(amounts.some((a) => (amountCents(a.str) ?? 0) < 0) ? "row_not_positive" : "row_unreadable", pageNo, firstWord[1]); continue; }
        if (t.debitCents + t.creditCents <= 0) { issue("row_not_positive", pageNo, firstWord[1]); continue; }
        const row: AnnexRow = { section, department: dept.code, departmentName: dept.name, code: firstWord[1] ?? "", label, ...t, page: pageNo };
        if (dept.code === AGGREGATE) out.aggregate?.rows.push(row); else out.rows.push(row);
        continue;
      }
      issue("unknown_line", pageNo, text.slice(0, 60));
    }
    if (!sawEmployer || !sawSubject) issue("journal_header_missing", pageNo);
    if (!dept) issue("department_missing", pageNo);
    out.pageSequences.push(sequence);
  });
  for (const [key, value] of state) if (value === "open") issue("section_unclosed", undefined, key);
  return out;
}

/** True when the PDF is recognisably the payroll office's invoice with journal pages. */
export const looksLikeAnnex = (a: ParsedAnnex) => a.invoicePage !== null && a.journalPages.length > 0;
