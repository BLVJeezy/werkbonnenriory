import { describe, expect, it } from "vitest";
import { geocodeCandidates } from "@/lib/geocode-candidates";

describe("zoekopdrachten voor de kilometers", () => {
  it("valt bij een tikfout in de gemeente terug op de postcode", () => {
    const c = geocodeCandidates("Graafarnoldstraat 13/0101, 3840 Tongeren-Boegloon");
    expect(c[0]).toBe("Graafarnoldstraat 13/0101, 3840 Tongeren-Boegloon");
    expect(c).toContain("Graafarnoldstraat 13, 3840 Tongeren-Boegloon");
    expect(c).toContain("Graafarnoldstraat, 3840");
    expect(c.at(-1)).toBe("3840, België");
  });
  it("houdt de postcode wanneer de gemeente ontbreekt en er een busnummer staat", () => {
    const c = geocodeCandidates("Sint-Truidersstraat 30 bus 2, 3700");
    expect(c).toContain("Sint-Truidersstraat 30, 3700");
    expect(c).toContain("Sint-Truidersstraat, 3700");
    expect(c.at(-1)).toBe("3700, België");
  });
  it("herkent een Nederlandse postcode", () => {
    expect(geocodeCandidates("Brusselseweg 10, 6211 AB Maastricht").at(-1)).toBe("6211 AB, Nederland");
  });
  it("geeft zonder postcode alleen de adresvarianten", () => {
    expect(geocodeCandidates("Markt 35, Bilzen")).toEqual(["Markt 35, Bilzen", "Markt, Bilzen", "Bilzen"]);
  });
});
