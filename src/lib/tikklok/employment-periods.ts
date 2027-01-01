/**
 * Dienstperiodes van vóór de startdatum in het dossier, alleen uit bewijs: een contract dat door beide partijen
 * ondertekend is (ook gearchiveerd) met een geldige begin- en einddatum. Alleen het maandrooster gebruikt dit;
 * het overurensaldo blijft vanaf de startdatum in het dossier tellen, zodat afgerekende uren nooit opnieuw opgebouwd worden.
 * Een onderbreking tussen twee contracten blijft een onderbreking, en wat niet zeker is, wordt gemeld in plaats van geraden.
 */
import { addDays, sortHistory, type HoursHistoryRow } from "./overtime-rules";
import { dayShort } from "./clock-checks";

export type ContractTerm = {
  id: string; status: string; starts_on: string | null; ends_on: string | null; weekly_hours: number | string | null;
  employer_signed_at: string | null; employee_signed_at: string | null;
};
export type EmploymentIssueCode = "contract-open" | "contract-dates" | "contract-overlap" | "contract-hours";
/** `onlyWorked`: zonder betrouwbare datums is alleen een dag met registraties aantoonbaar onzeker. */
type Issue = { code: EmploymentIssueCode; key: string; from: string; to: string; onlyWorked: boolean; text: string };
export type EarlierPeriod = { from: string; to: string };
export type EarlierEmployment = {
  periods: EarlierPeriod[];
  issues: Issue[];
  /** In dienst volgens een eerder, door beide partijen ondertekend contract. */
  employed: (day: string) => boolean;
  /** De melding die verklaart waarom deze dag niet te beoordelen is. */
  issueOn: (day: string, worked: boolean) => Issue | null;
};

const isDay = (value: string | null): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value);
};
const span = (t: EarlierPeriod) => `${dayShort(t.from)} t/m ${dayShort(t.to)}`;
const hoursOf = (value: number | string | null) => (value == null ? null : Number(value));

export function earlierEmployment(terms: ContractTerm[], startDate: string | null, history: HoursHistoryRow[], currentWeeklyHours: number | null): EarlierEmployment {
  const issues: Issue[] = [];
  const good: { id: string; from: string; to: string; end: string; hours: number | null }[] = [];
  if (startDate) {
    const lastEarlier = addDays(startDate, -1);
    for (const term of terms) {
      if (!["signed", "archived"].includes(term.status) || !term.employer_signed_at || !term.employee_signed_at) continue;
      const from = isDay(term.starts_on) ? term.starts_on : null, end = isDay(term.ends_on) ? term.ends_on : null;
      if (from && from >= startDate) continue;
      if (!from || (term.ends_on != null && !end) || (end && end < from)) {
        issues.push({ code: "contract-dates", key: term.id, from: "0000-01-01", to: from == null && end && end < lastEarlier ? end : lastEarlier, onlyWorked: true, text: "Een ondertekend contract heeft geen geldige begin- of einddatum. Of de medewerker toen in dienst was, staat niet vast; deze dagen zijn niet beoordeeld." });
      } else if (!end) {
        issues.push({ code: "contract-open", key: term.id, from, to: lastEarlier, onlyWorked: false, text: `Het ondertekende contract vanaf ${dayShort(from)} heeft geen einddatum, maar het dossier start pas op ${dayShort(startDate)}. Het is niet bekend of de medewerker ertussen in dienst was; deze dagen zijn niet beoordeeld.` });
      } else good.push({ id: term.id, from, to: end < lastEarlier ? end : lastEarlier, end, hours: hoursOf(term.weekly_hours) });
    }
  }
  good.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.id.localeCompare(b.id));
  const doubt: Issue[] = [];
  for (const [i, a] of good.entries()) for (const b of good.slice(i + 1)) {
    if (b.from > a.to || a.hours === b.hours) continue;
    doubt.push({ code: "contract-overlap", key: `${a.id}+${b.id}`, from: b.from, to: a.to < b.to ? a.to : b.to, onlyWorked: false, text: `Twee ondertekende contracten overlappen met verschillende weekuren (${span({ from: a.from, to: a.end })} en ${span({ from: b.from, to: b.end })}). Welke uren gelden, staat niet vast.` });
  }
  const rows = sortHistory(history);
  for (const term of good) {
    // Het rooster bij de start van het contract; een latere rij is een gedateerde wijziging en geldt vanaf haar eigen datum.
    const ruling = rows.filter((r) => r.effective_from <= term.from).at(-1);
    if (rows.length && !ruling) continue; // `schedule-unknown` meldt dit al.
    const hours = ruling ? hoursOf(ruling.weekly_hours) : currentWeeklyHours;
    if (hours === term.hours || (ruling && term.hours == null)) continue;
    const next = rows.find((r) => r.effective_from > term.from)?.effective_from;
    doubt.push({ code: "contract-hours", key: term.id, from: term.from, to: next && next <= term.to ? addDays(next, -1) : term.to, onlyWorked: false, text: `De weekuren van het contract ${span({ from: term.from, to: term.end })} (${term.hours ?? "onbekend"}) komen niet overeen met het rooster in het dossier (${hours ?? "onbekend"}). Zet het juiste rooster met zijn ingangsdatum in het dossier.` });
  }
  const on = (day: string) => (p: EarlierPeriod) => day >= p.from && day <= p.to;
  const employed = (day: string) => good.some(on(day));
  return {
    periods: good.map((t) => ({ from: t.from, to: t.to })),
    issues: [...doubt, ...issues],
    employed,
    issueOn: (day, worked) => doubt.find(on(day)) ?? (employed(day) ? null : issues.find((i) => on(day)(i) && (worked || !i.onlyWorked)) ?? null),
  };
}
