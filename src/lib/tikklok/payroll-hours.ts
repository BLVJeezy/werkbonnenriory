/**
 * Gewerkte uren van een werknemer in een loonmaand, op Belgische kalenderdagen (zomer- en winteruur inbegrepen).
 * Een nachtdienst op de laatste dag van de maand wordt op middernacht gesplitst, net als in het maandrooster.
 *
 * Vroeger hoorde een registratie volledig bij de UTC-maand van het intikken. Een loon dat zo al betaald is, wijzigt niet
 * meer. Grenst deze maand daaraan, dan blijft die oude toewijzing aan die kant gelden: wat al betaald is telt niet nog
 * eens mee, en wat toen naar deze maand ging valt niet weg.
 */
import { brusselsMidnight, monthWindow, shiftMonth } from "@/lib/employee-portal";
import { checkClock, SUSPECT_CODES, type ClockEntry, type ReportWarning } from "./clock-checks";
import { addDays } from "./overtime-rules";
import { splitWorkedMinutes } from "./special-hours";

/** Kenmerk in de bewaarde berekening: deze loonmaand volgt de Belgische middernacht. */
export const DAY_BOUNDARY = "Europe/Brussels";
/** Welke buurmaand al volgens de oude UTC-grens betaald is. */
export type PaidNeighbours = { previous: boolean; next: boolean };
export const NO_PAID_NEIGHBOURS: PaidNeighbours = { previous: false, next: false };

export const utcMonth = (instant: string | number) => new Date(instant).toISOString().slice(0, 7);

/** De loonmaand waarin een stuk gewerkte tijd valt. */
export function payrollMonthOf(day: string, startedAt: string | number, period: string, paid: PaidNeighbours): string {
  const old = utcMonth(startedAt);
  if (paid.previous && old < period) return old;
  if (paid.next && old === period) return period;
  return day.slice(0, 7);
}

export type PeriodHours = { total: number; day: number; special: number; dates: string[]; suspect: ReportWarning[]; movedMinutes: number };

export function periodHours(entries: ClockEntry[], from: string, to: string, nowMs: number, paid: PaidNeighbours = NO_PAID_NEIGHBOURS): PeriodHours {
  const period = from.slice(0, 7);
  const { counted, warnings } = checkClock(entries, nowMs);
  const raw = new Map(entries.map((e) => [e.id, e]));
  let total = 0, special = 0, movedMinutes = 0;
  const dates = new Set<string>();
  for (const entry of counted) {
    const source = raw.get(entry.id)!;
    // Hoort de hele registratie door een al betaalde buurmaand bij één maand, dan verdelen we ze niet.
    const mine = entry.slices.filter((s) => (paid.previous || paid.next ? payrollMonthOf(s.day, source.clock_in, period, paid) === period : s.day >= from && s.day < to));
    const natural = entry.slices.filter((s) => s.day >= from && s.day < to).reduce((n, s) => n + s.minutes, 0);
    const minutes = mine.reduce((n, s) => n + s.minutes, 0);
    movedMinutes += Math.abs(natural - minutes);
    const firstDay = mine[0]?.day, lastDay = mine.at(-1)?.day;
    if (!minutes || !firstDay || !lastDay) continue;
    total += minutes;
    const start = Math.max(entry.from, Date.parse(brusselsMidnight(firstDay))), end = Math.min(Date.parse(source.clock_out ?? ""), Date.parse(brusselsMidnight(addDays(lastDay, 1))));
    special += Math.min(minutes, splitWorkedMinutes(new Date(start).toISOString(), new Date(end).toISOString()).specialMinutes ?? 0);
    // Een werkdag telt één keer, op de dag van het intikken.
    if (entry.day >= from && entry.day < to) dates.add(entry.day);
  }
  return {
    total, day: total - special, special, dates: [...dates], movedMinutes,
    suspect: warnings.filter((w) => SUSPECT_CODES.has(w.code) && w.days.some((d) => d >= from && d < to)),
  };
}

/** Eerste dag van de maand en van de volgende maand, met de echte Belgische middernacht erbij. */
export function payrollWindow(period: string) {
  const next = shiftMonth(period, 1);
  return { firstDay: `${period}-01`, nextDay: `${next}-01`, previous: shiftMonth(period, -1), next, ...monthWindow(period) };
}

/** Registraties die door de oude en de nieuwe grens in een andere maand vallen. */
export const crossesBoundary = (entries: ClockEntry[], nowMs: number, between: [string, string]) =>
  checkClock(entries, nowMs).counted.some((e) => {
    const old = utcMonth(entries.find((x) => x.id === e.id)!.clock_in);
    return between.includes(old) && e.slices.some((s) => s.day.slice(0, 7) !== old && between.includes(s.day.slice(0, 7)));
  });
