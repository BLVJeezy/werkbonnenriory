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
const VAT_IN_TEXT = /\bBE[ -]?[01]\d{3}[ .]?\d{3}[ .]?\d{3}\b/gi;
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
export function printedNumberMatches(printed: string | null, full: string | null): "exact" | "alias" | null {
  const p = normalizeInvoiceNumber(printed), f = normalizeInvoiceNumber(full);
  if (!p || !f) return null;
  if (p === f) return "exact";
  return /^\d+$/.test(p) && p.replace(/^0+/, "") !== "" && p.replace(/^0+/, "") === shortInvoiceNumber(f) ? "alias" : null;
}

type Line = { y: number; items: Required<AnnexItem>[]; text: string };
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

const LABELS: { key: "printedNumber" | "invoiceDate" | "period"; re: RegExp }[] = [
  { key: "printedNumber", re: /^(factuur)?(nummer|nr\.?)$/i }, { key: "invoiceDate", re: /^(factuur)?datum$/i }, { key: "period", re: /^(loon)?periode$/i },
];
/** Page 1: number, date and pay period stand as labels side by side with their values in the same columns on the next line. */
function readInvoicePage(lines: Line[], issue: (code: string, detail?: string) => void): InvoicePage {
  const out: InvoicePage = { vats: [], printedNumber: null, invoiceDate: null, period: null, directDebit: false };
  const vats = new Set<string>();
  lines.forEach((line, index) => {
    for (const m of line.text.match(VAT_IN_TEXT) ?? []) { const v = normalizeVat(m); if (v) vats.add(v); }
    if (/\bgedomicilieerd\b/i.test(line.text)) out.directDebit = true;
    if (CORRECTION.test(line.text)) issue("correction", line.text.slice(0, 60));
    const labels = line.items.map((item) => ({ item, key: LABELS.find((l) => l.re.test(item.str.replace(/:$/, "")))?.key })).filter((l) => l.key);
    if (labels.length < 2) return;
    const values = lines[index + 1];
    if (!values || line.y - values.y > 40) { issue("header_unreadable", "kolommen"); return; }
    const starts = line.items.map((i) => i.x);
    for (const { item, key } of labels) {
      const next = starts.filter((x) => x > item.x).sort((a, b) => a - b)[0] ?? Infinity;
      const text = values.items.filter((v) => v.x >= item.x - 15 && v.x < next - 15).map((v) => v.str).join(" ").trim();
      const value = key === "printedNumber" ? (/^[\w./-]{1,40}$/.test(text) ? text : null) : key === "invoiceDate" ? dateOf(text) : periodOf(text);
      if (!key) continue;
      if (!value) issue("header_unreadable", key);
      else if (out[key] && out[key] !== value) issue("header_ambiguous", key);
      else out[key] = value;
    }
  });
  out.vats = [...vats].sort();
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
    let cols: { boundary: number; debitX: number } | null = null;
    const bands = { debit: { left: [] as number[], right: [] as number[] }, credit: { left: [] as number[], right: [] as number[] } };
    let ownColumns = false, sequence: number | null = null, sawEmployer = false, sawSubject = false;
    const sideOf = (a: Required<AnnexItem>): "debit" | "credit" | null => {
      if (!cols || a.x < cols.debitX - 90) return null;
      if (a.x < cols.boundary && a.x + a.w > cols.boundary) return null; // straddles both columns
      return a.x + a.w / 2 < cols.boundary ? "debit" : "credit";
    };
    /** In a section without its own column header the amounts must sit in the same band as the amounts read under the header on this page. */
    const aligned = (a: Required<AnnexItem>, side: "debit" | "credit") => ownColumns || bands[side].right.some((edge) => Math.abs(edge - (a.x + a.w)) <= 2) || bands[side].left.some((edge) => Math.abs(edge - a.x) <= 2);
    const remember = (a: Required<AnnexItem>, side: "debit" | "credit") => { if (ownColumns) { bands[side].right.push(a.x + a.w); bands[side].left.push(a.x); } };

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
      if (/^(divers dagboek|aankoopdagboek)$/.test(lower)) {
        const next: AnnexSection = lower.startsWith("divers") ? "divers" : "aankoop";
        if (!dept) { issue("section_without_department", pageNo, next); section = null; continue; }
        if (state.get(`${dept.code}:${next}`) === "closed") { issue("section_repeated", pageNo, next); section = null; continue; }
        if (next === "aankoop" && state.get(`${dept.code}:divers`) !== "closed") issue("section_order", pageNo);
        state.set(`${dept.code}:${next}`, "open"); section = next; ownColumns = false; continue;
      }
      const dx = line.items.find((i) => i.str.toLowerCase() === "debet"), cx = line.items.find((i) => i.str.toLowerCase() === "credit");
      if (dx && cx) {
        if (cx.x <= dx.x + dx.w) { issue("columns_unreadable", pageNo); cols = null; continue; }
        cols = { boundary: (dx.x + dx.w + cx.x) / 2, debitX: dx.x }; if (section) ownColumns = true; continue;
      }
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
          seen.add(s); remember(a, s); if (s === "debit") t.debitCents = c; else t.creditCents = c;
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
