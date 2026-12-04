import type { CompanyRole, WorkOrderStatus } from "./api";

/** Weergaveregels van de bedrijvenomgeving. Ze bepalen alleen wat een scherm toont; de database beslist wat mag. */
export const ROLE_LABEL: Record<CompanyRole, string> = { owner: "Zaakvoerder", planner: "Planner", technician: "Uitvoerder" };
export const STATUS_LABEL: Record<WorkOrderStatus, string> = { gepland: "Gepland", bezig: "Bezig", afgewerkt: "Afgewerkt" };

export type PilotPage = "planning" | "mijn-werk" | "klanten" | "activiteiten" | "team" | "instellingen";
const PAGES: Record<CompanyRole, PilotPage[]> = {
  owner: ["planning", "mijn-werk", "klanten", "activiteiten", "team", "instellingen"],
  planner: ["planning", "mijn-werk", "klanten"],
  technician: ["mijn-werk"],
};
export const pagesFor = (role: CompanyRole): PilotPage[] => PAGES[role];
export const canOpen = (role: CompanyRole, page: PilotPage) => PAGES[role].includes(page);
export const PAGE_LABEL: Record<PilotPage, string> = {
  planning: "Planning", "mijn-werk": "Mijn werk", klanten: "Klanten", activiteiten: "Activiteiten", team: "Team", instellingen: "Instellingen",
};

/** Werkbonnummer zoals het bedrijf het ziet: eigen voorvoegsel en eigen reeks. */
export const workOrderLabel = (prefix: string, number: number) => `${prefix}-${String(number).padStart(4, "0")}`;

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (dayIso: string) => new Date(`${dayIso}T00:00:00Z`);

/** Vandaag in België, als JJJJ-MM-DD. */
export function brusselsToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(dayIso: string, days: number): string {
  const d = utc(dayIso);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

/** De zeven dagen (maandag t/m zondag) van de week waarin de dag valt. */
export function weekDays(dayIso: string): string[] {
  const offset = (utc(dayIso).getUTCDay() + 6) % 7;
  const monday = addDays(dayIso, -offset);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export const dayLabel = (dayIso: string) =>
  new Intl.DateTimeFormat("nl-BE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(utc(dayIso));

export const euro = (amount: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(amount);

/** Leest een bedrag met komma of punt; geeft null bij iets anders dan een niet-negatief getal. */
export function parseRate(text: string): number | null {
  const clean = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  return Number(clean);
}

export const addressLine = (c: { street: string; house_number: string; postal_code: string; city: string }) =>
  [[c.street, c.house_number].filter(Boolean).join(" "), [c.postal_code, c.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");
