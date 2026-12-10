import { describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { brandStyle } from "@/lib/brand-style";
import { companyProfile } from "@/lib/company-profile";
import { createInvoicePdf } from "@/lib/invoice-pdf";
import { brandedMailHtml } from "@/lib/mail-html";
import { pdfTheme } from "@/lib/pdf-theme";

const style = {
  colors: { primary: "#59643C", title: "#39422B", text: "#35382F", muted: "#686A61", accent: "#B38638", soft: "#F4F0E7", banner: "#FCF2E6", panel: "#F9F1E5", line: "#E4E0D6" },
  tradeName: "Lichtpunt", thanks: "Bedankt voor je vertrouwen.",
};
const source = { profile_fallback: false, company_name: "Fictief CommV", company_vat: "BE0123456789", company_email: "info@fictief.example", company_city: "Riemst", brand_style: style };

describe("eigen huisstijl per bedrijf", () => {
  it("alleen een ander bedrijf met een geldige stijl krijgt de eigen opmaak; het eerste bedrijf nooit", async () => {
    expect(companyProfile(source).ownBrand?.style?.tradeName).toBe("Lichtpunt");
    expect(companyProfile({ ...source, profile_fallback: true }).ownBrand).toBeUndefined();
    expect(brandStyle({ colors: { ...style.colors, primary: "groen" } })).toBeUndefined();
    expect(brandStyle({ ...style, logoUrl: "https://elders.example/logo.png" })).toBeUndefined();
    expect(companyProfile({ ...source, brand_style: { colors: {} } }).ownBrand?.style).toBeUndefined();
    expect(await pdfTheme(await PDFDocument.create(), companyProfile(null))).toBeNull();
    expect(await pdfTheme(await PDFDocument.create(), companyProfile({ ...source, brand_style: null }))).toBeNull();
    expect(await pdfTheme(await PDFDocument.create(), companyProfile(source))).not.toBeNull();
  });

  it("factuur en creditnota in eigen stijl worden opgemaakt, ook over meerdere pagina's en zonder bereikbaar logo", async () => {
    const fetchMock = vi.fn(async () => { throw new Error("geen netwerk"); });
    vi.stubGlobal("fetch", fetchMock);
    const profile = companyProfile({ ...source, brand_style: { ...style, logoUrl: "https://app.example/__l5e/assets-v1/abc/logo.jpg" } });
    const line = { description: "Kalender\nMet uitleg", quantity: 2, unit: "st", unitPrice: 24.95, amount: 49.9 };
    const base = { number: "2026-0001", issueDate: "2026-12-08", dueDate: "2026-12-22", workOrderNumber: 0, customer: { name: "Klant", address: null, siteAddress: null, email: "k@example.com", vatNumber: null }, vatRate: 0, paidAmount: 0, terms: null, company: { name: "Fictief CommV", vat: "BE0123456789", iban: "BE68539007547034", bic: null, profile } };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const one = await PDFDocument.load(await createInvoicePdf({ ...base, lines: [line], net: 49.9, vat: 0, total: 49.9 } as any));
    expect(one.getPageCount()).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const long = await PDFDocument.load(await createInvoicePdf({ ...base, lines: Array.from({ length: 40 }, () => line), net: 1996, vat: 0, total: 1996 } as any));
    expect(long.getPageCount()).toBeGreaterThan(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const credit = await PDFDocument.load(await createInvoicePdf({ ...base, title: "CREDITNOTA", lines: [{ ...line, unitPrice: -24.95, amount: -49.9 }], net: -49.9, vat: 0, total: -49.9 } as any));
    expect(credit.getPageCount()).toBe(1);
    vi.unstubAllGlobals();
  });

  it("een mail van een ander bedrijf draagt nooit de naam of kleuren van het eerste bedrijf", () => {
    const html = brandedMailHtml("Beste klant,\n\nBedankt voor uw vertrouwen in Riory.\n\nMet vriendelijke groeten,\nRiory", undefined, null, null, companyProfile(source));
    expect(html).not.toMatch(/Riory/);
    expect(html).toContain("vertrouwen in Lichtpunt.");
    expect(html).not.toContain("#f39200");
    expect(html).toContain("#B38638");
    const home = brandedMailHtml("Met vriendelijke groeten,\nRiory");
    expect(home).toContain("#f39200");
    expect(home).toContain(">Riory</p>");
  });
});
