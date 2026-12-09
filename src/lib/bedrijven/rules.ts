import type { CompanyRole, DeliveryNoteStatus, DocumentMode, ShopOrderStatus, WorkOrderStatus } from "./api";
import { moduleEnabled, type CompanyModule } from "./modules";

/** Weergaveregels van de bedrijvenomgeving. Ze bepalen alleen wat een scherm toont; de database beslist wat mag. */
export const ROLE_LABEL: Record<CompanyRole, string> = { owner: "Zaakvoerder", planner: "Planner", technician: "Uitvoerder" };
export const STATUS_LABEL: Record<WorkOrderStatus, string> = { gepland: "Gepland", bezig: "Bezig", afgewerkt: "Afgewerkt" };

export type PilotPage = "planning" | "mijn-werk" | "leverbonnen" | "bestellingen" | "klanten" | "activiteiten" | "team" | "instellingen";
const PAGES: Record<CompanyRole, PilotPage[]> = {
  owner: ["planning", "mijn-werk", "leverbonnen", "bestellingen", "klanten", "activiteiten", "team", "instellingen"],
  planner: ["planning", "mijn-werk", "leverbonnen", "klanten"],
  technician: ["mijn-werk"],
};
/** Welke onderdelen bij de documentkeuze van het bedrijf horen; de rest hangt alleen van de rol af. */
const WORK_ORDER_PAGES: PilotPage[] = ["planning", "mijn-werk", "activiteiten"];
export type CompanyDocuments = { document_mode: DocumentMode; shop_orders_enabled: boolean; modules_off?: unknown };
/** Onderdeel dat het platformbeheer kan uitschakelen; pagina's zonder onderdeel blijven altijd beschikbaar. */
const PAGE_MODULE: Partial<Record<PilotPage, CompanyModule>> = {
  planning: "werkbonnen", "mijn-werk": "werkbonnen", activiteiten: "werkbonnen", leverbonnen: "leverbonnen", bestellingen: "bestellingen",
};
/** Zonder opgave: een bedrijf dat alleen met werkbonnen werkt, zonder webshop (de standaard). */
const DEFAULT_DOCUMENTS: CompanyDocuments = { document_mode: "werkbonnen", shop_orders_enabled: false };
const inUse = (page: PilotPage, d: CompanyDocuments) =>
  PAGE_MODULE[page] && !moduleEnabled(d.modules_off, PAGE_MODULE[page]) ? false
    : page === "leverbonnen" ? d.document_mode !== "werkbonnen"
    : page === "bestellingen" ? d.shop_orders_enabled
    : WORK_ORDER_PAGES.includes(page) ? d.document_mode !== "leverbonnen" : true;
export const pagesFor = (role: CompanyRole, d: CompanyDocuments = DEFAULT_DOCUMENTS): PilotPage[] => PAGES[role].filter((page) => inUse(page, d));
export const canOpen = (role: CompanyRole, page: PilotPage, d: CompanyDocuments = DEFAULT_DOCUMENTS) => pagesFor(role, d).includes(page);
export const MODE_LABEL: Record<DocumentMode, string> = { werkbonnen: "Alleen werkbonnen", leverbonnen: "Alleen leverbonnen", beide: "Werkbonnen en leverbonnen" };
export const DELIVERY_STATUS_LABEL: Record<DeliveryNoteStatus, string> = { concept: "Concept", klaar: "Klaar voor levering", geleverd: "Geleverd" };
export const ORDER_STATUS_LABEL: Record<ShopOrderStatus, string> = {
  te_controleren: "Te controleren", concept_klaar: "Conceptfactuur klaar", elders_gefactureerd: "Al elders gefactureerd",
};
export const PAGE_LABEL: Record<PilotPage, string> = {
  planning: "Planning", "mijn-werk": "Mijn werk", leverbonnen: "Leverbonnen", bestellingen: "Bestellingen", klanten: "Klanten", activiteiten: "Activiteiten", team: "Team", instellingen: "Instellingen",
};

/** Werkbonnummer zoals het bedrijf het ziet: eigen voorvoegsel en eigen reeks. */
export const workOrderLabel = (prefix: string, number: number) => `${prefix}-${String(number).padStart(4, "0")}`;
/** Leverbonnummer: eigen voorvoegsel en eigen reeks, los van de werkbonnen. */
export const deliveryNoteLabel = workOrderLabel;

/** Leest een aantal met komma of punt; null bij iets anders dan een getal groter dan nul. */
export function parseQuantity(text: string): number | null {
  const clean = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,3})?$/.test(clean)) return null;
  const value = Number(clean);
  return value > 0 ? value : null;
}

/** Bedrag met munteenheid, exact zoals bewaard: geen afronding en geen omrekening. */
export function moneyText(amount: string | null, currency: string): string {
  if (amount === null) return "";
  const [whole = "0", decimals = ""] = amount.split(".");
  return `${whole},${decimals.padEnd(2, "0")} ${currency}`;
}

/** Leest geplakte tekst als één bestelling in het neutrale formaat; null wanneer het geen record is. */
export function parseOrderText(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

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
