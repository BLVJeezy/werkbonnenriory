import { formatAddress, type AddressParts } from "./address";

/** Rondbrenglijsten (bv. relatiegeschenken): één medewerker werkt een lijst klanten af. */
export type DeliveryStatus = "open" | "geleverd" | "mislukt";

export type DeliveryAssignee = { id: string; name: string; kind: "employee" | "admin" };

export function deliveryAssignment(person: DeliveryAssignee) {
  return { employee_id: person.kind === "employee" ? person.id : null, admin_user_id: person.kind === "admin" ? person.id : null };
}

export type DeliveryStop = AddressParts & {
  id: string;
  customer_name: string;
  status: string;
  note: string | null;
  done_at: string | null;
};

export const DELIVERY_STATUS_LABEL: Record<DeliveryStatus, string> = {
  open: "Nog te doen",
  geleverd: "Afgevinkt",
  mislukt: "Niet gelukt",
};

export const deliveryStatus = (value: string): DeliveryStatus =>
  value === "geleverd" || value === "mislukt" ? value : "open";

/** Navigatie naar het adres in Google Maps; null wanneer de klant geen adres heeft. */
export function deliveryRouteUrl(a: AddressParts): string | null {
  const address = formatAddress(a);
  return address ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}` : null;
}

export function deliveryProgress(stops: readonly { status: string }[]) {
  const count = (s: DeliveryStatus) => stops.filter((x) => deliveryStatus(x.status) === s).length;
  return { total: stops.length, open: count("open"), geleverd: count("geleverd"), mislukt: count("mislukt") };
}

/** Wat de knop mag doorsturen: bij "niet gelukt" is een opmerking verplicht, zoals de database ook afdwingt. */
export function deliveryReportError(status: DeliveryStatus, note: string): string | null {
  return status === "mislukt" && !note.trim() ? "Geef een opmerking waarom de aflevering niet gelukt is." : null;
}

/** Vaste volgorde per postcode en straat, zodat adressen in dezelfde buurt bij elkaar staan. */
export function sortDeliveryStops<T extends DeliveryStop>(stops: readonly T[]): T[] {
  const key = (s: T) => [s.postal_code ?? "", s.street ?? "", (s.house_number ?? "").padStart(6, "0"), s.customer_name].join("|").toLowerCase();
  return [...stops].sort((a, b) => key(a).localeCompare(key(b), "nl") || a.id.localeCompare(b.id));
}
