import { z } from "zod";
import type { ReportWarning } from "./clock-checks";

/** Regels en teksten voor verlofaanvragen en ziektebriefjes, gedeeld door de tikklok, de persoonlijke login en het beheer. */
export const LEAVE_LABEL: Record<string, string> = { vacation: "Vakantie", overtime_recovery: "Recuperatie overuren", unpaid: "Onbetaald verlof", sick: "Ziekte" };
export const LEAVE_STATUS: Record<string, string> = { pending: "In behandeling", approved: "Goedgekeurd", rejected: "Afgewezen" };
export const MAX_SICK_NOTE_BYTES = 8 * 1024 * 1024;

const realDay = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T12:00:00Z`)) && new Date(`${s}T12:00:00Z`).toISOString().slice(0, 10) === s, "Ongeldige datum");
const period = { id: z.string().uuid(), startsOn: realDay, endsOn: realDay };
const ordered = (v: { startsOn: string; endsOn: string }) => v.endsOn >= v.startsOn;
const ORDER = "De einddatum ligt vóór de begindatum";

export const leaveInputSchema = z.object({
  ...period, requestType: z.enum(["vacation", "overtime_recovery", "unpaid"]),
  hours: z.union([z.number(), z.string()]).nullish().transform((v) => (v == null || v === "" ? null : Math.round(Number(String(v).replace(",", ".")) * 100) / 100)),
  note: z.string().trim().max(500).default(""),
}).refine(ordered, ORDER).refine((v) => v.requestType !== "overtime_recovery" || (v.hours != null && v.hours > 0 && v.hours <= 200), "Geef het aantal uren recuperatie in (maximaal 200)");
export type LeaveInput = z.output<typeof leaveInputSchema>;

export const sickNoteSchema = z.object({
  ...period, fileName: z.string().trim().min(1).max(200),
  contentBase64: z.string().min(1, "Kies eerst een bestand").max(Math.ceil(MAX_SICK_NOTE_BYTES / 3) * 4 + 4, "Bestand is groter dan 8 MB").regex(/^[A-Za-z0-9+/]+={0,2}$/, "Bestand kon niet worden gelezen"),
}).refine(ordered, ORDER);
export type SickNoteInput = z.output<typeof sickNoteSchema>;

/** Ziek melden zonder briefje; de opmerking is vrij en vraagt nooit naar een reden of diagnose. */
export const sickReportSchema = z.object({ ...period, note: z.string().trim().max(500).default("") }).refine(ordered, ORDER);
export type SickReportInput = z.output<typeof sickReportSchema>;
/** `stored`: er is iets nieuws vastgelegd; `extended`: een lopende melding is langer geworden. `from`/`to` is de periode van het hele dossier. */
export type SickResult = { id: string | null; status: string; stored: boolean; extended: boolean; from: string; to: string; conflicts?: LeaveConflicts };

const ERRORS: Record<string, string> = {
  TKL_NOT_ACTIVE: "Geen actieve medewerker gevonden voor deze login",
  TKL_CONTRACTOR: "Dit onderdeel is er enkel voor vaste medewerkers, niet voor onderaanneming.",
  TKL_DATES: "Controleer de datums: de periode mag hoogstens een jaar zijn",
  TKL_BEFORE_START: "Deze periode begint vóór je startdatum",
  TKL_CONFLICT: "Deze aanvraag bestaat al met andere gegevens. Vernieuw de pagina.",
  TKL_OVERLAP: "Je hebt in deze periode al een aanvraag of afwezigheid staan",
  TKL_HOURS: "Geef het aantal uren recuperatie in (maximaal 200)",
  TKL_BALANCE: "Je hebt niet genoeg overuren openstaan voor deze aanvraag, samen met je aanvragen in behandeling",
  TKL_NOT_FOUND: "Aanvraag niet gevonden",
  TKL_SELF: "Je kunt je eigen aanvraag niet beoordelen. Laat een andere beheerder dit doen.",
  TKL_DONE: "Aanvraag is al beoordeeld",
};
export function leaveError(error: { message?: string | null } | null | undefined, fallback: string): Error {
  const code = /TKL_[A-Z_]+/.exec(error?.message ?? "")?.[0];
  return new Error((code && ERRORS[code]) ?? fallback);
}

export type LeaveConflicts = { workedDays: string[]; paidMonths: string[]; absences: { type: string; from: string; to: string }[] };
const nl = (day: string) => day.split("-").reverse().join("/");
const ABSENCE: Record<string, string> = { vacation: "verlof", unpaid: "onbetaald verlof", sick: "ziekte" };
/** Wat de beheerder moet weten voor hij goedkeurt; leeg als er niets botst. */
export function conflictTexts(c: LeaveConflicts, sick: boolean): string[] {
  return [
    ...(c.workedDays.length ? [`Op ${c.workedDays.map(nl).join(", ")} staan ook gewerkte uren.${sick ? " Op een ziektedag worden geen uren gevraagd: die gewerkte uren tellen dan volledig als overuren." : ""} Kijk eerst na of de datums en de registratie kloppen.`] : []),
    ...(c.paidMonths.length ? [`Het loon van ${c.paidMonths.map((m) => m.split("-").reverse().join("/")).join(", ")} is al betaald en wijzigt niet. Verwerk een eventueel verschil zelf met het sociaal secretariaat.`] : []),
    ...c.absences.map((a) => `Er staat al goedgekeurd ${ABSENCE[a.type] ?? "verlof"} van ${nl(a.from)} t/m ${nl(a.to)}. Dat blijft staan; pas het zelf aan als het niet meer klopt.`),
  ];
}

/** Waarom een medewerker zijn saldo nog als voorlopig ziet, in gewone taal en zonder beheerdersinstructies. */
const REASON: Record<string, string> = {
  overlap: "Registraties overlappen; dubbele tijd telt één keer", open: "Er is niet uitgetikt", invalid: "Een registratie heeft een ongeldige tijd",
  long: "Een registratie is langer dan 24 uur", future: "Een registratie ligt in de toekomst", correction: "Een urenaanvraag wacht op beoordeling",
  pending: "Een afwezigheid wacht op beoordeling", "sick-report": "Een ziekmelding wacht op verwerking", "opening-balance": "Een vroegere afboeking wordt nog nagekeken",
  "no-schedule": "Je uurrooster is nog niet volledig ingevuld", "schedule-unknown": "Je uurrooster is nog niet volledig ingevuld", "schedule-split": "Je uurrooster is nog niet volledig ingevuld",
  "contract-balance": "Je contract en je uurrooster worden nog op elkaar afgestemd",
};
export function provisionalReasons(warnings: Pick<ReportWarning, "code" | "days">[]): { text: string; days: string[] }[] {
  const byText = new Map<string, Set<string>>();
  for (const w of warnings) {
    const text = REASON[w.code] ?? "Je werkgever kijkt je gegevens nog na";
    const days = byText.get(text) ?? new Set<string>();
    w.days.forEach((d) => days.add(d));
    byText.set(text, days);
  }
  return [...byText].map(([text, days]) => ({ text, days: [...days].sort() }));
}

type NoteLink = { file_sha256: string; created_at: string };
/** Belgische dag waarop het laatste nieuwe briefje na de loonbetaling binnenkwam. Een bestand dat er toen al was, telt niet als nieuw. */
export function lateNoteDate(notes: NoteLink[], allOfEmployee: NoteLink[], paidAt: string): string | null {
  const paid = Date.parse(paidAt);
  const known = new Set(allOfEmployee.filter((n) => Date.parse(n.created_at) <= paid).map((n) => n.file_sha256));
  const fresh = notes.filter((n) => Date.parse(n.created_at) > paid && !known.has(n.file_sha256)).map((n) => Date.parse(n.created_at));
  return fresh.length ? new Date(Math.max(...fresh)).toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" }) : null;
}
