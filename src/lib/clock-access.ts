import { z } from "zod";
import type { PortalError } from "./employee-portal";

/**
 * 'Mag in- en uittikken': an explicit owner decision per named employee, independent of crew,
 * Planning and Marketing. The database decides on every clock action; this file only holds the
 * shapes, Dutch wording and input checks shared by the owner screen and the employee screen.
 */
export type ClockAccessStatus = "allowed" | "expired" | "off";
export type ClockAccessRow = {
  employee_id: string; name: string; active: boolean; has_login: boolean; allowed: boolean; ends_on: string | null;
  status: ClockAccessStatus; decided: boolean; suggested: boolean; open_clock_in: string | null; last_clock_in: string | null;
};
export type ClockAccessEvent = { id: string; employee_id: string | null; action: string; ends_on: string | null; by_admin: boolean; detail: string | null; created_at: string };
export type ClockSettings = { clock_writer: "standalone" | "integrated"; kiosk_enforced: boolean; undecided: number; open_shifts: number };

export const WRITER_CONFIRMATION = "OUDE TIKKLOK GESTOPT";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => {
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}, "Ongeldige datum");

export const clockAccessInputSchema = z.discriminatedUnion("allowed", [
  z.object({ employeeId: z.string().uuid(), allowed: z.literal(true), endsOn: day.nullable(), note: z.string().trim().max(300).optional() }).strict(),
  z.object({
    employeeId: z.string().uuid(), allowed: z.literal(false), note: z.string().trim().max(300).optional(),
    openShift: z.enum(["keep", "close"]), closeAt: z.string().datetime({ offset: true }).nullable(),
  }).strict(),
]).superRefine((v, ctx) => {
  if (!v.allowed && v.openShift === "close" && (v.closeAt === null || (v.note ?? "").length === 0)) {
    ctx.addIssue({ code: "custom", message: "Geef het eindtijdstip en een reden om de open registratie af te sluiten" });
  }
});
export type ClockAccessInput = z.infer<typeof clockAccessInputSchema>;

export const kioskEnforcementSchema = z.object({ enabled: z.boolean(), undecided: z.number().int().min(0) }).strict();
export const clockWriterSchema = z.object({ writer: z.enum(["standalone", "integrated"]), confirmation: z.string().max(40) }).strict();

export const STATUS_LABEL: Record<ClockAccessStatus, string> = { allowed: "Mag tikken", expired: "Verlopen", off: "Mag niet tikken" };

export const EVENT_LABEL: Record<string, string> = {
  granted: "Toegestaan",
  revoked: "Ingetrokken",
  auto_revoked: "Automatisch ingetrokken",
  shift_closed: "Open registratie afgesloten door de beheerder",
  shift_kept_open: "Open registratie laten staan",
  clock_out_after_end: "Uitgetikt na intrekken of verlopen",
  kiosk_enforced: "PIN-tikklok controleert voortaan 'Mag in- en uittikken'",
  kiosk_released: "PIN-tikklok controleert niet meer",
  writer_integrated: "Werkbonnen is de tikklok geworden",
  writer_standalone: "De losse tikklok is opnieuw de tikklok",
};

export const CLOCK_ACCESS_NOT_READY = "'Mag in- en uittikken' is nog niet geactiveerd in de database. Er is niets gewijzigd.";

export function clockAccessErrorMessage(error: PortalError): string {
  const raw = error?.message ?? "";
  if (raw.includes("TKC_NOT_ACTIVE")) return "Deze medewerker is niet actief";
  if (raw.includes("TKC_NOT_FOUND")) return "Medewerker niet gevonden";
  if (raw.includes("TKC_END_PAST")) return "De einddag ligt in het verleden";
  if (raw.includes("TKC_OPEN_SHIFT_CHOICE")) return "Kies wat er met een open registratie gebeurt";
  if (raw.includes("TKC_CLOSE_TIME")) return "Het eindtijdstip moet na het intikken en niet in de toekomst liggen";
  if (raw.includes("TKC_REASON_REQUIRED")) return "Geef een reden om de open registratie af te sluiten";
  if (raw.includes("TK_MULTIPLE_OPEN")) return "Er staan meerdere registraties open. Kijk ze eerst na in het urenoverzicht.";
  if (raw.includes("TKC_REVIEW_REQUIRED")) return "Beslis eerst voor elke bestaande tikker of die mag tikken";
  if (raw.includes("TKC_PREFLIGHT") || raw.includes("TKC_USE_CUTOVER")) return "Overschakelen kan nog niet: de controle onder Tikklok → Overdracht is niet volledig groen. Er is niets gewijzigd.";
  if (raw.includes("TKC_CONFIRM_REQUIRED")) return `Typ letterlijk "${WRITER_CONFIRMATION}" om over te schakelen`;
  if ((error?.code ?? "") === "42501" || /beheerder/i.test(raw)) return "Alleen de beheerder kan dit doen";
  return "Opslaan mislukt. Er is niets gewijzigd.";
}

/** Inclusive end day in words, as shown to the owner and to the employee. */
export function endDayText(endsOn: string | null): string {
  if (!endsOn) return "tot je het intrekt";
  const d = new Date(`${endsOn}T12:00:00Z`).toLocaleDateString("nl-BE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return `tot en met ${d} (die dag telt volledig mee, Belgische tijd)`;
}

export type MyClockState = { checked: boolean; allowed: boolean; canClockOut: boolean; writer: "standalone" | "integrated" | null; endsOn: string | null };

/**
 * What the employee's own screen may offer. `checked` false means the database part is not
 * installed: nothing is offered (fail-closed), whatever the older functions would still allow.
 */
export function myClockButton(state: MyClockState, clockedIn: boolean): { action: "in" | "out" | null; reason: string | null } {
  if (!state.checked) return { action: null, reason: "Tikken met je eigen login is nog niet geactiveerd." };
  if (state.writer !== "integrated") return { action: null, reason: "Tikken gebeurt voorlopig nog op de tikklok in het bedrijf." };
  if (clockedIn) return state.canClockOut ? { action: "out", reason: state.allowed ? null : "Je kunt nog uittikken. Daarna kun je niet meer intikken met je eigen login." } : { action: null, reason: null };
  if (!state.allowed) return { action: null, reason: "In- en uittikken staat voor jou niet aan. Vraag het aan de beheerder." };
  return { action: "in", reason: null };
}
