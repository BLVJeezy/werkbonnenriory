import { z } from "zod";

/** Private bucket of the personnel files; never public, downloads only through short signed links. */
export const EMPLOYEE_DOCUMENT_BUCKET = "tikklok-documents";
/** Lifetime of a download link for an employee, in seconds. */
export const EMPLOYEE_DOWNLOAD_SECONDS = 60;

export const clockActionSchema = z.object({ action: z.enum(["in", "out"]) });
export const documentIdSchema = z.object({ documentId: z.string().uuid() });

const MAX_WINDOW_MS = 400 * 24 * 60 * 60 * 1000;
export const hoursWindowSchema = z
  .object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) })
  .refine((w) => new Date(w.to).getTime() > new Date(w.from).getTime(), "Einde moet na begin liggen")
  .refine((w) => new Date(w.to).getTime() - new Date(w.from).getTime() <= MAX_WINDOW_MS, "Periode is te lang");

export type PortalError = { message?: string | null; code?: string | null } | null | undefined;

/** True while the portal's database part is not installed yet (code published before the release step). */
export function isMissingPortalFunction(error: PortalError): boolean {
  if (!error) return false;
  if (error.code === "PGRST202" || error.code === "42883" || error.code === "PGRST205" || error.code === "42P01") return true;
  return /could not find the (function|table)|function .* does not exist/i.test(error.message ?? "");
}

export const PORTAL_NOT_READY = "Het medewerkersportaal is nog niet geactiveerd. Vraag het aan de beheerder.";

/** Dutch message for a clock refusal raised by the database. */
export function clockErrorMessage(error: PortalError, name?: string): string {
  const raw = error?.message ?? "";
  const who = name?.trim() || "Je";
  if (isMissingPortalFunction(error)) return PORTAL_NOT_READY;
  if (raw.includes("TK_CLOCK_NOT_ALLOWED")) return name ? `In- en uittikken staat voor ${who} niet aan. Vraag het aan de beheerder.` : "In- en uittikken staat voor jou niet aan. Vraag het aan de beheerder.";
  if (raw.includes("TK_WRITER_STANDALONE")) return "Tikken gebeurt voorlopig nog op de tikklok in het bedrijf.";
  if (raw.includes("TK_ALREADY_IN")) return name ? `${who} is al ingetikt` : "Je bent al ingetikt";
  if (raw.includes("TK_NOT_IN")) return name ? `${who} is niet ingetikt` : "Je bent niet ingetikt";
  if (raw.includes("TK_NO_EMPLOYEE") || raw.includes("TK_NOT_ACTIVE")) return "Geen actieve medewerker gevonden voor deze login";
  if (raw.includes("TK_MULTIPLE_OPEN")) return "Er zijn meerdere open klokregistraties. Vraag de beheerder dit na te kijken.";
  if (raw.includes("TK_INVALID_ACTION")) return "Ongeldige actie";
  return "Tikken mislukt. Probeer opnieuw.";
}

export type HoursEntry = { id: string; clock_in: string; clock_out: string | null };
export type DayHours = { day: string; ms: number; entries: (HoursEntry & { ms: number; open: boolean })[] };

const dayKey = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" });

/** Groups clock entries per Brussels calendar day (by clock-in); an open entry counts up to now. */
export function summarizeHours(entries: HoursEntry[], nowMs: number): { totalMs: number; days: DayHours[] } {
  const days = new Map<string, DayHours>();
  let totalMs = 0;
  for (const entry of [...entries].sort((a, b) => b.clock_in.localeCompare(a.clock_in))) {
    const start = new Date(entry.clock_in).getTime();
    const end = entry.clock_out ? new Date(entry.clock_out).getTime() : nowMs;
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const ms = Math.max(0, end - start);
    const key = dayKey(entry.clock_in);
    const day = days.get(key) ?? { day: key, ms: 0, entries: [] };
    day.ms += ms;
    day.entries.push({ ...entry, ms, open: entry.clock_out === null });
    days.set(key, day);
    totalMs += ms;
  }
  return { totalMs, days: [...days.values()] };
}

export function formatWorked(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h === 0 ? `${m} min` : `${h} u ${String(m).padStart(2, "0")}`;
}

/** Midnight in Brussels, independent of the employee's device timezone (including DST). */
export const brusselsMidnight = (day: string): string => brusselsInstant(day, "00:00");

/** Belgian wall-clock time as an instant; a time that is skipped when summer time starts is refused. */
export function brusselsInstant(day: string, time: string): string {
  const base = new Date(`${day}T${time}:00Z`).getTime();
  if (!Number.isFinite(base)) throw new Error("Ongeldige dag");
  let instant = base;
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  for (let pass = 0; pass < 3; pass++) {
    const parts = Object.fromEntries(formatter.formatToParts(new Date(instant)).map(p => [p.type, p.value]));
    const wall = Date.UTC(Number(parts["year"]), Number(parts["month"]) - 1, Number(parts["day"]), Number(parts["hour"]), Number(parts["minute"]), Number(parts["second"]));
    instant += base - wall;
  }
  const shown = new Date(instant).toLocaleString("sv-SE", { timeZone: "Europe/Brussels" }).slice(0, 16);
  if (shown !== `${day} ${time}`) throw new Error("Dit uur bestaat niet op deze dag door de overgang naar zomertijd");
  return new Date(instant).toISOString();
}

export function currentPortalMonth(now = new Date()): string {
  return dayKey(now.toISOString()).slice(0, 7);
}

export function monthWindow(monthKey: string): { from: string; to: string } {
  const [y, m] = monthKey.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12 || !/^\d{4}-\d{2}$/.test(monthKey)) throw new Error("Ongeldige maand");
  return { from: brusselsMidnight(`${monthKey}-01`), to: brusselsMidnight(`${shiftMonth(monthKey, 1)}-01`) };
}

export function currentPortalWeek(now = new Date()): { from: string; to: string } {
  const day = dayKey(now.toISOString());
  const noon = new Date(`${day}T12:00:00Z`);
  noon.setUTCDate(noon.getUTCDate() - (noon.getUTCDay() + 6) % 7);
  const from = brusselsMidnight(noon.toISOString().slice(0, 10));
  noon.setUTCDate(noon.getUTCDate() + 7);
  return { from, to: brusselsMidnight(noon.toISOString().slice(0, 10)) };
}

export function shiftMonth(monthKey: string, delta: number): string {
  const [y, m] = monthKey.split("-").map(Number);
  const d = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

export type PortalIdentity = {
  role: "admin" | "technician" | "marketing" | "customer" | null;
  /** Signed in with a personal login that is linked to an active employee. */
  isEmployee: boolean;
  /** The admin switched marketing on for this employee. */
  marketing: boolean;
  /** Number of crews the admin approved for this employee. */
  crewCount: number;
  /** The employee holds a planning grant that is valid right now (decided by the database). */
  planning?: boolean;
};

/** Which parts of the app a signed-in person gets to see in the menu. Deny by default. */
export function portalSections(me: PortalIdentity) {
  const employee = me.role === "technician" && me.isEmployee;
  return {
    /** Mijn werk, Mijn uren, Mijn dossier. */
    personal: employee,
    /** Tasks of the active crew: a crew login always, an employee only with an approved crew. */
    tasks: me.role === "admin" || (me.role === "technician" && (!me.isEmployee || me.crewCount > 0)),
    /** Marketing pages next to the personal ones. */
    marketing: employee && me.marketing,
    /** Temporary planning page; only an active employee with a currently valid grant. */
    planning: employee && !!me.planning,
  };
}

export const CONTRACT_STATUS_LABEL: Record<string, string> = {
  awaiting_signature: "Wacht op ondertekening",
  signed: "Ondertekend",
};

/** UX gate only; every data action remains independently protected on the server/database. */
type PortalSections = ReturnType<typeof portalSections>;
export function employeePathAllowed(path: string, sections: Omit<PortalSections, "planning"> & { planning?: boolean }, showSigned: boolean): boolean {
  if (!sections.personal) return true; // Preserve other account types' existing navigation.
  if (["/mijn-werk", "/mijn-uren", "/mijn-kalender", "/mijn-documenten", "/rondbrengen", "/meldingen", "/handleiding", "/dashboard"].includes(path)) return true;
  if (sections.tasks && (path === "/kalender" || path.startsWith("/werkbonnen/"))) return true;
  if (sections.tasks && showSigned && path === "/afgewerkte-werkbonnen") return true;
  if (sections.planning && path === "/planning") return true;
  return sections.marketing && ["/nieuwsbrieven", "/fotos", "/klanten"].some(p => path === p || path.startsWith(`${p}/`));
}

/** Platte tekstkopie van een contract; geen ondertekend pdf-document. */
export function contractTextFile(c: { id: string; job_title: string | null; body: string; employer_signed_at: string | null; employer_signed_name: string | null; employee_signed_at: string | null; employee_signed_name: string | null }) {
  return {
    filename: `arbeidsovereenkomst-${c.id}.txt`,
    text: [c.job_title ?? "Arbeidsovereenkomst", c.body,
      c.employer_signed_at ? `Werkgever: ${c.employer_signed_name ?? ""} — ${c.employer_signed_at}` : "Nog niet ondertekend door werkgever",
      c.employee_signed_at ? `Medewerker: ${c.employee_signed_name ?? ""} — ${c.employee_signed_at}` : "Nog niet ondertekend door medewerker",
    ].join("\n\n"),
  };
}
