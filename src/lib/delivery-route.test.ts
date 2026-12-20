import { describe, expect, it } from "vitest";
import raw from "./data/postcode-centroids.json";
import type { DeliveryStop } from "./delivery-rounds";
import {
  deliveryLegsKm, distanceKm, moveInOrder, orderDeliveryStops, parseDeparture, parsePostcode, reconcileOrder, resolveDeliveryPlace, suggestDeliveryOrder, type PostcodeData,
} from "./delivery-route";

const data = raw as unknown as PostcodeData;
const stop = (id: string, postal_code: string | null, city: string | null, patch: Partial<DeliveryStop> = {}): DeliveryStop => ({
  id, customer_name: `Klant ${id}`, contact_person: null, street: "Teststraat", house_number: "1", postal_code, city, status: "open", note: null, done_at: null, position: null, ...patch,
});
const bilzen = resolveDeliveryPlace(data, "3740", "Bilzen");

describe("open postcodelijst", () => {
  it("bevat alleen geldige postcodes met een middelpunt binnen België of Nederland", () => {
    const box = { BE: [49.45, 51.55, 2.5, 6.45], NL: [50.7, 53.6, 3.3, 7.25] } as const;
    for (const cc of ["BE", "NL"] as const) {
      const codes = Object.entries(data[cc]);
      expect(codes.length).toBeGreaterThan(1000);
      for (const [code, rows] of codes) {
        expect(code).toMatch(/^\d{4}$/);
        expect(rows.length).toBeGreaterThan(0);
        for (const [name, lat, lon] of rows) {
          expect(name).toMatch(/^[a-z0-9 ]+$/);
          expect(lat >= box[cc][0] && lat <= box[cc][1] && lon >= box[cc][2] && lon <= box[cc][3]).toBe(true);
        }
      }
    }
  });
  it("legt bekende plaatsen op de juiste plek", () => {
    expect(bilzen).toMatchObject({ precision: "plaats", country: "BE", code: "3740" });
    expect(distanceKm(bilzen!, { lat: 50.873, lon: 5.518 })).toBeLessThan(1);
    expect(distanceKm(resolveDeliveryPlace(data, "6211 AB", "Maastricht")!, { lat: 50.85, lon: 5.69 })).toBeLessThan(2);
    expect(distanceKm(resolveDeliveryPlace(data, "9000", "Gent")!, { lat: 51.05, lon: 3.72 })).toBeLessThan(2);
  });
});

describe("plaats van een adres", () => {
  it("onderscheidt Belgische en Nederlandse postcodes op hun vorm", () => {
    expect(parsePostcode("3740")).toEqual({ country: "BE", code: "3740" });
    expect(parsePostcode("B-3740")).toEqual({ country: "BE", code: "3740" });
    expect(parsePostcode("6211 ab")).toEqual({ country: "NL", code: "6211" });
    expect(parsePostcode("6211AB")).toEqual({ country: "NL", code: "6211" });
    expect(parsePostcode("75001")).toBeNull();
    expect(parsePostcode("")).toBeNull();
    expect(parsePostcode(null)).toBeNull();
  });
  it("gebruikt het middelpunt van de postcode wanneer de plaatsnaam niet herkend wordt", () => {
    expect(resolveDeliveryPlace(data, "3740", "Onbekend gehucht")).toMatchObject({ precision: "postcode" });
    expect(resolveDeliveryPlace(data, "1000", "Brussel")).toMatchObject({ precision: "postcode" });
  });
  it("verzint geen plaats: onbekende postcode, ontbrekende postcode of te ver uiteenliggende plaatsen blijven onbekend", () => {
    expect(resolveDeliveryPlace(data, "0001", "Nergens")).toBeNull();
    expect(resolveDeliveryPlace(data, null, "Bilzen")).toBeNull();
    expect(resolveDeliveryPlace(data, "6860", "Onbekend")).toBeNull();
    expect(resolveDeliveryPlace(data, "6860", "Léglise")).toMatchObject({ precision: "plaats" });
    const spread: PostcodeData = { BE: { "1234": [["a", 50, 4], ["b", 51, 5]] }, NL: {} };
    expect(resolveDeliveryPlace(spread, "1234", "")).toBeNull();
    expect(resolveDeliveryPlace(spread, "1234", "B")).toMatchObject({ lat: 51, lon: 5 });
  });
  it("leest postcode en plaats uit een vrij ingetypt vertrekpunt", () => {
    expect(parseDeparture("Natveld 47, 3740 Bilzen")).toEqual({ postal_code: "3740", city: "Bilzen" });
    expect(parseDeparture("3740")).toEqual({ postal_code: "3740", city: "" });
    expect(parseDeparture("Markt 1, 6211 AB Maastricht")).toEqual({ postal_code: "6211 AB", city: "Maastricht" });
    expect(parseDeparture("Steenweg 1000, 3500 Hasselt")).toEqual({ postal_code: "3500", city: "Hasselt" });
    expect(parseDeparture("Ergens zonder postcode")).toBeNull();
  });
});

describe("voorgestelde volgorde", () => {
  const stops = [
    stop("gent", "9000", "Gent"), stop("hasselt", "3500", "Hasselt"), stop("bilzen-b", "3740", "Bilzen", { street: "Kerkstraat" }),
    stop("maastricht", "6211 AB", "Maastricht"), stop("bilzen-a", "3740", "Bilzen", { street: "Dorpsstraat" }),
    stop("onbekend", "0001", "Nergens"), stop("zonder", null, null),
  ];
  it("begint dicht bij het vertrekpunt en zet onbekende plaatsen onderaan", () => {
    const s = suggestDeliveryOrder(stops, bilzen, data);
    expect(s.mode).toBe("afstand");
    expect(s.order.map((x) => x.id)).toEqual(["bilzen-a", "bilzen-b", "maastricht", "hasselt", "gent", "zonder", "onbekend"]);
    expect(s.unresolved.map((x) => x.id).sort()).toEqual(["onbekend", "zonder"]);
  });
  it("geeft altijd dezelfde uitkomst, ongeacht de aangeleverde volgorde of de status", () => {
    const first = suggestDeliveryOrder(stops, bilzen, data).order.map((x) => x.id);
    const shuffled = [...stops].reverse().map((s, i) => ({ ...s, status: i % 2 ? "geleverd" : "mislukt" }));
    expect(suggestDeliveryOrder(shuffled, bilzen, data).order.map((x) => x.id)).toEqual(first);
    expect(suggestDeliveryOrder(shuffled, bilzen, data).order.every((s) => s.status !== "open")).toBe(true);
  });
  it("vertrekt vanuit een ander vertrekpunt in een andere volgorde", () => {
    const fromGent = suggestDeliveryOrder(stops, resolveDeliveryPlace(data, "9000", "Gent"), data).order.map((x) => x.id);
    expect(fromGent[0]).toBe("gent");
    expect(fromGent.slice(-2)).toEqual(["zonder", "onbekend"]);
  });
  it("groepeert alleen per postcode en straat wanneer het vertrekpunt onbekend is, zonder afstanden te beweren", () => {
    const s = suggestDeliveryOrder(stops, null, data);
    expect(s.mode).toBe("groepering");
    expect(s.order.map((x) => x.id)).toEqual(["hasselt", "bilzen-a", "bilzen-b", "maastricht", "gent", "zonder", "onbekend"]);
    expect(deliveryLegsKm(s.order, null, data)[0]).toBeNull();
  });
  it("toont afstand in vogelvlucht alleen tussen twee bekende plaatsen", () => {
    const legs = deliveryLegsKm(suggestDeliveryOrder(stops, bilzen, data).order, bilzen, data);
    expect(legs[0]).toBe(0);
    expect(legs[2]).toBeGreaterThan(5);
    expect(legs.slice(-2)).toEqual([null, null]);
  });
});

describe("bewaarde volgorde", () => {
  const a = stop("a", "3740", "Bilzen", { street: "A-straat" }), b = stop("b", "3740", "Bilzen", { street: "B-straat" }), c = stop("c", "3500", "Hasselt");
  it("laat een lijst zonder bewaarde volgorde zoals ze was: per postcode en straat", () => {
    expect(orderDeliveryStops([b, a, c]).map((s) => s.id)).toEqual(["c", "a", "b"]);
  });
  it("volgt de bewaarde volgorde en zet later toegevoegde adressen achteraan", () => {
    const saved = [{ ...a, position: 3 }, { ...b, position: 1 }, { ...c, position: 2 }];
    expect(orderDeliveryStops(saved).map((s) => s.id)).toEqual(["b", "c", "a"]);
    expect(orderDeliveryStops([...saved, stop("nieuw", "1000", "Brussel")]).map((s) => s.id)).toEqual(["b", "c", "a", "nieuw"]);
    expect(orderDeliveryStops(saved.filter((s) => s.id !== "c")).map((s) => s.id)).toEqual(["b", "a"]);
  });
  it("houdt een volgorde in bewerking geldig bij toegevoegde, verwijderde en dubbele adressen", () => {
    expect(reconcileOrder(["b", "weg", "a", "b"], [a, b, c])).toEqual(["b", "a", "c"]);
    expect(reconcileOrder([], [b, a, c])).toEqual(["c", "a", "b"]);
  });
  it("verplaatst één plaats omhoog of omlaag en blijft binnen de lijst", () => {
    expect(moveInOrder(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveInOrder(["a", "b", "c"], 1, 1)).toEqual(["a", "c", "b"]);
    expect(moveInOrder(["a", "b", "c"], 0, -1)).toEqual(["a", "b", "c"]);
    expect(moveInOrder(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
  });
});

describe("leveradres in het volgordevoorstel", () => {
  it("rangschikt op het adres waar geleverd wordt, niet op een ander adres van dezelfde klant", () => {
    // Dezelfde klant: eerst met het adres in Gent, daarna met een leveradres in Bilzen. Alleen het getoonde adres telt.
    const far = [stop("a", "9000", "Gent"), stop("b", "3500", "Hasselt")];
    const near = [stop("a", "3740", "Bilzen", { has_delivery_address: true }), stop("b", "3500", "Hasselt")];
    expect(suggestDeliveryOrder(far, bilzen, data).order.map((s) => s.id)).toEqual(["b", "a"]);
    expect(suggestDeliveryOrder(near, bilzen, data).order.map((s) => s.id)).toEqual(["a", "b"]);
    expect(deliveryLegsKm(near, bilzen, data)[0]).toBeLessThan(1);
  });
});
