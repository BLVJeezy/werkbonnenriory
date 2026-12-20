import { sortDeliveryStops, type DeliveryStop } from "./delivery-rounds";

/**
 * Voorgestelde volgorde van een rondbrenglijst. Alles rekent in de browser: er gaat geen adres naar een kaart- of routedienst.
 * Plaatsen komen uit de open postcodelijst van GeoNames (CC BY 4.0, zie scripts/build-postcode-centroids.py): per postcode het
 * middelpunt van de deelgemeente of plaats. Dat is een benadering in vogelvlucht, nooit een rijroute of huisnummer-exacte plaats.
 */
export type PostcodeCountry = "BE" | "NL";
type PlaceRow = readonly [name: string, lat: number, lon: number];
export type PostcodeData = Readonly<Record<PostcodeCountry, Readonly<Record<string, readonly PlaceRow[]>>>>;
export type DeliveryPlace = { lat: number; lon: number; precision: "plaats" | "postcode"; country: PostcodeCountry; code: string };

/** Verder uit elkaar dan dit liggen de plaatsen van één postcode te ver om er één middelpunt van te maken. */
export const POSTCODE_SPREAD_KM = 8;

export const POSTCODE_SOURCE = "Postcodegegevens: GeoNames (CC BY 4.0)";

export const normalizePlaceName = (value: string) =>
  value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Belgisch (1234, B-1234) of Nederlands (1234 AB) — hetzelfde onderscheid als bij de btw-regels. Al het andere blijft onbekend. */
export function parsePostcode(value: string | null | undefined): { country: PostcodeCountry; code: string } | null {
  const text = (value ?? "").trim().toUpperCase();
  const nl = /^(?:NL[-\s]?)?(\d{4})\s?[A-Z]{2}$/.exec(text);
  if (nl?.[1]) return { country: "NL", code: nl[1] };
  const be = /^(?:BE?[-\s]?)?(\d{4})$/.exec(text);
  return be?.[1] ? { country: "BE", code: be[1] } : null;
}

export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Middelpunt van de plaats als de plaatsnaam bij de postcode hoort, anders van de postcode; null wanneer dat niet verdedigbaar is. */
export function resolveDeliveryPlace(data: PostcodeData, postalCode: string | null | undefined, city?: string | null): DeliveryPlace | null {
  const parsed = parsePostcode(postalCode);
  const rows = parsed ? data[parsed.country][parsed.code] : undefined;
  if (!parsed || !rows?.length) return null;
  const wanted = normalizePlaceName(city ?? "");
  const named = wanted ? rows.find((r) => r[0] === wanted) : undefined;
  if (named) return { lat: named[1], lon: named[2], precision: "plaats", ...parsed };
  const mean = { lat: rows.reduce((s, r) => s + r[1], 0) / rows.length, lon: rows.reduce((s, r) => s + r[2], 0) / rows.length };
  if (rows.some((r) => distanceKm(mean, { lat: r[1], lon: r[2] }) > POSTCODE_SPREAD_KM)) return null;
  return { ...mean, precision: "postcode", ...parsed };
}

/** Haalt postcode en plaats uit een vrij ingetypt vertrekpunt, bv. "Natveld 47, 3740 Bilzen" of gewoon "3740". */
export function parseDeparture(text: string): { postal_code: string; city: string } | null {
  const nl = /\b(\d{4}\s?[A-Za-z]{2})(?![A-Za-z])[\s,]*(.*)$/.exec(text);
  if (nl?.[1]) return { postal_code: nl[1], city: (nl[2] ?? "").trim() };
  const all = [...text.matchAll(/\b(\d{4})\b[\s,]*([^,\d]*)/g)];
  const be = all[all.length - 1];
  return be?.[1] ? { postal_code: be[1], city: (be[2] ?? "").trim() } : null;
}

export function describePlace(place: DeliveryPlace): string {
  return place.precision === "plaats" ? `middelpunt van de plaats (postcode ${place.code})` : `middelpunt van postcode ${place.code}`;
}

/** Bewaarde volgorde eerst; adressen zonder plaats in de volgorde (nog niet geordend of later toegevoegd) erna, per postcode en straat. */
export function orderDeliveryStops<T extends DeliveryStop>(stops: readonly T[]): T[] {
  const placed = stops.filter((s) => s.position != null).sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id.localeCompare(b.id));
  return [...placed, ...sortDeliveryStops(stops.filter((s) => s.position == null))];
}
export const hasSavedOrder = (stops: readonly DeliveryStop[]) => stops.some((s) => s.position != null);

/** Houdt een volgorde die je aan het aanpassen bent geldig wanneer de lijst intussen wijzigt: verwijderde adressen weg, nieuwe achteraan. */
export function reconcileOrder(ids: readonly string[], stops: readonly DeliveryStop[]): string[] {
  const known = new Set(stops.map((s) => s.id));
  const kept = ids.filter((id, i) => known.has(id) && ids.indexOf(id) === i);
  const seen = new Set(kept);
  return [...kept, ...orderDeliveryStops(stops).filter((s) => !seen.has(s.id)).map((s) => s.id)];
}

export function moveInOrder(ids: readonly string[], index: number, delta: -1 | 1): string[] {
  const to = index + delta;
  const a = ids[index], b = ids[to];
  if (a === undefined || b === undefined) return [...ids];
  const next = [...ids];
  next[index] = b;
  next[to] = a;
  return next;
}

export type DeliverySuggestion<T> = {
  /** "afstand": dichtstbijzijnde eerst vanaf het vertrekpunt. "groepering": geen bruikbaar vertrekpunt, alleen per postcode en straat gegroepeerd. */
  mode: "afstand" | "groepering";
  order: T[];
  /** Adressen waarvan de plaats niet herkend is; ze staan onderaan en moeten zelf geplaatst worden. */
  unresolved: T[];
};

/**
 * Voorstel: telkens het dichtstbijzijnde nog niet bezochte middelpunt, in vogelvlucht. Bij gelijke afstand beslist de vaste volgorde
 * postcode/straat/huisnummer/naam/id, zodat hetzelfde voorstel altijd dezelfde uitkomst geeft. Status speelt geen rol.
 */
export function suggestDeliveryOrder<T extends DeliveryStop>(stops: readonly T[], start: DeliveryPlace | null, data: PostcodeData): DeliverySuggestion<T> {
  const base = sortDeliveryStops(stops);
  const places = new Map(base.map((s) => [s.id, resolveDeliveryPlace(data, s.postal_code, s.city)] as const));
  const unresolved = base.filter((s) => !places.get(s.id));
  if (!start) return { mode: "groepering", order: [...base.filter((s) => places.get(s.id)), ...unresolved], unresolved };
  const left = base.filter((s) => places.get(s.id));
  const order: T[] = [];
  let here: { lat: number; lon: number } = start;
  while (left.length) {
    let best = 0, bestKm = Infinity;
    left.forEach((s, i) => {
      const km = Math.round(distanceKm(here, places.get(s.id)!) * 1000) / 1000;
      if (km < bestKm) { best = i; bestKm = km; }
    });
    const [next] = left.splice(best, 1);
    if (!next) break;
    order.push(next);
    here = places.get(next.id)!;
  }
  return { mode: "afstand", order: [...order, ...unresolved], unresolved };
}

/** Afstand in vogelvlucht van het vorige punt (of het vertrekpunt) naar elk adres; null waar een van beide plaatsen onbekend is. */
export function deliveryLegsKm(order: readonly DeliveryStop[], start: DeliveryPlace | null, data: PostcodeData): (number | null)[] {
  let prev: DeliveryPlace | null = start;
  return order.map((s) => {
    const place = resolveDeliveryPlace(data, s.postal_code, s.city);
    const km = prev && place ? distanceKm(prev, place) : null;
    prev = place;
    return km;
  });
}

export const loadPostcodeData = async (): Promise<PostcodeData> => (await import("./data/postcode-centroids.json")).default as unknown as PostcodeData;
