import { belgianOgm } from "./iban";

const MONTHS = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
/** "2026-11-01" → "november 2026". */
export function periodLabel(periodMonth: string): string {
  const m = /^(\d{4})-(\d{2})/.exec(periodMonth);
  const name = m ? MONTHS[Number(m[2]) - 1] : undefined;
  if (!m || !name) throw new Error("Ongeldige loonperiode");
  return `${name} ${m[1]}`;
}

export type Remittance = { kind: "structured"; digits: string; display: string } | { kind: "text"; text: string; generic: boolean };

/**
 * Sodiwe prints the free text as "/A/ Betaling loon". The "/A/" is a wrapper of the list, not a
 * Belgian structured communication, so it is removed. A genuine +++…+++ reference is kept exactly.
 * Generic text becomes "Loon <maand> <jaar>" so the statement line says what the payment is.
 */
export function interpretRemittance(source: string, periodMonth: string, kind: "salary" | "other" = "salary"): Remittance {
  const raw = source.trim();
  const ogm = belgianOgm(raw);
  if (ogm) return { kind: "structured", digits: ogm, display: raw };
  const text = raw.replace(/^\/[A-Z]\/\s*/i, "").replace(/\s+/g, " ").trim();
  const generic = text === "" || /^betaling(?:\s+van)?\s+loon$/i.test(text) || /^loon$/i.test(text);
  if (generic && kind === "salary") return { kind: "text", text: `Loon ${periodLabel(periodMonth)}`, generic: true };
  return { kind: "text", text, generic: false };
}
