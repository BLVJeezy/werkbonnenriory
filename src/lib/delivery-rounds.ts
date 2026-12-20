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
  /** Het getoonde adres is een apart leveradres op deze regel, niet het oorspronkelijke adres van de lijst. */
  has_delivery_address?: boolean;
  /** Het adres is gewijzigd nadat de volgorde bewaard werd; de volgorde zelf is niet aangepast. */
  reorder_hint?: boolean;
};

/**
 * Eén regel uit de leesweergave delivery_stop_list: die geeft per klant alleen het adres waar geleverd wordt (leveradres als het
 * er is, anders het oorspronkelijke adres). Route, volgordevoorstel, scherm en afdruk rekenen dus allemaal met hetzelfde adres.
 */
export type DeliveryStopRow = {
  id: string | null; customer_name: string | null; contact_person: string | null; street: string | null; house_number: string | null;
  postal_code: string | null; city: string | null; has_delivery_address: boolean | null; status: string | null; note: string | null;
  done_at: string | null; position: number | null; reorder_hint: boolean | null;
};
export function deliveryStopFromRow(r: DeliveryStopRow): DeliveryStop | null {
  if (!r.id) return null;
  return {
    id: r.id, customer_name: r.customer_name ?? "", contact_person: r.contact_person, street: r.street, house_number: r.house_number,
    postal_code: r.postal_code, city: r.city, status: r.status ?? "open", note: r.note, done_at: r.done_at, position: r.position,
    has_delivery_address: r.has_delivery_address === true, reorder_hint: r.reorder_hint === true,
  };
}

export type DeliveryAddress = { street: string; house_number: string; postal_code: string; city: string };
export const DELIVERY_ADDRESS_MAX = { street: 120, house_number: 20, city: 80 } as const;

/**
 * Leveradres op een klantregel: straat, nummer, postcode en plaats alle vier ingevuld, of alle vier leeg om het te wissen.
 * Een half adres wordt geweigerd, zodat er nooit een mengvorm met het oorspronkelijke adres ontstaat. De database dwingt hetzelfde af.
 */
export function deliveryAddressInput(input: DeliveryAddress): { error: string } | { value: DeliveryAddress | null } {
  const street = input.street.trim(), house_number = input.house_number.trim(), city = input.city.trim();
  const postal_code = input.postal_code.trim().replace(/\s+/g, " ").toUpperCase();
  const filled = [street, house_number, postal_code, city].filter(Boolean).length;
  if (filled === 0) return { value: null };
  if (filled < 4) return { error: "Vul straat, nummer, postcode en plaats alle vier in, of laat ze alle vier leeg om het leveradres te wissen." };
  if (street.length > DELIVERY_ADDRESS_MAX.street || house_number.length > DELIVERY_ADDRESS_MAX.house_number || city.length > DELIVERY_ADDRESS_MAX.city)
    return { error: "Het leveradres is te lang: kort straat, nummer of plaats in." };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(street + house_number + city)) return { error: "Elk deel van het leveradres moet op één regel staan." };
  if (!/^[A-Z0-9][A-Z0-9 -]{2,9}$/.test(postal_code) || !/[0-9]/.test(postal_code)) return { error: "Vul een geldige postcode in, bijvoorbeeld 3500 of 6211 AB." };
  return { value: { street, house_number, postal_code, city } };
}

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
