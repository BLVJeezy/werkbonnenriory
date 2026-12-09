import { describe, expect, it } from "vitest";
import { companyAddressLine, companyProfile, companyStreetLine, DEFAULT_COMPANY_PROFILE } from "./company-profile";
import { supplierFooterLine } from "./company-id";
import { brandedMailHtml } from "./mail-html";
import { GENERAL_MAILBOX_ADDRESS } from "./mail-senders";

describe("bedrijfsgegevens op één plek", () => {
  it("geeft zonder ingevulde velden exact de huidige Riory-gegevens", () => {
    expect(companyProfile(null)).toEqual(DEFAULT_COMPANY_PROFILE);
    expect(companyProfile({})).toEqual(DEFAULT_COMPANY_PROFILE);
    expect(companyAddressLine(companyProfile(null))).toBe("Natveld 47, 3740 Bilzen");
    expect(companyStreetLine(companyProfile(null))).toBe("Natveld 47");
    expect(companyProfile(null).email).toBe(GENERAL_MAILBOX_ADDRESS);
  });

  it("laat een leeg of wit veld terugvallen op de huidige waarde", () => {
    const p = companyProfile({ company_street: "   ", company_city: "", company_email: null });
    expect(p.street).toBe("Natveld");
    expect(p.city).toBe("Bilzen");
    expect(p.email).toBe("info@riory.be");
  });

  it("neemt een ingevuld veld over zonder de andere te wijzigen", () => {
    const p = companyProfile({ company_street: " Voorbeeldlaan ", company_house_number: "12", company_phone: "012 34 56 78" });
    expect(companyAddressLine(p)).toBe("Voorbeeldlaan 12, 3740 Bilzen");
    expect(p.phone).toBe("012 34 56 78");
    expect(p.website).toBe("www.riory.be");
  });
});

/** Legt vast wat documenten vandaag tonen; een latere overschakeling op het leespunt moet dit exact behouden. */
describe("huidige documentteksten blijven gelijk", () => {
  const p = companyProfile(null);

  it("voettekst van factuur, offerte, contract en prijslijst", () => {
    const line = supplierFooterLine({ name: "Riory bv", vat: "BE0840931404" });
    expect(line).toBe("Riory bv  -  Natveld 47, 3740 Bilzen  -  BE0840931404  -  Ondernemingsnummer 0840.931.404  -  info@riory.be  -  www.riory.be");
    expect(line).toBe(["Riory bv", companyAddressLine(p), "BE0840931404", "Ondernemingsnummer 0840.931.404", p.email, p.website].join("  -  "));
  });

  it("voettekst van klantmails", () => {
    const html = brandedMailHtml("Beste klant");
    expect(html).toContain(`Riory bv · ${companyAddressLine(p)} · BTW BE 0840.931.404 · Ondernemingsnummer 0840.931.404`);
    expect(html).toContain(`https://${p.website}`);
    expect(html).toContain(`mailto:${p.email}`);
  });
});
