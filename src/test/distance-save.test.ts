import { describe, expect, it } from "vitest";
import { distanceSavePlan } from "@/lib/distance-save";
import { computeTotals } from "@/lib/billing";

describe("kilometers bewaren op de taak", () => {
  it("bewaart de berekende afstand ook wanneer een medewerker via een ploeg werkt", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: false, personalEmployee: true, currentKm: null })).toBe("server");
  });
  it("laat een medewerker een al ingevulde afstand niet overschrijven", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: false, personalEmployee: true, currentKm: 10 })).toBe("none");
  });
  it("houdt het bestaande gedrag voor beheerder en klassieke ploeglogin", () => {
    expect(distanceSavePlan({ km: 24.6, isAdmin: true, personalEmployee: true, currentKm: 10 })).toBe("own");
    expect(distanceSavePlan({ km: 24.6, isAdmin: false, personalEmployee: false, currentKm: null })).toBe("own");
  });
  it("bewaart niets zonder berekende afstand", () => {
    expect(distanceSavePlan({ km: null, isAdmin: true, personalEmployee: false, currentKm: null })).toBe("none");
  });
  it("rekent de bewaarde kilometers aan tegen het km-tarief", () => {
    const t = computeTotals({ seconds: 0, hourlyRate: 0, distanceKm: 20, kmRate: 0.5, materials: [], vatRate: 21, warranty: false });
    expect(t.km).toBe(10);
  });
});
