/**
 * Welk contract op welke dag geldt, en welke uren het die dag vraagt. Alleen een contract dat door beide partijen
 * ondertekend is (ook gearchiveerd) bepaalt de periode en de weekuren. De dagverdeling komt uit de ondertekende
 * uurregeling, of uit een gedateerd dagrooster in het dossier dat precies op die weekuren uitkomt. Ontbreekt dat bewijs of
 * spreekt het elkaar tegen, dan is de dag onbekend (`null`) met een melding; er wordt nooit een werkdag verondersteld.
 */
import { addDays, SCHEDULE_KEYS, sortHistory, toRegime, type HoursHistoryRow, type HoursRegime } from "./overtime-rules";
import { dayShort } from "./clock-checks";
import { parseContractSchedule, signedTextFacts, type ParsedSchedule } from "./contract-schedule";

export type ContractTerm = {
  id: string; status: string; starts_on: string | null; ends_on: string | null; weekly_hours: number | string | null;
  employer_signed_at: string | null; employee_signed_at: string | null;
  /** Uurregeling zoals ze in het contract staat. */
  schedule?: string | null;
  /** Wat de ondertekende tekst zelf vermeldt, wanneer dat terug te vinden is. */
  signedText?: { weeklyHours?: number; schedule?: string };
};
export type ContractCode =
  | "contract-open" | "contract-dates" | "contract-overlap" | "contract-hours" | "contract-days" | "contract-gap"
  | "contract-schedule" | "contract-unsigned" | "contract-missing";
export type Finding = { code: ContractCode; key: string; level: "check" | "note"; text: string; label: string | null };
export type ContractDay = {
  /** Valt onder minstens één contract dat beide partijen ondertekenden. */
  governed: boolean;
  /** In dienst volgens de contracten; `null` = de contracten zeggen er niets over. */
  employed: boolean | null;
  /** Weekuren van het geldende contract in minuten. */
  weekly: number | null;
  /** Te werken minuten die dag; null = niet bekend. Zonder `governed` is dit altijd null en geldt hoogstens het dossier. */
  minutes: number | null;
  /** True: het dossierrooster mag getoond worden, maar alleen als voorlopig. */
  provisional: boolean;
  /** Het dossier noemt later dan het contract andere weekuren: het contract geldt, maar het saldo wordt niet vanzelf aangepast. */
  disputed: boolean;
  findings: Finding[];
  /** Voor de bronvermelding op het rooster. */
  source: { key: string; text: string } | null;
};
export type EarlierPeriod = { from: string; to: string };
export type ContractCalendar = ReturnType<typeof contractCalendar>;

const FAR = "9999-12-31";
const isDay = (value: string | null): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
};
const span = (from: string, to: string) => (to === FAR ? `vanaf ${dayShort(from)}` : `${dayShort(from)} t/m ${dayShort(to)}`);
const hoursOf = (value: number | string | null | undefined) => (value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));
const clockHours = (minutes: number) => `${Math.floor(minutes / 60)}u${String(Math.round(minutes % 60)).padStart(2, "0")}`;
const hoursText = (hours: number | null) => (hours == null ? "onbekend" : clockHours(Math.round(hours * 60)));
const weekdayOf = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
/** Zelfde speling als bij het bewaren van een dossier: een honderdste van een uur. */
const same = (a: number, b: number) => Math.abs(a - b) < 0.011;
const bothSigned = (t: ContractTerm) => ["signed", "archived"].includes(t.status) && !!t.employer_signed_at && !!t.employee_signed_at;

type Term = { id: string; from: string; end: string; hours: number | null; hoursProblem: string | null; text: ParsedSchedule; label: string };
type Ruling = { from: string; regime: HoursRegime; sum: number };

const prepare = (term: ContractTerm, from: string, end: string): Term => {
  const signed = term.signedText ?? {}, field = hoursOf(term.weekly_hours), name = span(from, end);
  const hours = field ?? signed.weeklyHours ?? null;
  const hoursProblem = hours == null ? `Het ondertekende contract ${name} vermeldt geen weekuren.`
    : field != null && signed.weeklyHours != null && !same(field, signed.weeklyHours) ? `De ondertekende tekst van het contract ${name} vermeldt ${hoursText(signed.weeklyHours)} per week, maar het contract is bewaard met ${hoursText(field)}.`
    : null;
  const own = parseContractSchedule(term.schedule), printed = signed.schedule == null ? null : parseContractSchedule(signed.schedule);
  // De ondertekende tekst gaat voor; spreekt het bewaarde veld ze tegen, dan is de uurregeling niet eenduidig.
  const text: ParsedSchedule = !printed || JSON.stringify(printed) === JSON.stringify(own) ? own : own.kind === "empty" ? printed : { kind: "unreadable" };
  return { id: term.id, from, end, hours, hoursProblem, text, label: name };
};

export function contractCalendar({ terms, startDate, history, current }: {
  terms: ContractTerm[]; startDate: string | null; history: HoursHistoryRow[]; current: HoursRegime;
}) {
  const signed = terms.filter(bothSigned);
  const good: Term[] = [];
  const doubts: (Finding & { from: string; to: string; onlyWorked: boolean })[] = [];
  const lastEarlier = startDate ? addDays(startDate, -1) : null;
  const starts = signed.map((t) => t.starts_on).filter(isDay).sort();
  for (const term of signed) {
    const from = isDay(term.starts_on) ? term.starts_on : null, end = isDay(term.ends_on) ? term.ends_on : null;
    if (!from || (term.ends_on != null && !end) || (end && end < from)) {
      const to = from == null && end ? end : FAR;
      doubts.push({ code: "contract-dates", key: term.id, level: "check", label: "Dienstperiode na te kijken", from: "0000-01-01", to, onlyWorked: true,
        text: "Een ondertekend contract heeft geen geldige begin- of einddatum. Of en voor hoeveel uren de medewerker toen in dienst was, staat niet vast; deze dagen zijn niet beoordeeld." });
      continue;
    }
    if (end) { good.push(prepare(term, from, end)); continue; }
    // Een lopend contract van onbepaalde duur geldt vanaf zijn begindatum; alleen een gearchiveerd contract heeft een onbekend einde.
    if (term.status === "signed") { good.push(prepare(term, from, FAR)); continue; }
    const next = starts.find((d) => d > from) ?? null;
    const open = (a: string, b: string, text: string) => { if (a <= b) doubts.push({ code: "contract-open", key: term.id, level: "check", label: "Dienstperiode na te kijken", from: a, to: b, onlyWorked: false, text }); };
    if (lastEarlier && from <= lastEarlier) open(from, lastEarlier, `Het ondertekende contract vanaf ${dayShort(from)} heeft geen einddatum, maar het dossier start pas op ${dayShort(startDate!)}. Het is niet bekend of de medewerker ertussen in dienst was; deze dagen zijn niet beoordeeld.`);
    const begin = startDate && from < startDate ? startDate : from;
    // Het loopt hoogstens tot het volgende ondertekende contract.
    if (!next) open(begin, FAR, `Het gearchiveerde contract vanaf ${dayShort(from)} heeft geen einddatum en er volgt geen ander ondertekend contract. Tot wanneer het gold, staat niet vast.`);
    else {
      const until = addDays(next, -1);
      if (begin <= until) good.push({ ...prepare(term, from, until), from: begin });
    }
  }
  good.sort((a, b) => a.from.localeCompare(b.from) || a.end.localeCompare(b.end) || a.id.localeCompare(b.id));
  const unsigned = terms.filter((t) => !bothSigned(t) && t.status !== "archived" && isDay(t.starts_on)).map((t) => ({ id: t.id, from: String(t.starts_on), end: isDay(t.ends_on) ? t.ends_on : t.ends_on == null ? FAR : "", hours: hoursOf(t.weekly_hours) }));
  const lastEnd = good.length ? good.map((t) => t.end).sort().at(-1)! : null;

  const rows: Ruling[] = history.length
    ? sortHistory(history).map((r) => ({ from: String(r.effective_from), regime: toRegime(hoursOf(r.weekly_hours), r.daily_schedule) })).map(withSum)
    // Zonder historiek is het huidige rooster alleen aantoonbaar vanaf de startdatum van het dossier.
    : current.personal || current.weeklyHours != null ? [withSum({ from: startDate ?? "0000-01-01", regime: current })] : [];
  const rulingOn = (day: string) => rows.filter((r) => r.from <= day).at(-1) ?? null;

  const finding = (term: Term, code: ContractCode, level: Finding["level"], label: string | null, text: string, key = ""): Finding => ({ code, key: `${term.id}${key}`, level, label, text });
  const FIX = "Zet bij Personeel het dagrooster met de juiste ingangsdatum in het dossier";

  /** Eén contract op één dag, los van andere contracten. */
  const judge = (term: Term, day: string): Pick<ContractDay, "minutes" | "disputed" | "findings" | "source"> & { weekly: number | null } => {
    const none = (...findings: Finding[]) => ({ minutes: null, disputed: false, findings, source: { key: `${term.id}:none`, text: `Contract ${term.label}: ${term.hours == null || term.hoursProblem ? "weekuren na te kijken" : `${hoursText(term.hours)} per week, dagverdeling niet bekend`}.` } });
    if (term.hours == null || term.hoursProblem) return { weekly: null, ...none(finding(term, "contract-hours", "check", "Contracturen na te kijken", `${term.hoursProblem} De te werken uren staan daardoor niet vast.`)) };
    const weekly = Math.round(term.hours * 60), k = weekdayOf(day);
    const row = rulingOn(day), key = row ? `:${row.from}` : "";
    const rowHours = row ? row.regime.weeklyHours ?? (row.regime.personal ? row.sum : null) : null;
    const rowFits = !!row && row.regime.personal && same(row.sum, term.hours) && rowHours != null && same(rowHours, term.hours);
    const dossier = (row: Ruling, ...findings: Finding[]) => ({ weekly, disputed: false, findings, minutes: Math.round(row.regime.schedule[SCHEDULE_KEYS[k]!] * 60), source: { key: `${term.id}:dossier`, text: `Contract ${term.label}: ${hoursText(term.hours)} per week, verdeeld volgens het dagrooster in het dossier.` } });
    const later = !!row && row.from > term.from;
    if (term.text.kind === "ok" && term.text.total === weekly) {
      // Een latere, gedateerde wijziging met dezelfde weekuren is een andere dagverdeling binnen hetzelfde contract.
      const differs = !!row?.regime.personal && term.text.minutes.some((m, i) => m !== Math.round(row.regime.schedule[SCHEDULE_KEYS[i]!] * 60));
      if (row && later && rowFits && differs) return dossier(row);
      const minutes = term.text.minutes[k]!;
      const source = { key: `${term.id}:text`, text: `Contract ${term.label}: ${hoursText(term.hours)} per week, verdeeld volgens de ondertekende uurregeling.` };
      if (rowHours != null && !same(rowHours, term.hours)) {
        return { weekly, minutes, source, disputed: later, findings: [finding(term, "contract-hours", later ? "check" : "note", null, later
          ? `Het dossier vermeldt vanaf ${dayShort(row!.from)} ${hoursText(rowHours)} per week, maar het ondertekende contract ${term.label} ${hoursText(term.hours)}. Het rooster volgt het contract. Teken een nieuw contract als de uren echt wijzigden, of verbeter het dossier.`
          : `Het dossier vermeldt nog ${hoursText(rowHours)} per week; het ondertekende contract ${term.label} ${hoursText(term.hours)} en dat geldt. ${FIX}.`, key)] };
      }
      return { weekly, minutes, source, disputed: false, findings: differs ? [finding(term, "contract-schedule", "note", null, `Het dagrooster in het dossier verschilt van de ondertekende uurregeling (contract ${term.label}). Het rooster volgt het contract. ${FIX} als de dagverdeling later gewijzigd is.`, key)] : [] };
    }
    const problem = term.text.kind === "ok" ? `De uurregeling in het contract ${term.label} telt ${clockHours(term.text.total)}, maar de weekuren zijn ${hoursText(term.hours)}.`
      : term.text.kind === "unreadable" ? `De uurregeling in het contract ${term.label} is niet eenduidig te lezen.` : null;
    if (row && rowFits) {
      const clash = term.text.kind === "ok" && !later && term.text.minutes.some((m, i) => m > 0 !== row.regime.schedule[SCHEDULE_KEYS[i]!] > 0);
      if (clash) return { weekly, ...none(finding(term, "contract-schedule", "check", "Rooster en contract verschillen", `${problem} Ook de werkdagen verschillen van het dossier. Kijk na welke dagen afgesproken zijn.`, key)) };
      return dossier(row, ...(problem ? [finding(term, "contract-schedule", "note", null, `${problem} Het dagrooster in het dossier komt wel uit op de weekuren van het contract en is gebruikt.`, key)] : []));
    }
    if (row && ((rowHours != null && !same(rowHours, term.hours)) || row.regime.personal)) {
      const shown = rowHours != null && !same(rowHours, term.hours) ? rowHours : row.sum;
      return { weekly, ...none(finding(term, "contract-hours", "check", "Rooster en contract verschillen", `De weekuren van het contract ${term.label} (${hoursText(term.hours)}) komen niet overeen met het rooster in het dossier (${hoursText(shown)}).${problem ? ` ${problem}` : ""} De uren per dag zijn daarom niet ingevuld. ${FIX}, of teken een nieuw contract als de uren wijzigden.`, key)) };
    }
    return { weekly, ...none(finding(term, "contract-days", "check", "Dagverdeling niet bekend", `${problem ?? `Het contract ${term.label} vermeldt ${hoursText(term.hours)} per week, zonder uurregeling per dag.`} ${row ? "Ook in het dossier staat geen dagrooster" : "Voor deze dagen staat ook geen rooster in het dossier"}. De werkdagen zijn niet ingevuld. ${FIX}.`, key)) };
  };

  const empty = { weekly: null, minutes: null, provisional: false, disputed: false, findings: [] as Finding[], source: null };
  const on = (day: string, worked = false): ContractDay => {
    const active = good.filter((t) => day >= t.from && day <= t.end);
    const early = !!startDate && day < startDate;
    if (!active.length) {
      const doubt = doubts.find((d) => day >= d.from && day <= d.to && (worked || !d.onlyWorked || !early));
      if (doubt) return { ...empty, governed: false, employed: early ? false : null, findings: [{ code: doubt.code, key: doubt.key, level: doubt.level, text: doubt.text, label: doubt.label }] };
      if (early) return { ...empty, governed: false, employed: false };
      const waiting = unsigned.find((t) => day >= t.from && day <= t.end);
      const dossierHours = rulingOn(day)?.regime.weeklyHours ?? null;
      if (waiting) return { ...empty, governed: false, employed: true, provisional: true, findings: [{ code: "contract-unsigned", key: waiting.id, level: "check", label: "Voorlopig rooster",
        text: `Het contract ${span(waiting.from, waiting.end)} (${hoursText(waiting.hours)} per week) is nog niet door beide partijen ondertekend. De te werken uren komen uit het dossier en zijn voorlopig.${waiting.hours != null && dossierHours != null && !same(waiting.hours, dossierHours) ? ` Het dossier rekent met ${hoursText(dossierHours)} per week.` : ""}` }] };
      const before = good.filter((t) => t.end < day).at(-1), after = good.find((t) => t.from > day);
      if (before && after) return { ...empty, governed: false, employed: null, findings: [{ code: "contract-gap", key: `${before.id}+${after.id}`, level: "check", label: "Geen ondertekend contract",
        text: `Tussen ${dayShort(before.end)} en ${dayShort(after.from)} is er geen ondertekend contract. De te werken uren zijn voor die dagen niet ingevuld. Voeg het ontbrekende contract toe of verbeter de datums.` }] };
      return { ...empty, governed: false, employed: lastEnd && !after && (!startDate || lastEnd >= startDate) ? false : null, provisional: true, findings: [{ code: "contract-missing", key: before ? before.id : "none", level: "check", label: "Voorlopig rooster",
        text: `${before ? `Het laatste ondertekende contract liep af op ${dayShort(before.end)}.` : "Voor deze dagen staat er geen ondertekend contract in de app."} De te werken uren komen uit het dossier en zijn voorlopig.` }] };
    }
    const judged = active.map((t) => ({ term: t, ...judge(t, day) }));
    const first = judged.find((j) => j.minutes != null) ?? judged[0]!;
    const other = judged.find((j) => j !== first && (j.weekly !== first.weekly || (j.minutes != null && j.minutes !== first.minutes)));
    const base = { governed: true, employed: true, provisional: false };
    if (other) {
      const [a, b] = [first.term, other.term].sort((x, y) => x.from.localeCompare(y.from) || x.id.localeCompare(y.id)) as [Term, Term];
      return { ...empty, ...base, findings: [{ code: "contract-overlap", key: `${a.id}+${b.id}`, level: "check", label: "Dienstperiode na te kijken",
        text: `Twee ondertekende contracten overlappen met verschillende uren (${a.label}: ${hoursText(a.hours)} en ${b.label}: ${hoursText(b.hours)}). Welke uren gelden, staat niet vast. Verbeter de einddatum van het oude contract.` }] };
    }
    return { ...base, weekly: first.weekly, minutes: first.minutes, disputed: judged.some((j) => j.disputed), findings: first.findings, source: first.source };
  };
  const periods: EarlierPeriod[] = lastEarlier ? good.filter((t) => t.from <= lastEarlier).map((t) => ({ from: t.from, to: t.end < lastEarlier ? t.end : lastEarlier })) : [];
  return { on, periods };
}
const withSum = (row: { from: string; regime: HoursRegime }): Ruling => ({ ...row, sum: SCHEDULE_KEYS.reduce((n, key) => n + row.regime.schedule[key], 0) });

/** Houdt van een gelezen contract alleen over wat het rooster nodig heeft; de tekst met persoonsgegevens gaat niet verder mee. */
export function toContractTerm({ body, ...row }: Omit<ContractTerm, "signedText"> & { body?: string | null }): ContractTerm {
  return { ...row, signedText: signedTextFacts(body) };
}
