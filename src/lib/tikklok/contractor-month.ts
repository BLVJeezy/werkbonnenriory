/**
 * Maandrooster van één onderaannemer (maandag–zondag): alleen wat er effectief gewerkt is. Zuivere berekening, alleen weergave.
 *
 *  - Geen te werken uren, overuren, tekort, afwezigheid of recht op feestdagen: die gelden niet voor een onderaannemer.
 *  - Een dag toont de tijd van die kalenderdag (gesplitst op middernacht, Belgische tijd). Dubbele tijd telt één keer.
 *  - De soort uren komt uit `splitContractorMinutes`, dezelfde indeling als het uittreksel en het bedrag: elke minuut zit in precies
 *    één van feestdag, weekend, nacht of dag (in die volgorde). Alleen gewerkte tijd telt: een vrije feestdag geeft nul uren.
 *  - Feestdagwerk van vóór `CONTRACTOR_RATE_SINCE` houdt zijn soort van toen en is enkel een "waarvan" (`oldHoliday`).
 *  - Tarieven en te factureren bedragen blijven op de telling per registratie staan (`registered`); een verschil wordt uitgelegd.
 */
import { brusselsMidnight } from "@/lib/employee-portal";
import { checkClock, daysBetween, type ClockEntry, type ReportWarning } from "./clock-checks";
import { hoursDecimal, hoursMinutes, isoWeekOf, monthGrid } from "./month-report";
import { addDays, brusselsDay } from "./overtime-rules";
import { belgianHolidays, calendarHolidays } from "./paid-holidays";
import { CONTRACTOR_RATE_SINCE, isContractorHoliday, splitContractorMinutes } from "./special-hours";

/** Minuten; `evening` zijn de nachturen op weekdagen. `worked` = `day` + `evening` + `weekend` + `holiday`; `oldHoliday` zit daar al in. */
export type WorkSplit = { worked: number; day: number; evening: number; weekend: number; holiday: number; oldHoliday: number };
export type ContractorDay = WorkSplit & {
  date: string;
  inMonth: boolean;
  timing: "past" | "today" | "future";
  /** Wettelijke feestdag of ingevulde vervangingsdag, ook zonder werk; enkel ter info. */
  holidays: string[];
  workingSince: string | null;
  check: boolean;
};
export type ContractorWeek = { weekStart: string; isoWeek: number; isoYear: number; partial: boolean; days: ContractorDay[]; full: WorkSplit; inMonth: WorkSplit; check: boolean };
export type ContractorMonth = {
  employee: { id: string; name: string };
  month: string;
  generatedAt: string;
  today: string;
  weeks: ContractorWeek[];
  totals: WorkSplit;
  /** De bestaande telling per registratie (begindag in deze maand, ruwe duur), met wat het verschil verklaart. */
  registered: { worked: number; special: number; double: number; carriedIn: number; carriedOut: number };
  /** True zolang er op dagen van deze maand iets na te kijken is. */
  provisional: boolean;
  warnings: ReportWarning[];
  entries: ClockEntry[];
};

export const WORK_PARTS = [["Daguren", "day"], ["Nachturen", "evening"], ["Weekend", "weekend"], ["Feestdag", "holiday"]] as const satisfies readonly (readonly [string, keyof WorkSplit])[];
/** "7u30 · 7,50 u": eerst uren en minuten, dan decimale uren. */
export const clockAndDecimal = (minutes: number) => `${hoursMinutes(minutes)} · ${hoursDecimal(minutes)}`;

const KEYS = ["worked", "day", "evening", "weekend", "holiday", "oldHoliday"] as const;
const empty = (): WorkSplit => ({ worked: 0, day: 0, evening: 0, weekend: 0, holiday: 0, oldHoliday: 0 });
const sum = (parts: WorkSplit[]) => parts.reduce((total, part) => { for (const key of KEYS) total[key] += part[key]; return total; }, empty());
const isHoliday = (day: string) => belgianHolidays(Number(day.slice(0, 4))).some((h) => h.date === day);

export function buildContractorMonth(input: { now: string; month: string; employee: { id: string; name: string }; entries: ClockEntry[]; holidayParameters?: { holidayDate?: string; replacementDate?: string | null }[] }): ContractorMonth {
  const { first, last, gridStart, gridEnd } = monthGrid(input.month);
  const nowMs = Date.parse(input.now), today = brusselsDay(nowMs);
  const within = (day: string, from: string, to: string) => day >= from && day <= to;
  const clock = checkClock(input.entries, nowMs);
  const raw = new Map(input.entries.map((e) => [e.id, e]));
  const byDay = new Map<string, WorkSplit>();
  const registered = { worked: 0, special: 0, double: 0, carriedIn: 0, carriedOut: 0 };

  for (const entry of clock.counted) {
    const source = raw.get(entry.id);
    if (!source?.clock_out) continue;
    const end = Date.parse(source.clock_out), started = within(entry.day, first, last);
    for (const { day, minutes } of entry.slices) {
      const inMonth = within(day, first, last);
      if (started && !inMonth) registered.carriedOut += minutes;
      if (!started && inMonth) registered.carriedIn += minutes;
      if (!within(day, gridStart, gridEnd)) continue;
      const from = Math.max(entry.from, Date.parse(brusselsMidnight(day))), to = Math.min(end, Date.parse(brusselsMidnight(addDays(day, 1))));
      const split = splitContractorMinutes(new Date(from).toISOString(), new Date(to).toISOString());
      // De stukken per dag zijn al op hele minuten verdeeld; valt alles in één soort, dan krijgt die soort het hele stuk.
      const special = split.dayMinutes ? Math.min(minutes, split.specialMinutes ?? 0) : minutes;
      const holiday = isContractorHoliday(day), weekend = !holiday && [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
      const part: WorkSplit = { worked: minutes, day: minutes - special, evening: holiday || weekend ? 0 : special, weekend: weekend ? special : 0, holiday: holiday ? special : 0, oldHoliday: !holiday && isHoliday(day) ? minutes : 0 };
      byDay.set(day, sum([byDay.get(day) ?? empty(), part]));
    }
    if (!started) continue;
    registered.worked += entry.rawMinutes;
    registered.double += entry.rawMinutes - entry.minutes;
    registered.special += splitContractorMinutes(source.clock_in, source.clock_out).specialMinutes ?? 0;
  }

  const warnings = clock.warnings.filter((w) => !w.days.length || w.days.some((d) => within(d, gridStart, gridEnd)));
  const flagged = new Set(warnings.flatMap((w) => w.days));
  const named = calendarHolidays(gridStart, gridEnd, input.holidayParameters);
  const weeks: ContractorWeek[] = [];
  for (let weekStart = gridStart; weekStart <= gridEnd; weekStart = addDays(weekStart, 7)) {
    const days = daysBetween(weekStart, addDays(weekStart, 6)).map((date): ContractorDay => {
      const split = byDay.get(date) ?? empty();
      return {
        ...split, date, inMonth: within(date, first, last), timing: date < today ? "past" : date === today ? "today" : "future",
        holidays: named.filter((h) => h.date === date).map((h) => h.text),
        workingSince: clock.working.find((e) => brusselsDay(e.clock_in) === date)?.clock_in ?? null, check: flagged.has(date),
      };
    });
    const iso = isoWeekOf(weekStart);
    weeks.push({ weekStart, isoWeek: iso.week, isoYear: iso.year, partial: days.some((d) => !d.inMonth), days, full: sum(days), inMonth: sum(days.filter((d) => d.inMonth)), check: days.some((d) => d.check) });
  }
  return {
    employee: { id: input.employee.id, name: input.employee.name }, month: input.month, generatedAt: input.now, today, weeks,
    totals: sum(weeks.map((w) => w.inMonth)), registered,
    provisional: warnings.some((w) => !w.days.length || w.days.some((d) => within(d, first, last))),
    warnings, entries: input.entries,
  };
}

/** Uitleg wanneer de bestaande telling per registratie iets anders geeft dan het rooster; anders `null`. */
export function registeredNote({ totals, registered: r }: ContractorMonth): string | null {
  if (r.worked === totals.worked && r.special === totals.evening + totals.weekend + totals.holiday) return null;
  const causes = [
    r.double ? `${hoursMinutes(r.double)} dubbele tijd telt daar twee keer` : "",
    r.carriedOut ? `${hoursMinutes(r.carriedOut)} na het einde van de maand telt daar nog mee` : "",
    r.carriedIn ? `${hoursMinutes(r.carriedIn)} uit een registratie van de vorige maand telt daar niet mee` : "",
  ].filter(Boolean);
  return `De telling per registratie geeft voor deze maand ${clockAndDecimal(r.worked)}, waarvan ${clockAndDecimal(r.special)} nacht-, weekend- of feestdaguren. ${causes.length ? `Verschil met dit rooster: ${causes.join("; ")}.` : "Het verschil komt door afronding op hele minuten."} Tarieven en te factureren bedragen blijven op die telling gebaseerd.`;
}

/** Uitleg bij de cijfers; dezelfde tekst op scherm, afdruk en PDF. De tariefsoorten hangen af van de maand. */
export const contractorLegend = (month: string): string[] => [
  "Notatie: 7u30 is uren en minuten (7 uur en 30 minuten). 7,50 u is dezelfde tijd in decimale uren. Totalen zijn opgeteld in minuten, niet uit afgeronde decimalen.",
  "Effectief gewerkt = daguren + nachturen + weekend + feestdag. Elke minuut zit in precies één van die vier, ook ’s nachts of in het weekend op een feestdag.",
  month < CONTRACTOR_RATE_SINCE.slice(0, 7)
    ? "Tariefsoorten voor de facturatie. Daguren: maandag tot vrijdag van 0u tot 18u. Nachturen: maandag tot vrijdag van 18u tot middernacht. Weekend: heel zaterdag en zondag. Nachturen en weekend samen zijn “Nacht/weekend” in het uittreksel."
    : "Tariefsoorten voor de facturatie. Daguren: maandag tot vrijdag van 6u tot 18u. Nachturen: maandag tot vrijdag van 18u tot 6u. Weekend: heel zaterdag en zondag, ook ’s nachts. Feestdag: gewerkte uren op een wettelijke feestdag, van 0u tot 24u. Nachturen, weekend en feestdag samen zijn “Nacht/weekend/feestdag” in het uittreksel, aan één zelfde hoger tarief dat nooit dubbel telt.",
  "Werk op een weekdag tussen middernacht en 6u telt als nachturen, en gewerkte feestdaguren tellen aan het hogere tarief, vanaf 2 januari 2027. Werk van vóór die datum houdt de indeling van toen en wordt niet herrekend.",
  "Feestdagen zijn de tien wettelijke Belgische feestdagen op hun echte datum. Een feestdag zonder werk levert geen uren en geen te factureren bedrag op. Een vervangingsdag staat er alleen als ze ingevuld is, ter informatie: ze verandert het tarief niet.",
  "Werk over middernacht staat per kalenderdag, in Belgische tijd. Overlappende tijd telt in dit rooster één keer. Een registratie zonder eindtijd telt nog niet mee.",
];
