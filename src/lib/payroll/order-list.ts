/**
 * Reads a Sodiwe 'OPDRACHTENLIJST' from positioned PDF text. A state machine over text lines and
 * the column positions found on each page; nothing depends on fixed character offsets. Anything
 * that does not fit is reported as an issue and never dropped: an order list with issues stays
 * in review and cannot become a payment file.
 */
import { isValidBic, isValidIban, normalizeIban } from "./iban";

export type PdfItem = { str: string; x: number; y: number };
export type PdfPage = { items: PdfItem[] };
export type OrderRow = {
  seq: number; sourceRef: string; name: string; amountCents: number; remittance: string;
  iban: string; ibanValid: boolean; bic: string | null; street: string; city: string; page: number;
};
export type OrderIssue = { code: string; page?: number; detail?: string };
export type ParsedOrderList = {
  employer: string | null; runId: string | null; payerIban: string | null; payerBic: string | null;
  rows: OrderRow[]; expectedCount: number | null; expectedTotalCents: number | null;
  parsedTotalCents: number; issues: OrderIssue[];
};

type Line = { y: number; items: PdfItem[]; text: string };
const AMOUNT = /^-?\d{1,3}(?:\.\d{3})*,\d{2}$/;
const IBAN_START = /^[A-Z]{2}\d{2}/;
const TOL = 8;

export function linesOf(page: PdfPage): Line[] {
  const items = page.items.filter((i) => i.str.trim() !== "").map((i) => ({ ...i, str: i.str.trim() }));
  items.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const item of items) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= 2.5) last.items.push(item);
    else lines.push({ y: item.y, items: [item], text: "" });
  }
  for (const line of lines) { line.items.sort((a, b) => a.x - b.x); line.text = line.items.map((i) => i.str).join(" "); }
  return lines;
}

/** 1.234,56 → 123456. Integer cents only; never a floating point amount. */
export function centsOf(text: string): number | null {
  if (!AMOUNT.test(text)) return null;
  const negative = text.startsWith("-");
  const [whole = "", frac = ""] = text.replace("-", "").replace(/\./g, "").split(",");
  const cents = Number(whole) * 100 + Number(frac);
  return Number.isSafeInteger(cents) ? (negative ? -cents : cents) : null;
}

const after = (line: Line, label: string) => {
  const at = line.text.indexOf(label);
  return at < 0 ? null : line.text.slice(at + label.length).trim();
};
const xOf = (line: Line, label: string) => {
  const first = label.split(" ")[0] ?? label;
  return line.items.find((i) => i.str === label || i.str.startsWith(label) || i.str === first)?.x ?? null;
};

export function parseOrderList(pages: PdfPage[]): ParsedOrderList {
  const out: ParsedOrderList = { employer: null, runId: null, payerIban: null, payerBic: null, rows: [], expectedCount: null, expectedTotalCents: null, parsedTotalCents: 0, issues: [] };
  const issue = (code: string, page?: number, detail?: string) => out.issues.push({ code, ...(page ? { page } : {}), ...(detail ? { detail } : {}) });
  if (pages.length === 0 || pages.every((p) => p.items.length === 0)) { issue("no_text"); return out; }
  let titled = false, footer = false;

  pages.forEach((page, index) => {
    const pageNo = index + 1;
    const lines = linesOf(page);
    let cols: { name: number; amount: number; memo: number; address: number | null } | null = null;
    let current: (Partial<OrderRow> & { stage: 1 | 2 | 3 }) | null = null;
    const close = () => {
      if (!current) return;
      if (current.stage !== 3) issue("incomplete_payment", pageNo);
      else out.rows.push({
        seq: out.rows.length + 1, sourceRef: current.sourceRef ?? "", name: (current.name ?? "").trim(), amountCents: current.amountCents ?? 0,
        remittance: (current.remittance ?? "").trim(), iban: current.iban ?? "", ibanValid: isValidIban(current.iban ?? ""), bic: current.bic ?? null,
        street: (current.street ?? "").trim(), city: (current.city ?? "").trim(), page: pageNo,
      });
      current = null;
    };

    for (const line of lines) {
      const text = line.text;
      if (text.includes("OPDRACHTENLIJST")) { titled = true; continue; }
      if (/^Pagina\s*:/.test(text) || /\bPagina\s*:/.test(text) && !cols) continue;
      if (text.includes("Totaal bedrag:")) {
        close();
        const amount = line.items.map((i) => centsOf(i.str)).find((c) => c !== null);
        const count = /\(\s*(\d+)\s+Posten\s*\)/.exec(text);
        if (footer) issue("second_total", pageNo);
        footer = true;
        if (amount == null) issue("total_missing", pageNo); else out.expectedTotalCents = amount;
        if (!count?.[1]) issue("count_missing", pageNo); else out.expectedCount = Number(count[1]);
        cols = null;
        continue;
      }
      if (!cols) {
        const employer = after(line, "Opdrachtgever:");
        if (employer !== null && out.employer === null) out.employer = employer || null;
        const run = after(line, "Nr.uitbetaling:");
        if (run !== null && out.runId === null) out.runId = run.split(/\s+/)[0] || null;
        const payer = after(line, "IBAN-nummer:");
        if (payer !== null && out.payerIban === null) {
          const tokens = payer.split(/\s+/);
          const bicAt = tokens.indexOf("BIC");
          const iban = normalizeIban(tokens.slice(0, bicAt < 0 ? tokens.length : bicAt).join(""));
          out.payerIban = iban || null;
          const bic = bicAt >= 0 ? tokens[bicAt + 1]?.replace(/^:/, "") : undefined;
          if (bic && isValidBic(bic)) out.payerBic = bic.toUpperCase();
        } else if (out.payerIban !== null && out.payerBic === null && /^BIC\b/.test(text)) {
          const bic = text.replace(/^BIC\s*:?\s*/, "").split(/\s+/)[0];
          if (bic && isValidBic(bic)) out.payerBic = bic.toUpperCase();
        }
        if (text.includes("Naam begunstigde") && text.includes("Bedrag EUR") && text.includes("Mededeling")) {
          const name = xOf(line, "Naam begunstigde"), amount = xOf(line, "Bedrag EUR"), memo = xOf(line, "Mededeling");
          if (name == null || amount == null || memo == null) issue("columns_unreadable", pageNo);
          else cols = { name, amount, memo, address: null };
        }
        continue;
      }
      // Secondary header lines of the table.
      if (text.includes("IBAN-nr.") && text.includes("Adres begunstigde")) { cols.address = xOf(line, "Adres begunstigde"); continue; }
      if (/^BIC\b/.test(text) && text.includes("Lokaliteit begunstigde")) { cols.address ??= xOf(line, "Lokaliteit begunstigde"); continue; }
      if (cols.address == null) { issue("columns_unreadable", pageNo); cols = null; continue; }

      const amountItem = line.items.find((i) => AMOUNT.test(i.str) && i.x >= cols!.name + TOL);
      if (amountItem) {
        close();
        const cents = centsOf(amountItem.str);
        const left = line.items.filter((i) => i.x < amountItem.x);
        const ids = left.filter((i) => i.x < cols!.name - TOL), name = left.filter((i) => i.x >= cols!.name - TOL);
        const memo = line.items.filter((i) => i.x > amountItem.x && i.str !== "EUR");
        if (cents == null || cents <= 0) issue("amount_invalid", pageNo);
        if (ids.length === 0 || ids.some((i) => !/^\d+$/.test(i.str))) issue("source_ids_unreadable", pageNo);
        if (name.length === 0) issue("name_missing", pageNo);
        current = { stage: 1, sourceRef: ids.map((i) => i.str).join("-"), name: name.map((i) => i.str).join(" "), amountCents: cents ?? 0, remittance: memo.map((i) => i.str).join(" ") };
        continue;
      }
      if (!current) { issue("unexpected_line", pageNo); continue; }
      const leftItems = line.items.filter((i) => i.x < cols!.address! - TOL), rightItems = line.items.filter((i) => i.x >= cols!.address! - TOL);
      const leftText = leftItems.map((i) => i.str).join("");
      if (current.stage === 1 && IBAN_START.test(leftText) && leftItems.every((i) => i.x < cols!.name + TOL || IBAN_START.test(leftText))) {
        current.iban = normalizeIban(leftText); current.street = rightItems.map((i) => i.str).join(" "); current.stage = 2; continue;
      }
      if (current.stage === 1 && line.items.every((i) => i.x >= cols!.name - TOL && i.x < cols!.amount - TOL)) {
        current.name = `${current.name ?? ""} ${text}`; continue; // wrapped name
      }
      if (current.stage === 1 && line.items.every((i) => i.x >= cols!.memo - TOL)) { current.remittance = `${current.remittance ?? ""} ${text}`; continue; }
      if (current.stage === 2) {
        const bic = leftItems.map((i) => i.str).join("");
        if (leftItems.length > 1 || (bic && !isValidBic(bic))) { issue("bic_unreadable", pageNo); current = null; continue; }
        current.bic = bic || null; current.city = rightItems.map((i) => i.str).join(" "); current.stage = 3; close(); continue;
      }
      issue("unexpected_line", pageNo); current = null;
    }
    close();
  });

  if (!titled) issue("not_an_order_list");
  if (!out.runId) issue("run_id_missing");
  if (!out.employer) issue("employer_missing");
  if (!out.payerIban || !isValidIban(out.payerIban)) issue("payer_iban_invalid");
  if (!footer) issue("total_missing");
  out.parsedTotalCents = out.rows.reduce((sum, r) => sum + r.amountCents, 0);
  if (out.expectedCount !== null && out.expectedCount !== out.rows.length) issue("count_mismatch", undefined, `${out.rows.length}/${out.expectedCount}`);
  if (out.expectedTotalCents !== null && out.expectedTotalCents !== out.parsedTotalCents) issue("total_mismatch");
  if (out.rows.length === 0) issue("no_payments");
  out.rows.forEach((r) => { if (!r.ibanValid) issue("iban_invalid", r.page, `rij ${r.seq}`); });
  const seen = new Map<string, number>();
  for (const r of out.rows) {
    const key = `${r.iban}|${r.amountCents}|${r.name.toLocaleLowerCase("nl-BE")}`;
    const earlier = seen.get(key);
    if (earlier) issue("duplicate_rows", r.page, `rij ${earlier} en ${r.seq}`); else seen.set(key, r.seq);
  }
  return out;
}

/** Issues the owner may accept after looking at the original; everything else blocks. */
export const ACKNOWLEDGEABLE = ["duplicate_rows"];
export const blockingIssues = (issues: OrderIssue[], acknowledged: string[] = []) =>
  issues.filter((i) => !(ACKNOWLEDGEABLE.includes(i.code) && acknowledged.includes(i.code)));

export const ISSUE_LABEL: Record<string, string> = {
  no_text: "Geen leesbare tekst (scan of beveiligd bestand)", not_an_order_list: "Geen titel OPDRACHTENLIJST gevonden", run_id_missing: "Nr. uitbetaling ontbreekt",
  employer_missing: "Opdrachtgever ontbreekt", payer_iban_invalid: "Rekening van de opdrachtgever ontbreekt of is ongeldig", total_missing: "Totaal bedrag ontbreekt",
  count_missing: "Aantal posten ontbreekt", second_total: "Meer dan één totaalregel", columns_unreadable: "Kolommen niet herkend", incomplete_payment: "Een betaling is onvolledig gelezen",
  amount_invalid: "Ongeldig bedrag", source_ids_unreadable: "Volgnummers van een betaling niet gelezen", name_missing: "Naam van een begunstigde ontbreekt",
  unexpected_line: "Een regel past niet in de lijst", bic_unreadable: "BIC niet gelezen", count_mismatch: "Aantal betalingen klopt niet met de lijst",
  total_mismatch: "Som van de betalingen klopt niet met het totaal", no_payments: "Geen betalingen gevonden", iban_invalid: "Ongeldige IBAN van een begunstigde",
  duplicate_rows: "Twee identieke betalingen in dezelfde lijst", correction: "Vervangt een eerdere versie van dezelfde uitbetaling",
};

/** What identifies the instructions themselves, whatever file or mail carried them. */
export function businessFingerprintInput(list: ParsedOrderList): string {
  return JSON.stringify([list.runId, list.payerIban, list.rows.map((r) => [r.sourceRef, r.iban, r.amountCents, r.name, r.remittance])]);
}
