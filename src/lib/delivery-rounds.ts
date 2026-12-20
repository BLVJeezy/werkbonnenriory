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
  contact_person: string | null;
  status: string;
  note: string | null;
  done_at: string | null;
  /** Plaats in de bewaarde volgorde; null zolang de beheerder geen volgorde opsloeg of het adres later is toegevoegd. */
  position: number | null;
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

export const DELIVERY_CONTACT_MAX = 120;

/** Contactpersoon op een klantregel: optionele vrije naam op één regel; leeg wist de naam. De database dwingt hetzelfde af. */
export function deliveryContactError(value: string): string | null {
  const name = value.trim();
  if (name.length > DELIVERY_CONTACT_MAX) return `De naam van de contactpersoon mag maximaal ${DELIVERY_CONTACT_MAX} tekens zijn.`;
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f-\u009f]/.test(name) ? "De naam van de contactpersoon moet op één regel staan." : null;
}

/** Vaste volgorde per postcode en straat, zodat adressen in dezelfde buurt bij elkaar staan. */
export function sortDeliveryStops<T extends DeliveryStop>(stops: readonly T[]): T[] {
  const key = (s: T) => [s.postal_code ?? "", s.street ?? "", (s.house_number ?? "").padStart(6, "0"), s.customer_name].join("|").toLowerCase();
  return [...stops].sort((a, b) => key(a).localeCompare(key(b), "nl") || a.id.localeCompare(b.id));
}
