/**
 * Controle van tikklokregistraties, zonder iets te wijzigen: overlap, niet afgesloten en ongeldige tijden.
 * Geldt voor iedereen, ook onderaannemers; er wordt nooit een rooster of een gemist moment verondersteld.
 * Dubbele tijd telt in `counted` maar één keer: de latere registratie telt pas vanaf waar de eerste stopt.
 */
import { brusselsMidnight } from "@/lib/employee-portal";
import { addDays, brusselsDay } from "@/lib/tikklok/overtime-rules";

export type ClockEntry = { id: string; clock_in: string; clock_out: string | null };
export type CorrectionTarget = "entry" | "requests" | "staff" | "overtime" | "incidents";
export type ReportWarning = {
  id: string;
  /** `check` = iets klopt niet en moet nagekeken worden; `note` = ter info, blokkeert de weekbeoordeling niet. */
  level: "check" | "note";
  code: string;
  /** Betrokken dagen (jjjj-mm-dd), oplopend. */
  days: string[];
  text: string;
  entryIds: string[];
  target: CorrectionTarget | null;
};
/** `from` = vanaf wanneer de registratie meetelt (later dan de intiktijd zodra een eerdere registratie ze overlapt). */
export type CountedEntry = { id: string; day: string; from: number; minutes: number; rawMinutes: number; slices: { day: string; minutes: number }[] };
/** Meldingen waarbij er te véél uren kunnen geteld zijn: hierop wordt niets teruggenomen, uitbetaald of als loon bewaard. */
export const SUSPECT_CODES: ReadonlySet<string> = new Set(["overlap", "long", "future"]);

/** Langer dan dit geldt een open registratie niet meer als "nu aan het werk". */
export const OPEN_LIMIT_HOURS = 12;
/** Zelfde bovengrens als bij handmatig toevoegen. */
const MAX_ENTRY_HOURS = 24;

const TIME = new Intl.DateTimeFormat("nl-BE", { timeZone: "Europe/Brussels", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const clockTime = (instant: string | number) => TIME.format(new Date(instant));
export const dayShort = (day: string) => day.split("-").reverse().join("/");
/** Uur, met de datum erbij zodra die van de startdag verschilt. */
const timeOn = (ms: number, day: string) => (brusselsDay(ms) === day ? clockTime(ms) : `${dayShort(brusselsDay(ms))} ${clockTime(ms)}`);

/** Verdeelt een periode over Belgische kalenderdagen; de stukken tellen samen exact op tot `total` minuten. */
export function sliceMinutes(start: number, end: number, total = Math.round((end - start) / 60_000)): { day: string; minutes: number }[] {
  const parts: { day: string; ms: number }[] = [];
  let day = brusselsDay(start);
  for (let from = start; from < end; day = addDays(day, 1)) {
    const until = Math.min(end, Date.parse(brusselsMidnight(addDays(day, 1))));
    if (until > from) parts.push({ day, ms: until - from });
    from = until;
  }
  const minutes = parts.map((p) => Math.floor(p.ms / 60_000));
  let rest = total - minutes.reduce((a, b) => a + b, 0);
  for (const { i } of parts.map((p, i) => ({ i, frac: p.ms % 60_000 })).sort((a, b) => b.frac - a.frac || a.i - b.i)) {
    if (rest <= 0) break;
    minutes[i] = (minutes[i] ?? 0) + 1;
    rest--;
  }
  return parts.map((p, i) => ({ day: p.day, minutes: minutes[i] ?? 0 }));
}

export function checkClock(entries: ClockEntry[], nowMs: number): { counted: CountedEntry[]; working: ClockEntry[]; warnings: ReportWarning[] } {
  const warnings: ReportWarning[] = [];
  const counted: CountedEntry[] = [];
  const working: ClockEntry[] = [];
  const closed: { entry: ClockEntry; start: number; end: number }[] = [];
  const open: { entry: ClockEntry; start: number }[] = [];
  const check = (code: string, days: string[], text: string, entryIds: string[]) =>
    warnings.push({ id: `${code}:${entryIds.join("+")}`, level: "check", code, days, text, entryIds, target: "entry" });

  for (const entry of [...entries].sort((a, b) => Date.parse(a.clock_in) - Date.parse(b.clock_in) || a.id.localeCompare(b.id))) {
    const start = Date.parse(entry.clock_in);
    if (!Number.isFinite(start)) { check("invalid", [], "Registratie zonder geldige begintijd.", [entry.id]); continue; }
    const day = brusselsDay(start);
    if (start > nowMs + 60_000) check("future", [day], `Begintijd ${clockTime(start)} ligt in de toekomst.`, [entry.id]);
    if (entry.clock_out == null) {
      open.push({ entry, start });
      const hours = (nowMs - start) / 3_600_000;
      if (hours > OPEN_LIMIT_HOURS) check("open", [day], `Niet uitgetikt: ingetikt om ${clockTime(start)}. Zonder eindtijd tellen deze uren niet mee.`, [entry.id]);
      else if (hours >= 0) working.push(entry);
      continue;
    }
    const end = Date.parse(entry.clock_out);
    if (!Number.isFinite(end) || end <= start) {
      check("invalid", [day], `Eindtijd ligt niet na de begintijd (${clockTime(start)} tot ${Number.isFinite(end) ? timeOn(end, day) : "onbekend"}). Deze registratie telt voor 0 minuten.`, [entry.id]);
      continue;
    }
    if (end - start > MAX_ENTRY_HOURS * 3_600_000) check("long", daysBetween(day, brusselsDay(end - 1)), `Registratie duurt langer dan ${MAX_ENTRY_HOURS} uur (${clockTime(start)} tot ${timeOn(end, day)}).`, [entry.id]);
    closed.push({ entry, start, end });
  }

  let cover: { entry: ClockEntry; start: number; end: number } | null = null;
  for (const item of closed) {
    const from: number = cover ? Math.max(item.start, cover.end) : item.start;
    if (cover && item.start < cover.end) {
      const until = Math.min(item.end, cover.end), day = brusselsDay(item.start);
      check("overlap", daysBetween(day, brusselsDay(until - 1)), `Overlapping: ${clockTime(cover.start)}–${timeOn(cover.end, day)} en ${clockTime(item.start)}–${timeOn(item.end, day)}. Dubbele tijd: ${clockTime(item.start)}–${timeOn(until, day)}.`, [cover.entry.id, item.entry.id]);
    }
    const minutes = item.end > from ? Math.round((item.end - from) / 60_000) : 0;
    counted.push({ id: item.entry.id, day: brusselsDay(item.start), from, minutes, rawMinutes: Math.round((item.end - item.start) / 60_000), slices: minutes > 0 ? sliceMinutes(from, item.end, minutes) : [] });
    if (!cover || item.end > cover.end) cover = item;
  }
  for (const [i, o] of open.entries()) {
    const day = brusselsDay(o.start);
    // Wie lang na een vergeten uittik opnieuw begint, overlapt niet: daar volstaat de melding "niet uitgetikt".
    for (const c of closed) if (c.end > o.start && c.start - o.start < OPEN_LIMIT_HOURS * 3_600_000) check("overlap", [...new Set([day, brusselsDay(c.start)])].sort(), `Overlapping: ${clockTime(c.start)}–${timeOn(c.end, brusselsDay(c.start))} valt samen met de open registratie van ${timeOn(o.start, brusselsDay(c.start))}.`, [o.entry.id, c.entry.id]);
    for (const other of open.slice(i + 1)) check("overlap", [...new Set([day, brusselsDay(other.start)])].sort(), `Twee open registraties tegelijk: ${clockTime(o.start)} en ${timeOn(other.start, day)}.`, [o.entry.id, other.entry.id]);
  }
  warnings.sort((a, b) => (a.days[0] ?? "").localeCompare(b.days[0] ?? "") || a.code.localeCompare(b.code));
  return { counted, working, warnings };
}

/**
 * Dezelfde registraties, maar met dubbele tijd maar één keer: een overlappende registratie begint pas waar de vorige
 * stopt en valt weg wanneer ze er volledig in zit. Zonder overlapping komt exact dezelfde lijst terug.
 */
export function countedOnce<T extends ClockEntry>(entries: T[]): T[] {
  const counted = new Map(checkClock(entries, Date.now()).counted.map((c) => [c.id, c]));
  return entries.flatMap((entry) => {
    const from = counted.get(entry.id)?.from;
    if (from == null || from <= Date.parse(entry.clock_in)) return [entry];
    return from < Date.parse(entry.clock_out ?? "") ? [{ ...entry, clock_in: new Date(from).toISOString() }] : [];
  });
}

export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to && days.length < 20_000; day = addDays(day, 1)) days.push(day);
  return days;
}
