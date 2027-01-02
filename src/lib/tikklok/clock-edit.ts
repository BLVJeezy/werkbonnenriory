/**
 * Uren invullen of verbeteren: Belgische klokuren naar een exact tijdstip, zonder te gokken.
 * Een uur dat door de zomertijd wegvalt wordt geweigerd; een uur dat twee keer voorkomt vraagt een keuze.
 */
import { z } from "zod";
import { brusselsDay, addDays } from "./overtime-rules";
import { clockTime, dayShort } from "./clock-checks";

export type Fold = "summer" | "winter";
export const FOLD_LABEL: Record<Fold, string> = { summer: "Eerste keer (zomertijd)", winter: "Tweede keer (wintertijd)" };
const WALL = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const wallOf = (ms: number) => WALL.format(new Date(ms));

/** Alle tijdstippen met dit Belgische klokuur: geen, één of twee (eerst zomer-, dan wintertijd). */
export function brusselsInstants(day: string, time: string): string[] {
  const base = Date.parse(`${day}T${time}:00Z`);
  if (!Number.isFinite(base)) return [];
  return [2, 1].map((offset) => base - offset * 3_600_000).filter((ms) => wallOf(ms) === `${day} ${time}`).map((ms) => new Date(ms).toISOString());
}
export const isAmbiguous = (day: string, time: string) => brusselsInstants(day, time).length === 2;
export const foldOf = (instant: string): Fold => (wallOf(Date.parse(instant) - 3_600_000) === wallOf(Date.parse(instant)) ? "winter" : "summer");

function instantOf(day: string, time: string, fold: Fold | undefined): string {
  const found = brusselsInstants(day, time);
  if (!found[0]) throw new Error("Dit uur bestaat niet op deze dag door de overgang naar zomertijd");
  if (!found[1]) return found[0];
  if (!fold) throw new Error(`${time} komt die nacht twee keer voor. Kies de eerste of de tweede keer.`);
  return fold === "summer" ? found[0] : found[1];
}

/** Een einduur dat niet na het startuur ligt, is de volgende dag. */
export const endsNextDay = (start: string, end: string) => end <= start;
export type Span = { day: string; start: string; end: string; nextDay?: boolean | undefined; startFold?: Fold | undefined; endFold?: Fold | undefined };
export const endDayOf = (v: Pick<Span, "day" | "start" | "end" | "nextDay">) => (v.nextDay ?? endsNextDay(v.start, v.end) ? addDays(v.day, 1) : v.day);

export function resolveSpan(v: Span): { clockIn: string; clockOut: string } {
  if (v.nextDay === undefined && v.start === v.end) throw new Error("Het start- en einduur zijn gelijk");
  const clockIn = instantOf(v.day, v.start, v.startFold), clockOut = instantOf(endDayOf(v), v.end, v.endFold);
  if (Date.parse(clockOut) <= Date.parse(clockIn)) throw new Error("Het einduur ligt niet na het startuur");
  if (Date.parse(clockOut) - Date.parse(clockIn) > 24 * 3_600_000) throw new Error("Een registratie mag maximaal 24 uur duren");
  return { clockIn, clockOut };
}
export const resolveStart = (v: Pick<Span, "day" | "start" | "startFold">) => instantOf(v.day, v.start, v.startFold);

export const daySchema = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s, "Ongeldige datum");
export const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Vul een geldig uur in");
export const foldSchema = z.enum(["summer", "winter"]).optional();

const stamp = z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Ongeldig tijdstip");
/** De registratie zoals de beheerder ze zag; is ze intussen gewijzigd, dan wordt er niets bewaard. */
const shown = z.object({ id: z.string().uuid(), clockIn: stamp, clockOut: stamp.nullable() });
const times = { day: daySchema, start: timeSchema, nextDay: z.boolean().optional(), startFold: foldSchema, endFold: foldSchema };
export const timeChangeSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), employeeId: z.string().uuid(), ...times, end: timeSchema }),
  z.object({ action: z.literal("change"), employeeId: z.string().uuid(), entry: shown, ...times, end: timeSchema.nullable() }),
  z.object({ action: z.literal("delete"), employeeId: z.string().uuid(), entry: shown }),
]);
export type TimeChange = z.output<typeof timeChangeSchema>;
export const reasonSchema = z.string().trim().min(3, "Vul een reden in").max(500);

/** Blijft een uur op de minuut gelijk, dan blijven ook de seconden van de echte registratie staan. */
const keep = (next: string, old: string | null | undefined) => (old && Math.floor(Date.parse(old) / 60_000) === Date.parse(next) / 60_000 ? old : next);

export function resolveChange(change: TimeChange): { clockIn: string | null; clockOut: string | null } {
  if (change.action === "delete") return { clockIn: null, clockOut: null };
  const old = change.action === "change" ? change.entry : null;
  if (change.end === null) return { clockIn: keep(resolveStart(change), old?.clockIn), clockOut: null };
  const { clockIn, clockOut } = resolveSpan({ ...change, end: change.end });
  return { clockIn: keep(clockIn, old?.clockIn), clockOut: keep(clockOut, old?.clockOut) };
}

/** Dag, uren en zomer-/wintertijd van een bestaande registratie, klaar om te verbeteren. */
export function formOf(entry: { clock_in: string; clock_out: string | null }) {
  const day = brusselsDay(entry.clock_in), start = clockTime(entry.clock_in), end = entry.clock_out ? clockTime(entry.clock_out) : "";
  return {
    day, start, end, nextDay: entry.clock_out ? brusselsDay(entry.clock_out) > day : undefined,
    startFold: isAmbiguous(day, start) ? foldOf(entry.clock_in) : undefined,
    endFold: entry.clock_out && isAmbiguous(brusselsDay(entry.clock_out), end) ? foldOf(entry.clock_out) : undefined,
  };
}

export const spanText = (clockIn: string, clockOut: string | null) => {
  const day = brusselsDay(clockIn), last = clockOut ? brusselsDay(clockOut) : day;
  return `${dayShort(day)} ${clockTime(clockIn)}${clockOut ? `–${last === day ? "" : `${dayShort(last)} `}${clockTime(clockOut)}` : ", nog open"}`;
};

const ERRORS: [string, string][] = [
  ["TK_WRITER_STANDALONE", "De oude tikklok is nog de enige klok. Pas registraties daar aan; ze komen mee met de overdracht. Er is niets gewijzigd."],
  ["TKE_OVERLAP", "Deze tijd overlapt met een andere registratie. Pas eerst die andere registratie aan. Er is niets gewijzigd."],
  ["TKE_CHANGED", "Deze registratie is intussen gewijzigd. Sluit dit venster en open ze opnieuw."],
  ["TKE_NOT_FOUND", "Registratie of medewerker niet gevonden."],
  ["TKE_SAME", "Er is nog niets gewijzigd."],
  ["TKE_ORDER", "Het einduur moet na het startuur liggen."],
  ["TKE_LONG", "Een registratie mag maximaal 24 uur duren."],
  ["TKE_FUTURE", "Deze uren liggen in de toekomst. Alleen tijd die voorbij is kan geregistreerd worden."],
  ["TKE_REASON", "Vul een reden in."],
  ["TK_ALREADY_IN", "Er staat al een open registratie voor deze persoon."],
  ["TKE_TARGET", "De open registratie is intussen uitgetikt, gewijzigd of verwijderd. Wijs de aanvraag af of pas de uren zelf aan."],
  ["TKE_DONE", "Aanvraag is al beoordeeld."],
  ["TKE_NOT_OPEN", "Deze registratie is intussen al uitgetikt."],
  ["TKE_PENDING", "Voor deze uren loopt al een aanvraag."],
  ["TKE_COVERED", "Deze uren staan al volledig geregistreerd."],
  ["TKL_BEFORE_START", "Deze dag ligt vóór je startdatum."],
  ["TKL_NOT_ACTIVE", "Geen actieve medewerker gevonden voor deze login."],
];
export const clockEditError = (error: { message?: string | null } | null | undefined, fallback: string) =>
  new Error(ERRORS.find(([code]) => error?.message?.includes(code))?.[1] ?? fallback);

export type TimeEffects = { paidMonths: string[]; savedMonths: string[]; mailedMonths: string[]; settledWeeks: string[] };
const MONTH = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("nl-BE", { month: "long", year: "numeric", timeZone: "UTC" });
const list = (items: string[]) => items.join(" en ");
/** `confirm` vraagt een uitdrukkelijk akkoord; `notes` zijn ter info. */
export function effectTexts(e: TimeEffects): { confirm: string[]; notes: string[] } {
  return {
    confirm: [
      ...(e.paidMonths.length ? [`Het loon van ${list(e.paidMonths.map(MONTH))} is al betaald. Dat bedrag blijft staan en wordt niet herrekend. Een verschil verreken je apart.`] : []),
      ...(e.settledWeeks.length ? [`In de week van ${list(e.settledWeeks.map(dayShort))} zijn al overuren uitbetaald of teruggenomen. Die afboeking blijft staan; het saldo kan wel wijzigen. Een verschil corrigeer je bij Overuren.`] : []),
    ],
    notes: [
      ...(e.savedMonths.length ? [`Voor ${list(e.savedMonths.map(MONTH))} is al een loonberekening bewaard. Die verandert niet vanzelf: bereken ze opnieuw bij Loon.`] : []),
      ...(e.mailedMonths.length ? [`Het uittreksel van ${list(e.mailedMonths.map(MONTH))} is al gemaild en wordt niet opnieuw verstuurd.`] : []),
    ],
  };
}
