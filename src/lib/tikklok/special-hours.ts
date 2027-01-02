import { brusselsDay } from "./overtime-rules";
import { belgianHolidays } from "./paid-holidays";

const BRUSSELS_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Brussels",
  weekday: "short",
  hour: "2-digit",
  hourCycle: "h23",
});

/**
 * Beslissing van de eigenaar (2 januari 2027): bij onderaannemers telt ook maandag tot vrijdag van 0u tot 6u, en elk uur dat
 * gewerkt is op een wettelijke feestdag, aan het bestaande nacht- en weekendtarief, voor tijd gewerkt vanaf deze dag. Wat vroeger gewerkt is, houdt de indeling van toen,
 * ook wanneer het later verbeterd wordt. Werknemers houden altijd de grens van 18u. Een vrije feestdag levert nooit uren op.
 */
export const CONTRACTOR_RATE_SINCE = "2027-01-02";
/** Belgische middernacht van die dag. */
const CONTRACTOR_RATE_MS = Date.parse("2027-01-01T23:00:00Z");

const holidays = new Map<number, Set<string>>();
/** Belgische kalenderdag waarop gewerkte tijd van een onderaannemer als feestdag aan het hogere tarief telt; nooit een vervangingsdag. */
export function isContractorHoliday(day: string) {
  if (day < CONTRACTOR_RATE_SINCE) return false;
  const year = Number(day.slice(0, 4));
  if (!holidays.has(year)) holidays.set(year, new Set(belgianHolidays(year).map((h) => h.date)));
  return holidays.get(year)!.has(day);
}

function isSpecialInstant(date: Date, contractor: boolean) {
  const parts = BRUSSELS_PARTS.formatToParts(date);
  const weekday = parts.find((part) => part.type === "weekday")?.value;
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  return weekday === "Sat" || weekday === "Sun" || hour >= 18 || (contractor && hour < 6 && date.getTime() >= CONTRACTOR_RATE_MS);
}

/** Werknemers: weekdagen vanaf 18u en het hele weekend apart. */
export const splitWorkedMinutes = (clockIn: string, clockOut: string | null) => split(clockIn, clockOut, false);
/** Onderaannemers: hetzelfde, met sinds `CONTRACTOR_RATE_SINCE` ook weekdagen van 0u tot 6u en feestdagen; `holidayMinutes` zit al in `specialMinutes`. */
export const splitContractorMinutes = (clockIn: string, clockOut: string | null) => split(clockIn, clockOut, true);

function split(clockIn: string, clockOut: string | null, contractor: boolean) {
  if (!clockOut) return { totalMinutes: null, dayMinutes: null, specialMinutes: null, holidayMinutes: null };
  const start = new Date(clockIn).getTime();
  const end = new Date(clockOut).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { totalMinutes: 0, dayMinutes: 0, specialMinutes: 0, holidayMinutes: 0 };
  }

  const totalMinutes = Math.round((end - start) / 60_000);
  let specialMilliseconds = 0, holidayMilliseconds = 0;
  for (let cursor = start; cursor < end; cursor += 60_000) {
    const segmentEnd = Math.min(cursor + 60_000, end);
    const midpoint = new Date(cursor + (segmentEnd - cursor) / 2);
    const holiday = contractor && isContractorHoliday(brusselsDay(midpoint.getTime()));
    // Feestdag, weekend en nacht stapelen niet: een minuut telt hoogstens één keer aan het hogere tarief.
    if (holiday || isSpecialInstant(midpoint, contractor)) specialMilliseconds += segmentEnd - cursor;
    if (holiday) holidayMilliseconds += segmentEnd - cursor;
  }
  const specialMinutes = Math.min(totalMinutes, Math.round(specialMilliseconds / 60_000));
  return { totalMinutes, dayMinutes: totalMinutes - specialMinutes, specialMinutes, holidayMinutes: Math.min(specialMinutes, Math.round(holidayMilliseconds / 60_000)) };
}