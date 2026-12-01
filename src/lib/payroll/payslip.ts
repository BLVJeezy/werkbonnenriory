/**
 * Decides per page whose payslip a PDF holds. Fails closed: a document is only cut into personal
 * files when every page carries the same kind of identity (employer number, worker number and
 * period) and the pages of one person are next to each other. Otherwise the whole document is
 * held for review and nobody sees it. Names and e-mail addresses never identify anyone here.
 */
import { linesOf, type PdfPage } from "./order-list";

export type PageIdentity = { employerNo: string; workerNo: string; periodFrom: string; periodTo: string };
export type PayslipGroup = PageIdentity & { pages: number[] };
export type PayslipDecision =
  | { decision: "split"; groups: PayslipGroup[] }
  | { decision: "quarantine"; reason: PayslipReason; page?: number };
export type PayslipReason = "no_text" | "director_fee" | "statement" | "page_without_identity" | "conflicting_identity" | "interleaved_pages" | "invalid_period";

export const PAYSLIP_REASON_LABEL: Record<PayslipReason | "unknown_worker" | "worker_conflict" | "employer_mismatch", string> = {
  no_text: "Geen leesbare tekst (scan of beveiligd bestand)", director_fee: "Vergoeding bestuurders: geen loonbrief van een medewerker",
  statement: "Loonstaat: wordt niet gedeeld", page_without_identity: "Een pagina zonder werkgevers- en werknemersnummer of periode",
  conflicting_identity: "Tegenstrijdige gegevens op één pagina", interleaved_pages: "Pagina's van verschillende personen lopen door elkaar",
  invalid_period: "Ongeldige loonperiode", unknown_worker: "Werknemersnummer is nog niet aan een medewerker gekoppeld",
  worker_conflict: "Werknemersnummer is aan een andere medewerker gekoppeld", employer_mismatch: "Werkgeversnummer is niet dat van Riory",
};

const isoDay = (d: string) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(d); if (!m) return null; const iso = `${m[3]}-${m[2]}-${m[1]}`; const t = new Date(`${iso}T12:00:00Z`); return Number.isFinite(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : null; };

export function pageIdentity(page: PdfPage): { kind: "payslip"; id: PageIdentity } | { kind: "director" | "statement" | "none" | "conflict" | "bad_period" } {
  const lines = linesOf(page);
  const text = lines.map((l) => l.text).join("\n");
  if (/VERGOEDING\s+BESTUURDERS?/i.test(text)) return { kind: "director" };
  if (/\bLOONSTAAT\b/i.test(text)) return { kind: "statement" };
  const ids = new Set<string>(), periods = new Set<string>();
  for (const line of lines) {
    // Both numbers stand on the same line; a line with only one of them identifies nobody.
    const m = /Nr\.\s?Wg\.?\s*:?\s*([0-9][0-9./-]*)\b.*?Nr\.\s?Wn\.?\s*:?\s*([0-9][0-9./-]*)\b/.exec(line.text);
    if (m?.[1] && m[2]) ids.add(`${m[1]}|${m[2]}`);
    const p = /Periode\s*:?\s*(\d{2}\/\d{2}\/\d{4})\s*[-–—]\s*(\d{2}\/\d{2}\/\d{4})/.exec(line.text);
    if (p?.[1] && p[2]) periods.add(`${p[1]}|${p[2]}`);
  }
  if (ids.size > 1 || periods.size > 1) return { kind: "conflict" };
  const [id] = [...ids], [period] = [...periods];
  if (!id || !period) return { kind: "none" };
  const [employerNo = "", workerNo = ""] = id.split("|");
  const [from = "", to = ""] = period.split("|");
  const periodFrom = isoDay(from), periodTo = isoDay(to);
  if (!periodFrom || !periodTo || periodTo < periodFrom) return { kind: "bad_period" };
  return { kind: "payslip", id: { employerNo, workerNo, periodFrom, periodTo } };
}

export function decidePayslips(pages: PdfPage[]): PayslipDecision {
  if (pages.length === 0 || pages.every((p) => p.items.every((i) => i.str.trim() === ""))) return { decision: "quarantine", reason: "no_text" };
  const groups: PayslipGroup[] = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (!page) continue;
    const found = pageIdentity(page);
    if (found.kind === "director") return { decision: "quarantine", reason: "director_fee", page: i + 1 };
    if (found.kind === "statement") return { decision: "quarantine", reason: "statement", page: i + 1 };
    if (found.kind === "conflict") return { decision: "quarantine", reason: "conflicting_identity", page: i + 1 };
    if (found.kind === "bad_period") return { decision: "quarantine", reason: "invalid_period", page: i + 1 };
    if (found.kind === "none") return { decision: "quarantine", reason: "page_without_identity", page: i + 1 };
    const same = (g: PayslipGroup) => g.employerNo === found.id.employerNo && g.workerNo === found.id.workerNo && g.periodFrom === found.id.periodFrom && g.periodTo === found.id.periodTo;
    const last = groups[groups.length - 1];
    if (last && same(last)) last.pages.push(i + 1);
    else if (groups.some(same)) return { decision: "quarantine", reason: "interleaved_pages", page: i + 1 };
    else groups.push({ ...found.id, pages: [i + 1] });
  }
  return { decision: "split", groups };
}
