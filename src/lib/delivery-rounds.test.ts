import { describe, expect, it } from "vitest";
import { deliveryAssignment, deliveryContactError, deliveryProgress, deliveryReportError, deliveryRouteUrl, sortDeliveryStops, type DeliveryStop } from "./delivery-rounds";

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
});
