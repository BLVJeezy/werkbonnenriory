import { z } from "zod";
import { isMissingPortalFunction, type PortalError } from "./employee-portal";

/**
 * Extra roles the admin can give one employee for a limited period. This list is the whole
 * catalogue: a role that is not in here cannot be granted, and none of them is an admin or HR role.
 * Marketing is not in this list: it stays the permanent opt-in on the employee's login.
 */
export const ENTITLEMENT_ROLES = {
  planning: {
    label: "Planning",
    summary: "Bestaande taken verplaatsen naar een andere dag, een ander tijdsvak of een andere ploeg.",
    can: ["De planning bekijken (klant, adres, omschrijving, dag en ploeg)", "Bestaande taken inplannen, verplaatsen en aan een andere ploeg geven"],
    cannot: ["Taken aanmaken of verwijderen", "Prijzen, facturen of kosten zien of wijzigen", "Personeelsgegevens, instellingen, logins of rechten beheren", "Documenten delen of rollen toekennen"],
  },
} as const;

export type EntitlementRole = keyof typeof ENTITLEMENT_ROLES;
export const ENTITLEMENT_ROLE_KEYS = Object.keys(ENTITLEMENT_ROLES) as [EntitlementRole, ...EntitlementRole[]];
export const isEntitlementRole = (role: string): role is EntitlementRole => Object.hasOwn(ENTITLEMENT_ROLES, role);

export type GrantStatus = "scheduled" | "active" | "expired" | "revoked";
export const GRANT_STATUS_LABEL: Record<GrantStatus, string> = {
  scheduled: "Gepland",
  active: "Actief",
  expired: "Verlopen",
  revoked: "Ingetrokken",
};

export type RoleGrant = {
  id: string; employee_id: string; role: string; starts_on: string; ends_on: string; status: GrantStatus;
  granted_at: string; revoked_at: string | null; revoke_reason: string | null;
};
export type RoleEvent = {
  id: string; grant_id: string; role: string; action: "granted" | "revoked" | "auto_revoked";
  starts_on: string; ends_on: string; by_admin: boolean; detail: string | null; created_at: string;
};
export type PlanningMove = {
  id: string; work_order_id: string; customer_name: string | null; created_at: string;
  before: PlanningSnapshot; after: PlanningSnapshot; before_crew: string | null; after_crew: string | null;
};
export type PlanningSnapshot = { scheduled_date: string | null; scheduled_from: string | null; scheduled_until: string | null; technician_id: string | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isRealDay = (value: string) => DAY.test(value) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
const daySchema = z.string().refine(isRealDay, "Ongeldige datum");
const dayNumber = (day: string) => Math.round(new Date(`${day}T12:00:00Z`).getTime() / 86_400_000);

/** Today's calendar day in Brussels, whatever the device's timezone. */
export function brusselsDay(now: Date = new Date()): string {
  return now.toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" });
}

export function shiftDay(day: string, delta: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

export const MAX_GRANT_DAYS = 366;

export const grantInputSchema = z
  .object({ employeeId: z.string().uuid(), role: z.enum(ENTITLEMENT_ROLE_KEYS), startsOn: daySchema, endsOn: daySchema })
  .strict()
  .refine((g) => g.endsOn >= g.startsOn, "De einddatum mag niet vóór de begindatum liggen")
  .refine((g) => dayNumber(g.endsOn) - dayNumber(g.startsOn) <= MAX_GRANT_DAYS, "Een tijdelijke rol duurt hoogstens één jaar");

/** What the admin form may submit; the database checks all of it again with its own clock. */
export function grantPeriodProblem(startsOn: string, endsOn: string, today: string): string | null {
  if (!isRealDay(startsOn) || !isRealDay(endsOn)) return "Kies een begin- en einddatum";
  if (endsOn < startsOn) return "De einddatum mag niet vóór de begindatum liggen";
  if (endsOn < today) return "De einddatum ligt in het verleden";
  if (dayNumber(endsOn) - dayNumber(startsOn) > MAX_GRANT_DAYS) return "Een tijdelijke rol duurt hoogstens één jaar";
  return null;
}

/** Display-only mirror of the database rule `tk_grant_status`; the server never trusts it. */
export function grantStatusAt(grant: { starts_on: string; ends_on: string; revoked_at: string | null }, now: Date): GrantStatus {
  if (grant.revoked_at) return "revoked";
  const today = brusselsDay(now);
  if (today < grant.starts_on) return "scheduled";
  if (today > grant.ends_on) return "expired";
  return "active";
}

const longDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
export const shortDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("nl-BE", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "van … tot en met …": the end day is always shown as included. */
export function formatGrantPeriod(startsOn: string, endsOn: string): string {
  return startsOn === endsOn ? `alleen op ${longDay(startsOn)}` : `van ${longDay(startsOn)} tot en met ${longDay(endsOn)}`;
}
export const END_DAY_NOTE = "De einddag telt volledig mee: de rol stopt die dag om middernacht, Belgische tijd.";

export const ROLE_GRANTS_NOT_READY = "Tijdelijke rollen zijn nog niet geactiveerd in de database.";

export function grantErrorMessage(error: PortalError): string {
  const raw = error?.message ?? "";
  if (isMissingPortalFunction(error)) return ROLE_GRANTS_NOT_READY;
  if (raw.includes("Alleen de beheerder")) return "Alleen de beheerder kan rollen toekennen of intrekken";
  if (raw.includes("TKR_UNKNOWN_ROLE")) return "Deze rol bestaat niet";
  if (raw.includes("TKR_INVALID_PERIOD")) return "Kies een geldige begin- en einddatum";
  if (raw.includes("TKR_PERIOD_PAST")) return "De einddatum ligt in het verleden";
  if (raw.includes("TKR_PERIOD_TOO_LONG")) return "Een tijdelijke rol duurt hoogstens één jaar";
  if (raw.includes("TKR_NOT_ACTIVE")) return "Deze medewerker is niet actief";
  if (raw.includes("TKR_NO_LOGIN")) return "Deze medewerker heeft nog geen persoonlijke login";
  if (raw.includes("TKR_OVERLAP")) return "Er loopt of staat al een toekenning in deze periode. Trek die eerst in of kies andere dagen.";
  if (raw.includes("TKR_ALREADY_REVOKED")) return "Deze toekenning is al ingetrokken";
  if (raw.includes("TKR_ALREADY_EXPIRED")) return "Deze toekenning is al verlopen";
  if (raw.includes("TKR_NOT_FOUND")) return "Toekenning niet gevonden";
  return "Rol aanpassen mislukt. Probeer opnieuw.";
}

// ---------------------------------------------------------------------------
// Planning
// ---------------------------------------------------------------------------

/** The only fields a planner may send; the database repeats this allowlist. */
export const PLANNING_FIELDS = ["scheduled_date", "scheduled_from", "scheduled_until", "technician_id"] as const;
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Ongeldig uur");

export const planningMoveSchema = z
  .object({
    workOrderId: z.string().uuid(),
    patch: z
      .object({
        scheduled_date: daySchema.nullable().optional(),
        scheduled_from: timeSchema.nullable().optional(),
        scheduled_until: timeSchema.nullable().optional(),
        technician_id: z.string().uuid().optional(),
      })
      .strict()
      .refine((p) => Object.keys(p).length > 0, "Niets om te verplaatsen"),
  })
  .strict();
export type PlanningPatch = z.infer<typeof planningMoveSchema>["patch"];

export const MAX_PLANNING_WINDOW_DAYS = 62;
export const planningWindowSchema = z
  .object({ from: daySchema, to: daySchema })
  .strict()
  .refine((w) => w.to >= w.from && dayNumber(w.to) - dayNumber(w.from) <= MAX_PLANNING_WINDOW_DAYS, "Ongeldige periode");

/** Two weeks starting at `start`; the planner pages through it per week. */
export const planningWindow = (start: string) => ({ from: start, to: shiftDay(start, 13) });

export type PlanningCrew = { id: string; name: string; color: string | null };
export type PlanningLock = "closed" | "customer_appointment" | "external_crew";
export type PlanningTask = {
  id: string; number: number | null; customer_name: string; street: string | null; house_number: string | null; postal_code: string | null; city: string | null;
  description: string | null; scheduled_date: string | null; scheduled_from: string | null; scheduled_until: string | null; technician_id: string | null;
  status: string; urgent: boolean; first_customer: boolean; sort_order: number; lock_reason: PlanningLock | null;
  /** Ontvangst van de aanvraag; is die er niet, dan `created_at`, alleen bij een taak die hier aangemaakt is. */
  received_at: string | null; created_at: string | null;
};

export const PLANNING_LOCK_LABEL: Record<PlanningLock, string> = {
  closed: "Deze taak is afgesloten",
  customer_appointment: "Afspraak loopt via een uitnodiging aan de klant — alleen de beheerder kan ze verplaatsen",
  external_crew: "Taak van een zelfplannende onderaannemer — alleen de beheerder kan ze verplaatsen",
};

export const PLANNING_NOT_ALLOWED = "Je hebt op dit moment geen planningsrol. Vraag het aan de beheerder.";

export function planningErrorMessage(error: PortalError): string {
  const raw = error?.message ?? "";
  if (isMissingPortalFunction(error)) return ROLE_GRANTS_NOT_READY;
  if (raw.includes("TKP_NOT_ALLOWED")) return PLANNING_NOT_ALLOWED;
  if (raw.includes("TKP_FIELD_NOT_ALLOWED")) return "Je kunt alleen dag, tijdsvak en ploeg van een taak wijzigen";
  if (raw.includes("TKP_LOCKED_CUSTOMER_APPOINTMENT")) return PLANNING_LOCK_LABEL.customer_appointment;
  if (raw.includes("TKP_LOCKED_EXTERNAL_CREW")) return PLANNING_LOCK_LABEL.external_crew;
  if (raw.includes("TKP_LOCKED")) return "Deze taak kan niet meer verplaatst worden";
  if (raw.includes("TKP_DATE_PAST")) return "Kies vandaag of een latere dag";
  if (raw.includes("TKP_INVALID_TIME")) return "Het einduur moet na het beginuur liggen";
  if (raw.includes("TKP_INVALID_CREW")) return "Kies een bestaande ploeg";
  if (raw.includes("TKP_NOT_FOUND")) return "Taak niet gevonden";
  if (raw.includes("TKP_INVALID_WINDOW")) return "Ongeldige periode";
  return "Verplaatsen mislukt. Probeer opnieuw.";
}

export const hhmm = (time: string | null) => (time ? time.slice(0, 5) : "");
export function slotLabel(from: string | null, until: string | null): string {
  if (from && until) return `${hhmm(from)}–${hhmm(until)}`;
  if (from) return `vanaf ${hhmm(from)}`;
  if (until) return `tot ${hhmm(until)}`;
  return "";
}
export const taskPlace = (t: Pick<PlanningTask, "street" | "house_number" | "postal_code" | "city">) =>
  [[t.street, t.house_number].filter(Boolean).join(" "), [t.postal_code, t.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
