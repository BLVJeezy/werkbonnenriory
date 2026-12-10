import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { stockMap, stockMove } from "@/lib/stock";
import { invoiceVatNotices, SMALL_BUSINESS_VAT_NOTICE } from "@/lib/invoice-vat-notices";
import { companyProfile } from "@/lib/company-profile";
import { embedBrandLogo, logoBox, logoProblem } from "@/lib/brand-logo";
import { invoiceUbl } from "@/lib/invoice-ubl";
import { createInvoicePdf, type InvoicePdfData } from "@/lib/invoice-pdf";
import { RIORY_LOGO_PNG_BASE64 } from "@/lib/riory-logo";
import { OPTIONS, optionEnabled } from "@/lib/modules";

const line = { description: "Scheurkalender Zinspiratie", quantity: 2, unit: "st", unitPrice: 24.95, amount: 49.9, vatRate: 0 };
const own = { company_name: "Zorgkracht CommV.", company_vat: "BE0800143793", company_street: "Smisstraat", company_house_number: "19 A", company_postal_code: "3770", company_city: "Riemst", profile_fallback: false };

describe("voorraad", () => {
  it("een telling wordt het verschil met het saldo: 77 geteld, daarna 75 geteld geeft +77 en -2", () => {
    expect(stockMove("telling", 77, 0)).toEqual({ delta: 77 });
    expect(stockMove("telling", 75, 77)).toEqual({ delta: -2 });
  });
  it("aankoop telt bij, verkoop trekt af, correctie is het verschil zelf", () => {
    expect(stockMove("aankoop", 10, 75)).toEqual({ delta: 10 });
    expect(stockMove("verkoop", 3, 75)).toEqual({ delta: -3 });
    expect(stockMove("correctie", -2, 75)).toEqual({ delta: -2 });
  });
  it("weigert een beweging die niets verandert of geen geldig aantal heeft", () => {
    for (const result of [stockMove("telling", 75, 75), stockMove("telling", -1, 0), stockMove("aankoop", 0, 5), stockMove("verkoop", -3, 5), stockMove("correctie", 0, 5), stockMove("aankoop", Number.NaN, 5)]) expect(result).toHaveProperty("error");
  });
  it("een product zonder beweging staat op nul", () => {
    const stock = stockMap([{ product_id: "a", quantity: "75" }]);
    expect(stock.get("a")).toBe(75);
    expect(stock.get("b") ?? 0).toBe(0);
  });
  it("voorraad is een keuze bij Producten die per bedrijf uit kan", () => {
    expect(OPTIONS.find((o) => o.key === "voorraad")?.module).toBe("producten");
    expect(optionEnabled("voorraad", new Set(["voorraad"]), new Set())).toBe(false);
    expect(optionEnabled("voorraad", new Set(), new Set())).toBe(true);
  });
});

describe("kleineondernemersregeling", () => {
  const exempt = companyProfile({ ...own, vat_exempt: true });
  const customer = { name: "Riory bv", email: "", vatNumber: "BE0840931404", address: null, siteAddress: null, street: "Natveld", houseNumber: "47", postalCode: "3740", city: "Bilzen" };
  it("vrijgesteld bedrijf: alleen de eigen vermelding, nooit verlegging of de 6%-verklaring", () => {
    const notices = invoiceVatNotices({ lines: [line, { ...line, vatRate: 6 }], vatRate: 0, customer, company: { profile: exempt } });
    expect(notices.map((n) => n.text)).toEqual([SMALL_BUSINESS_VAT_NOTICE]);
  });
  it("niet-vrijgesteld bedrijf en het eerste bedrijf houden de bestaande vermeldingen", () => {
    expect(invoiceVatNotices({ lines: [line], vatRate: 0, customer, company: { profile: companyProfile(own) } }).map((n) => n.title)).toEqual(["Btw verlegd"]);
    expect(invoiceVatNotices({ lines: [line], vatRate: 0, customer }).map((n) => n.title)).toEqual(["Btw verlegd"]);
  });
  it("het eerste bedrijf kan nooit vrijgesteld worden via zijn instellingen", () => {
    expect(companyProfile({ ...own, profile_fallback: true, vat_exempt: true, company_logo: "data:image/png;base64,AAAA" }).ownBrand).toBeUndefined();
  });
  it("elektronische factuur gebruikt de vrijstellingscategorie met de vermelding", () => {
    const d: InvoicePdfData = { number: "2026-1", issueDate: "2026-12-10", dueDate: "2026-12-24", workOrderNumber: 0, customer, lines: [line], vatRate: 0, net: 49.9, vat: 0, total: 49.9, paidAmount: 0, company: { name: "Zorgkracht CommV.", vat: "BE0800143793", iban: null, bic: null, profile: exempt }, terms: null };
    const xml = invoiceUbl(d, { senderId: "0208:0800143793", receiverId: null, pdfBase64: "" });
    expect(xml).toContain("<cbc:ID>E</cbc:ID>");
    expect(xml).toContain(`<cbc:TaxExemptionReason>${SMALL_BUSINESS_VAT_NOTICE}</cbc:TaxExemptionReason>`);
    expect(xml).not.toContain("VATEX-EU-AE");
  });
});

describe("eigen logo", () => {
  const png = `data:image/png;base64,${RIORY_LOGO_PNG_BASE64}`;
  it("het eerste bedrijf houdt het Riory-logo; een ander bedrijf krijgt zijn eigen logo of geen", async () => {
    const doc = await PDFDocument.create();
    expect((await embedBrandLogo(doc, undefined))?.width).toBe(600);
    expect(await embedBrandLogo(doc, companyProfile(own))).toBeNull();
    expect((await embedBrandLogo(doc, companyProfile({ ...own, company_logo: png })))?.width).toBe(600);
    expect(await embedBrandLogo(doc, companyProfile({ ...own, company_logo: "data:image/png;base64,AAAA" }))).toBeNull();
  });
  it("een breed logo houdt zijn breedte, een hoog logo wordt verkleind", () => {
    expect(logoBox({ width: 600, height: 123 }, 160)).toEqual({ width: 160, height: 160 * (123 / 600) });
    const tall = logoBox({ width: 300, height: 200 }, 160);
    expect(tall.height).toBeCloseTo(67.2);
    expect(tall.width).toBeCloseTo(100.8);
  });
  it("weigert een verkeerd of te groot bestand", () => {
    expect(logoProblem(png, 1000)).toBeNull();
    expect(logoProblem("data:image/svg+xml;base64,AAAA", 1000)).not.toBeNull();
    expect(logoProblem(png, 400_001)).not.toBeNull();
  });
  it("een vrijgestelde factuur met eigen logo wordt een geldige pdf zonder de voorwaarden van het eerste bedrijf", async () => {
    const profile = companyProfile({ ...own, vat_exempt: true, company_logo: png });
    const pdf = await createInvoicePdf({ number: "2026-1", issueDate: "2026-12-10", dueDate: "2026-12-24", workOrderNumber: 0, reference: "Bestelling", customer: { name: "Riory bv", email: "", vatNumber: null, address: null, siteAddress: null, street: "Natveld", houseNumber: "47", postalCode: "3740", city: "Bilzen" }, lines: [line], vatRate: 0, net: 49.9, vat: 0, total: 49.9, paidAmount: 0, company: { name: "Zorgkracht CommV.", vat: "BE0800143793", iban: "BE87733070535194", bic: "KREDBEBB", profile }, terms: null });
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(1);
  });
});
