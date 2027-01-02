/**
 * Bewijs in een bankmededeling: waar een betaling werkelijk naar verwijst. Een gelijk bedrag is nooit bewijs, en cijfers die toevallig
 * ergens in een langere reeks zitten evenmin ("2045" zit in "002026104500", een kaartdatum 20261223 lijkt op een factuurnummer).
 */
import { invoicePaymentReference } from "./invoice-payment-reference";

const digits = (s: string) => s.replace(/\D/g, "");
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ALNUM = "0-9A-Za-z";

/** Kaartuitbetaling van een betaalverwerker (CCV, Europabank …): de mededeling bevat nooit een klant of factuur. */
export const isCardText = (counterparty?: string | null, description?: string | null) =>
  /(\bccv\b|europabank|worldline|bancontact|payconiq|sumup|viva wallet|mollie|bruto:)/i.test(`${counterparty ?? ""} ${description ?? ""}`);

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", mrt: "03", maa: "03", apr: "04", may: "05", mei: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", okt: "10", nov: "11", dec: "12" };
/** Dag van de kaartbetaling zelf volgens de verwerker ("DAT. 20261218", "DD. 2026-dec-08"), niet de dag van de uitbetaling. */
export function cardTransactionDate(description?: string | null): string | null {
  const s = String(description ?? "");
  const a = s.match(/\bDAT\.?\s*(20\d{2})(\d{2})(\d{2})(?!\d)/i);
  const b = s.match(/\bDD\.?\s*(20\d{2})-([a-z]{3})-(\d{2})(?!\d)/i);
  const iso = a ? `${a[1]}-${a[2]}-${a[3]}` : b && MONTHS[(b[2] ?? "").toLowerCase()] ? `${b[1]}-${MONTHS[(b[2] ?? "").toLowerCase()]}-${b[3]}` : null;
  const at = iso ? Date.parse(`${iso}T00:00:00Z`) : NaN;
  return iso && !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === iso ? iso : null;
}

/** Alle gestructureerde mededelingen (12 cijfers, met of zonder +++ of schuine strepen), los van rekeningnummers. */
export function structuredReferences(text?: string | null): string[] {
  const out = new Set<string>();
  for (const m of String(text ?? "").matchAll(new RegExp(`(?<![${ALNUM}])(\\d{3}\\/?\\d{4}\\/?\\d{5})(?![${ALNUM}])`, "g"))) out.add(digits(m[1] ?? ""));
  return [...out];
}
/** De gestructureerde mededeling die bij dit factuurnummer hoort; ook de oude vorm met nullen achteraan. */
function ownsReference(number: string, ref: string): boolean {
  const nr = digits(number);
  if (!nr || nr.length > 10 || !ref.includes(nr) || /[a-z]/i.test(number)) return false;
  return digits(invoicePaymentReference(number)) === ref || (nr.length >= 8 && nr.padEnd(12, "0") === ref);
}
/** Het factuurnummer staat als los nummer in de mededeling. Korte nummers tellen alleen na een woord als "factuur" of "nr". */
export function mentionsNumber(text: string | null | undefined, number: string | null | undefined): boolean {
  const groups = String(number ?? "").match(/[0-9A-Za-z]+/g) ?? [];
  const joined = groups.join("");
  // Snelle afwijzing: dit draait voor elke verrichting over alle documenten.
  if (digits(joined).length < 3 || !digits(String(text ?? "")).includes(digits(joined))) return false;
  const body = groups.length > 1 ? groups.map(esc).join("[-./ ]?") : /^\d{8}$/.test(joined) ? `${joined.slice(0, 4)}[-./ ]?${joined.slice(4)}` : esc(joined);
  const words = "(?:factuur|factuurnr|factuurnummer|facture|fact|fakt|fkt|inv|invoice|nr|nummer|creditnota|cn)\\.?:?\\s*";
  const prefix = joined.length >= 6 ? `(?:${words})?` : words;
  return new RegExp(`(?<![${ALNUM}])${prefix}${body}(?![${ALNUM}])`, "i").test(String(text ?? ""));
}

export type Reference<T> = { kind: "geen" | "onbekend" | "tegenstrijdig" } | { kind: "document"; docs: T[]; structured: boolean };
/**
 * Waar de mededeling naar verwijst, over ALLE documenten (ook al betaalde), zodat een bedrag nooit boven de echte verwijzing gaat.
 * Een gestructureerde mededeling met meerdere eigenaars, of die een ander factuurnummer tegenspreekt, is geen bewijs.
 */
export function referencedDocs<T extends { id: string; number?: string | null }>(text: string | null | undefined, all: T[]): Reference<T> {
  const refs = structuredReferences(text);
  const present = digits(String(text ?? ""));
  // Alleen nummers waarvan de cijfers in de mededeling voorkomen kunnen bedoeld zijn; zo blijft een grote lijst snel.
  const docs = present ? all.filter((d) => { const n = digits(d.number ?? ""); return n !== "" && present.includes(n); }) : [];
  const byNumber = docs.filter((d) => mentionsNumber(text, d.number));
  if (refs.length) {
    const owners = docs.filter((d) => refs.some((r) => ownsReference(d.number ?? "", r)));
    if (!owners.length) return byNumber.length ? { kind: "tegenstrijdig" } : { kind: "onbekend" };
    if (owners.length > refs.length || byNumber.some((d) => !owners.includes(d))) return { kind: "tegenstrijdig" };
    return { kind: "document", docs: owners, structured: true };
  }
  if (!byNumber.length) return { kind: "geen" };
  if (new Set(byNumber.map((d) => digits(d.number ?? ""))).size < byNumber.length) return { kind: "tegenstrijdig" };
  return { kind: "document", docs: byNumber, structured: false };
}

const GENERIC = new Set(["residentie", "gebouw", "vereniging", "mede", "eigenaars", "bvba", "commv", "vzw", "group", "groep", "services", "service", "belgium", "belgie", "bouw", "invest", "straat", "family", "familie"]);
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
/** Dezelfde naam in de mededeling of tegenpartij; algemene woorden en delen van woorden tellen niet. */
export function sameName(text: string, party?: string | null): boolean {
  const hay = new Set(norm(text).split(/\s+/));
  return norm(party ?? "").split(/\s+/).some((w) => w.length >= 4 && !GENERIC.has(w) && hay.has(w));
}
