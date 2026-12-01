/**
 * Reads the accounting annex ("boekhoudbijlage") that the payroll office adds to a payroll invoice,
 * from positioned PDF text. Two independent journals are read: the Divers dagboek (payroll cost per
 * department) and the Aankoopdagboek (the invoice itself). Nothing is guessed: a line that does not
 * fit, a negative amount or a correction is reported as an issue, and an annex with issues can
 * never be booked. Lines marked "Totaal (niet boeken)" are kept apart for cross-checking only.
 *
 * The layout read here is documented in docs/payroll-invoice-booking.md and must be confirmed
 * against a real annex before the feature is switched on.
 */
import { centsOf, linesOf, type PdfPage } from "../payroll/order-list";

export type AnnexSection = "divers" | "aankoop";
export type AnnexRow = { section: AnnexSection; department: string | null; departmentName: string | null; code: string; label: string; debitCents: number; creditCents: number; page: number };
export type AnnexTotal = { debitCents: number; creditCents: number };
export type AnnexIssue = { code: string; page?: number; detail?: string };
export type ParsedAnnex = {
  supplierVat: string | null; employerVat: string | null; documentId: string | null;
  period: string | null; invoiceNumber: string | null; invoiceDate: string | null; directDebit: boolean;
  sections: AnnexSection[]; rows: AnnexRow[];
  departmentTotals: Record<string, AnnexTotal>; grandTotals: Partial<Record<AnnexSection, AnnexTotal>>;
  issues: AnnexIssue[];
};

/** BE0123456789 from any common spelling; null when it is not a Belgian enterprise number. */
export function normalizeVat(value: string | null | undefined): string | null {
  const s = (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const digits = s.startsWith("BE") ? s.slice(2) : s;
  return /^[01]\d{9}$/.test(digits) ? `BE${digits}` : null;
}

const VAT_IN_TEXT = /\b(?:BE\s?)?[01]\d{3}[ .]?\d{3}[ .]?\d{3}\b/i;
const CORRECTION = /correctie|regularisatie|rechtzetting|herberekening|creditnota|tegenboeking/i;
const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];

/** "03/2031", "2031-03" or "maart 2031" → "2031-03". Anything else is not a period. */
export function periodOf(text: string): string | null {
  const t = text.trim().toLowerCase();
  let m = /^(\d{2})[/.-](\d{4})$/.exec(t);
  if (m) return Number(m[1]) >= 1 && Number(m[1]) <= 12 ? `${m[2]}-${m[1]}` : null;
  m = /^(\d{4})-(\d{2})$/.exec(t);
  if (m) return Number(m[2]) >= 1 && Number(m[2]) <= 12 ? `${m[1]}-${m[2]}` : null;
  m = /^([a-z]+)\s+(\d{4})$/.exec(t);
  if (m) { const i = MONTHS.indexOf(m[1] ?? ""); return i >= 0 ? `${m[2]}-${String(i + 1).padStart(2, "0")}` : null; }
  return null;
}
const dateOf = (text: string) => { const m = /^(\d{2})[/.-](\d{2})[/.-](\d{4})$/.exec(text.trim()); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

export function parseAnnex(pages: PdfPage[]): ParsedAnnex {
  const out: ParsedAnnex = { supplierVat: null, employerVat: null, documentId: null, period: null, invoiceNumber: null, invoiceDate: null, directDebit: false,
    sections: [], rows: [], departmentTotals: {}, grandTotals: {}, issues: [] };
  const issue = (code: string, page?: number, detail?: string) => out.issues.push({ code, ...(page ? { page } : {}), ...(detail ? { detail } : {}) });
  const header = <K extends "supplierVat" | "employerVat" | "documentId" | "period" | "invoiceNumber" | "invoiceDate">(key: K, value: string | null, page: number) => {
    if (!value) issue("header_unreadable", page, key);
    else if (out[key] && out[key] !== value) issue("header_ambiguous", page, key);
    else out[key] = value;
  };
  let section: AnnexSection | null = null;
  let dept: { code: string; name: string } | null = null;
  const closed = new Set<AnnexSection>();

  pages.forEach((page, index) => {
    const pageNo = index + 1;
    let debitX: number | null = null, creditX: number | null = null;
    for (const line of linesOf(page)) {
      const text = line.text.replace(/\s+/g, " ").trim();
      const lower = text.toLowerCase();
      if (CORRECTION.test(text)) issue("correction", pageNo, text.slice(0, 60));
      if (/^pagina \d+( van \d+)?$/.test(lower)) continue;
      const dx = line.items.find((i) => i.str.toLowerCase() === "debet")?.x, cx = line.items.find((i) => i.str.toLowerCase() === "credit")?.x;
      if (dx !== undefined && cx !== undefined) { debitX = dx; creditX = cx; continue; }
      if (/^divers dagboek\b/.test(lower) || /^aankoopdagboek\b/.test(lower)) {
        const next: AnnexSection = lower.startsWith("divers") ? "divers" : "aankoop";
        if (closed.has(next) && section !== next) issue("section_repeated", pageNo, next);
        if (!out.sections.includes(next)) out.sections.push(next);
        section = next; dept = null; continue;
      }
      const field = /^([a-zë .]+):\s*(.*)$/i.exec(text);
      if (!section) {
        if (!field) continue; // free header text (logo line, address) carries no booking data
        const label = (field[1] ?? "").trim().toLowerCase(), value = (field[2] ?? "").trim();
        if (label === "sociaal secretariaat") header("supplierVat", normalizeVat(VAT_IN_TEXT.exec(value)?.[0]), pageNo);
        else if (label === "werkgever") header("employerVat", normalizeVat(VAT_IN_TEXT.exec(value)?.[0]), pageNo);
        else if (label === "documentnummer") header("documentId", /^[\w./-]{3,40}$/.test(value) ? value : null, pageNo);
        else if (label === "loonperiode") header("period", periodOf(value), pageNo);
        else if (label === "factuurnummer") header("invoiceNumber", value || null, pageNo);
        else if (label === "factuurdatum") header("invoiceDate", dateOf(value), pageNo);
        else if (label === "betaalwijze") out.directDebit = /domicili/i.test(value);
        continue;
      }
      const amounts = line.items.filter((i) => centsOf(i.str) !== null);
      const side = (x: number) => (debitX === null || creditX === null ? null : x < (debitX + creditX) / 2 ? "debit" : "credit");
      const totalOf = (): AnnexTotal | null => {
        const t = { debitCents: 0, creditCents: 0 };
        for (const a of amounts) { const s = side(a.x); const c = centsOf(a.str) ?? 0; if (!s || c < 0) return null; if (s === "debit") t.debitCents += c; else t.creditCents += c; }
        return amounts.length ? t : null;
      };
      if (/^totaal \(niet boeken\)/.test(lower)) {
        const t = totalOf();
        if (!t || out.grandTotals[section]) issue("total_unreadable", pageNo, section); else out.grandTotals[section] = t;
        closed.add(section); dept = null; continue;
      }
      if (closed.has(section)) { issue("line_after_total", pageNo, text.slice(0, 60)); continue; }
      let m = /^totaal afdeling (\S+)/.exec(lower);
      if (m) {
        const t = totalOf(); const code = m[1] ?? "";
        if (section !== "divers" || !t || out.departmentTotals[code]) issue("total_unreadable", pageNo, code); else out.departmentTotals[code] = t;
        dept = null; continue;
      }
      m = /^afdeling (\S+)\s*(.*)$/i.exec(text);
      if (m) {
        if (section !== "divers") issue("department_outside_divers", pageNo);
        dept = { code: (m[1] ?? "").toLowerCase(), name: (m[2] ?? "").trim() }; continue;
      }
      const first = line.items[0]?.str ?? "";
      if (/^\d{6}$/.test(first)) {
        const label = line.items.slice(1).filter((i) => centsOf(i.str) === null).map((i) => i.str).join(" ").trim();
        const amount = amounts.length === 1 ? amounts[0] : undefined;
        const cents = amount ? centsOf(amount.str) : null;
        const s = amount ? side(amount.x) : null;
        if (!amount || cents === null || !s || !label) { issue("row_unreadable", pageNo, first); continue; }
        if (cents <= 0) { issue("row_not_positive", pageNo, first); continue; }
        out.rows.push({ section, department: dept?.code ?? null, departmentName: dept?.name ?? null, code: first, label,
          debitCents: s === "debit" ? cents : 0, creditCents: s === "credit" ? cents : 0, page: pageNo });
        continue;
      }
      issue("unknown_line", pageNo, text.slice(0, 60));
    }
  });
  return out;
}

/** True when a PDF's text is recognisably this annex (both journals present); used to pick it among invoice attachments. */
export const looksLikeAnnex = (a: ParsedAnnex) => a.sections.includes("divers") && a.sections.includes("aankoop") && a.documentId !== null;
