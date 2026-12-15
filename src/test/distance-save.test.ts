import { describe, expect, it } from "vitest";
import { distanceSavePlan } from "@/lib/distance-save";
import { computeTotals } from "@/lib/billing";

describe("kilometers bewaren op de taak", () => {
  it("bewaart de afstand voor elke ploeg, wie de taak ook opent", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: false, paid: false, currentKm: null })).toBe("server");
  });
  it("laat een ploeg een al ingevulde afstand niet overschrijven", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: false, paid: false, currentKm: 10 })).toBe("none");
  });
  it("laat de beheerder met eigen rechten bewaren", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: true, paid: false, currentKm: 10 })).toBe("own");
  });
  it("laat een al afgerekende bon ongemoeid", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: true, paid: true, currentKm: null })).toBe("none");
    expect(distanceSavePlan({ km: 24.6, isAdmin: false, paid: true, currentKm: null })).toBe("none");
  });
  it("bewaart niets zonder berekende afstand", () => {
    expect(distanceSavePlan({ km: null, isAdmin: true, paid: false, currentKm: null })).toBe("none");
  });
  it("rekent de bewaarde kilometers aan tegen het km-tarief", () => {
    const t = computeTotals({ seconds: 0, hourlyRate: 0, distanceKm: 20, kmRate: 0.5, materials: [], vatRate: 21, warranty: false });
    expect(t.km).toBe(10);
  });
});
