import { describe, expect, it } from "vitest";
import { deliveryAddressInput, deliveryAssignment, deliveryContactError, deliveryStopFromRow, deliveryProgress, deliveryReportError, deliveryRouteUrl, sortDeliveryStops, type DeliveryStop } from "./delivery-rounds";

const stop = (id: string, patch: Partial<DeliveryStop> = {}): DeliveryStop => ({
  id, customer_name: id, contact_person: null, street: "Dorpsstraat", house_number: "1", postal_code: "3740", city: "Bilzen", status: "open", note: null, done_at: null, position: null, ...patch,
});

describe("rondbrenglijst", () => {
  it("wijst een lijst aan precies één medewerker of beheerder toe", () => {
    expect(deliveryAssignment({id:"medewerker",name:"Ann",kind:"employee"})).toEqual({employee_id:"medewerker",admin_user_id:null});
    expect(deliveryAssignment({id:"beheerder",name:"Beheerder",kind:"admin"})).toEqual({employee_id:null,admin_user_id:"beheerder"});
  });
  it("vraagt een opmerking wanneer de aflevering niet gelukt is, niet bij afvinken", () => {
    expect(deliveryReportError("mislukt", "  ")).toBe("Geef een opmerking waarom de aflevering niet gelukt is.");
    expect(deliveryReportError("mislukt", "Niemand thuis")).toBeNull();
    expect(deliveryReportError("geleverd", "")).toBeNull();
    expect(deliveryReportError("open", "")).toBeNull();
  });
  it("telt afgevinkt, niet gelukt en nog te doen apart", () => {
    expect(deliveryProgress([stop("a"), stop("b", { status: "geleverd" }), stop("c", { status: "mislukt" }), stop("d", { status: "geleverd" })]))
      .toEqual({ total: 4, open: 1, geleverd: 2, mislukt: 1 });
  });
  it("maakt een routelink naar het adres en geen link zonder adres", () => {
    expect(deliveryRouteUrl(stop("a", { street: "Natveld", house_number: "47" })))
      .toBe("https://www.google.com/maps/dir/?api=1&destination=Natveld%2047%2C%203740%20Bilzen");
    expect(deliveryRouteUrl({ street: null, house_number: null, postal_code: " ", city: null })).toBeNull();
  });
  it("zet adressen per postcode, straat en huisnummer bij elkaar", () => {
    const sorted = sortDeliveryStops([
      stop("x", { postal_code: "3740", street: "Zonnelaan" }),
      stop("y", { postal_code: "3590", street: "Keizel" }),
      stop("z", { postal_code: "3740", street: "Dorpsstraat", house_number: "12" }),
      stop("w", { postal_code: "3740", street: "Dorpsstraat", house_number: "2" }),
    ]);
    expect(sorted.map((s) => s.id)).toEqual(["y", "w", "z", "x"]);
  });
  it("aanvaardt een lege of gewone contactpersoon en weigert te lange of meerregelige namen", () => {
    expect(deliveryContactError("")).toBeNull();
    expect(deliveryContactError("  Fien Fictief  ")).toBeNull();
    expect(deliveryContactError(`  ${"a".repeat(120)}  `)).toBeNull();
    expect(deliveryContactError("a".repeat(121))).toBe("De naam van de contactpersoon mag maximaal 120 tekens zijn.");
    expect(deliveryContactError("Fien\nFictief")).toBe("De naam van de contactpersoon moet op één regel staan.");
  });
  it("aanvaardt een volledig leveradres, wist bij vier lege velden en weigert een half of ongeldig adres", () => {
    expect(deliveryAddressInput({ street: " Magazijnweg ", house_number: " 12b", postal_code: "6211  ab", city: "Maastricht " }))
      .toEqual({ value: { street: "Magazijnweg", house_number: "12b", postal_code: "6211 AB", city: "Maastricht" } });
    expect(deliveryAddressInput({ street: " ", house_number: "", postal_code: "", city: "" })).toEqual({ value: null });
    for (const missing of ["street", "house_number", "postal_code", "city"] as const) {
      expect(deliveryAddressInput({ street: "Markt", house_number: "1", postal_code: "3500", city: "Hasselt", [missing]: " " })).toHaveProperty("error");
    }
    expect(deliveryAddressInput({ street: "Markt", house_number: "1", postal_code: "ABCD", city: "Hasselt" })).toHaveProperty("error");
    expect(deliveryAddressInput({ street: "Markt", house_number: "1", postal_code: "35", city: "Hasselt" })).toHaveProperty("error");
    expect(deliveryAddressInput({ street: "x".repeat(121), house_number: "1", postal_code: "3500", city: "Hasselt" })).toHaveProperty("error");
    expect(deliveryAddressInput({ street: "Mar\nkt", house_number: "1", postal_code: "3500", city: "Hasselt" })).toHaveProperty("error");
  });
  it("neemt het adres uit de leesweergave ongewijzigd over, zodat Route naar het leveradres gaat", () => {
    const row = { id: "a", customer_name: "Klant", contact_person: "Fien", street: "Magazijnweg", house_number: "12b", postal_code: "6211 AB", city: "Maastricht",
      has_delivery_address: true, status: "mislukt", note: "Niemand thuis", done_at: null, position: 2, reorder_hint: true };
    const s = deliveryStopFromRow(row)!;
    expect(s).toMatchObject({ contact_person: "Fien", status: "mislukt", note: "Niemand thuis", position: 2, has_delivery_address: true, reorder_hint: true });
    expect(deliveryRouteUrl(s)).toBe("https://www.google.com/maps/dir/?api=1&destination=Magazijnweg%2012b%2C%206211%20AB%20Maastricht");
    expect(deliveryStopFromRow({ ...row, id: null })).toBeNull();
    expect(deliveryStopFromRow({ ...row, has_delivery_address: null, reorder_hint: null })).toMatchObject({ has_delivery_address: false, reorder_hint: false });
  });
});
