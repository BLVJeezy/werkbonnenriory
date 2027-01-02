import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, "Ongeldige datum");
export const holidayParametersSchema = z.array(z.object({
  holidayDate: date,
  replacementDate: date.nullable().default(null),
  hours: z.number().min(0).max(24).nullable().default(null),
  amount: z.number().min(0).max(10000).nullable().default(null),
})).max(200).superRefine((rows, ctx) => {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.holidayDate) || !belgianHolidays(Number(row.holidayDate.slice(0, 4))).some((h) => h.date === row.holidayDate)) ctx.addIssue({ code: "custom", message: "Feestdag ongeldig of dubbel" });
    if (row.replacementDate && row.replacementDate.slice(0, 4) !== row.holidayDate.slice(0, 4)) ctx.addIssue({ code: "custom", message: "Vervangingsdag moet in hetzelfde kalenderjaar vallen" });
    seen.add(row.holidayDate);
  }
});
export type HolidayParameter = z.infer<typeof holidayParametersSchema>[number];
export function belgianHolidays(year: number) {
  // Gregorian Easter (Meeus/Jones/Butcher).
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  const easter = new Date(Date.UTC(year, Math.floor(n / 31) - 1, n % 31 + 1));
  const move = (days: number) => new Date(easter.getTime() + days * 86400000).toISOString().slice(0, 10);
  const fixed = (md: string) => `${year}-${md}`;
  return [
    { date: fixed("01-01"), name: "Nieuwjaar" }, { date: move(1), name: "Paasmaandag" },
    { date: fixed("05-01"), name: "Dag van de Arbeid" }, { date: move(39), name: "Hemelvaart" },
    { date: move(50), name: "Pinkstermaandag" }, { date: fixed("07-21"), name: "Nationale feestdag" },
    { date: fixed("08-15"), name: "Tenhemelopneming" }, { date: fixed("11-01"), name: "Allerheiligen" },
    { date: fixed("11-11"), name: "Wapenstilstand" }, { date: fixed("12-25"), name: "Kerstmis" },
  ].sort((a, b) => a.date.localeCompare(b.date));
}
export type CalendarHoliday = { date: string; kind: "holiday" | "replacement"; name: string; text: string };
/**
 * De tien wettelijke feestdagen op hun echte datum, ook in het weekend, met daarnaast alleen de vervangingsdagen die in het
 * dossier ingevuld zijn. Enkel voor weergave: er wordt nooit een vervangingsdag afgeleid en niets aan loon of verlof gewijzigd.
 */
export function calendarHolidays(from: string, to: string, params: { holidayDate?: string; replacementDate?: string | null }[] = []): CalendarHoliday[] {
  const short = (d: string) => d.split("-").reverse().join("/");
  const days: CalendarHoliday[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) for (const { date, name } of belgianHolidays(year)) {
    const moved = params.find((p) => p?.holidayDate === date && p.replacementDate && p.replacementDate !== date)?.replacementDate;
    days.push({ date, kind: "holiday", name, text: `Feestdag: ${name}${moved ? ` (vervangen door ${short(moved)})` : ""}` });
    if (moved) days.push({ date: moved, kind: "replacement", name, text: `Vervangingsdag voor ${name} (${short(date)})` });
  }
  return days.filter((d) => d.date >= from && d.date <= to).sort((a, b) => a.date.localeCompare(b.date));
}
/** Dates on which no work is expected because of a paid public holiday. */
export function paidHolidayDates(params: { holidayDate?: string; replacementDate?: string | null }[]) {
  const replaced = new Map<string, string>();
  for (const p of params) if (p?.holidayDate && p.replacementDate) replaced.set(p.holidayDate, p.replacementDate);
  const cache = new Map<number, Set<string>>();
  return (date: string) => {
    const year = Number(date.slice(0, 4));
    let set = cache.get(year);
    if (!set) {
      set = new Set();
      for (const h of belgianHolidays(year)) set.add(replaced.get(h.date) ?? h.date);
      cache.set(year, set);
    }
    return set.has(date);
  };
}
type Regime = { effective_from?: string; weekly_hours: number | null; daily_schedule: unknown };
export type PaidHolidayLine = { date: string; holidayDate: string; name: string; minutes: number; gross: number };
export function calculatePaidHolidays(input: {
  period: string; eligible: boolean; monthly: boolean; hourlyRate: number;
  startDate: string | null; variable: boolean; current: Regime; history: Regime[];
  parameters: HolidayParameter[]; workedDates: string[];
}) {
  const lines: PaidHolidayLine[] = [], warnings: string[] = [];
  if (!input.eligible) return { lines, warnings, minutes: 0, gross: 0 };
  const keys = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const history = [...input.history].sort((a, b) => (a.effective_from ?? "").localeCompare(b.effective_from ?? ""));
  for (const holiday of belgianHolidays(Number(input.period.slice(0, 4)))) {
    const parameter = input.parameters.find((p) => p.holidayDate === holiday.date);
    const day = parameter?.replacementDate ?? holiday.date;
    if (!day.startsWith(input.period) || (input.startDate && day < input.startDate)) continue;
    if (!input.startDate) { warnings.push(`${holiday.name}: startdatum ontbreekt; controleer het recht op feestdagloon.`); continue; }
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (!parameter?.replacementDate && (weekday === 0 || weekday === 6) && parameter?.hours == null && parameter?.amount == null) {
      warnings.push(`${holiday.name} (${day}): bevestig de vervangingsdag of het recht op deze feestdag.`); continue;
    }
    if (input.workedDates.includes(day) && parameter?.hours == null && parameter?.amount == null) {
      warnings.push(`${holiday.name} (${day}): gewerkt op een feestdag; bepaal de betaalde inhaalrust afzonderlijk.`); continue;
    }
    let regime = input.current;
    for (const row of history) if ((row.effective_from ?? "") <= day) regime = row;
    const schedule = regime.daily_schedule as Record<string, unknown> | null;
    const rawScheduled = schedule && typeof schedule === "object" && !Array.isArray(schedule) ? Number(schedule[keys[weekday] ?? "mon"] ?? 0) : null;
    const scheduled = rawScheduled != null && Number.isFinite(rawScheduled) && rawScheduled >= 0 ? rawScheduled : null;
    let hours = parameter?.hours ?? (input.variable ? null : scheduled);
    if (hours == null && parameter?.amount == null) { warnings.push(`${holiday.name} (${day}): vul de geplande uren of het berekende feestdagloon in; rooster ontbreekt of is variabel.`); continue; }
    hours = hours ?? 0;
    lines.push({ date: day, holidayDate: holiday.date, name: holiday.name, minutes: Math.round(hours * 60), gross: input.monthly ? 0 : Math.round(((parameter?.amount ?? hours * input.hourlyRate) + Number.EPSILON) * 100) / 100 });
  }
  return { lines, warnings, minutes: lines.reduce((n, l) => n + l.minutes, 0), gross: Math.round(lines.reduce((n, l) => n + l.gross, 0) * 100) / 100 };
}