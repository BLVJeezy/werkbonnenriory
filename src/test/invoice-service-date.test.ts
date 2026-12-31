import { describe, expect, it } from "vitest";
import { getDocumentProxy } from "unpdf";
import { companyProfile } from "@/lib/company-profile";
import { createInvoicePdf, type InvoicePdfData } from "@/lib/invoice-pdf";
import { invoiceUbl } from "@/lib/invoice-ubl";
import { brusselsDay, cutoffCsv, cutoffRows, defaultCutoffYear, invoiceService, isCalendarDay, parseServiceRange, type CutoffInvoice } from "@/lib/service-date";

const ownStyle = { colors: { primary: "#59643C", title: "#39422B", text: "#35382F", muted: "#686A61", accent: "#B38638", soft: "#F4F0E7", banner: "#FCF2E6", panel: "#F9F1E5", line: "#E4E0D6" } };
const profile = (styled: boolean) => companyProfile({ profile_fallback: !styled, ...(styled ? { company_name: "Fictief BV", company_vat: "BE0123456749", brand_style: ownStyle } : {}) });
const orders = [
  { workOrderId: "a", number: 12, start: "2026-12-30", end: "2026-12-30" },
  { workOrderId: "b", number: 13, start: "2027-01-01", end: "2027-01-01" },
];
const lines = [{ description: "Werk A", quantity: 1, unit: "u", unitPrice: 100, amount: 100, group: "Werkbon 12" }, { description: "Werk B", quantity: 1, unit: "u", unitPrice: 50, amount: 50, group: "Werkbon 13" }];
const doc = (service: InvoicePdfData["service"] | null, styled = false): InvoicePdfData => ({
  number: "20270001", issueDate: "2027-01-01", dueDate: "2027-01-15", workOrderNumber: 12, lines, vatRate: 21, net: 150, vat: 31.5, total: 181.5, paidAmount: 0, terms: null,
  customer: { name: "Fictieve Klant", address: null, siteAddress: null, vatNumber: "BE0999999922", email: "test@example.com", street: "Teststraat", houseNumber: "1", postalCode: "3740", city: "Bilzen" },
  company: { name: "Fictief BV", vat: "BE0123456749", iban: "BE68539007547034", bic: "GKCCBEBB", profile: profile(styled) }, ...(service ? { service } : {}),
});
const day = { start: "2026-12-31", end: "2026-12-31", orders: [] };
const period = { start: "2026-12-30", end: "2027-01-01", orders };
const ubl = (d: InvoicePdfData, creditNote = false) => invoiceUbl(d, { senderId: "0208:0123456749", receiverId: "0208:0999999922", pdfBase64: "", creditNote });
const pdfText = async (d: InvoicePdfData) => { const p = await (await getDocumentProxy(await createInvoicePdf(d))).getPage(1); return (await p.getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" "); };

describe("prestatiedatum controleren", () => {
  it("rekent de dag in Brussel, niet in UTC", () => {
    expect(brusselsDay("2026-12-31T22:59:59Z")).toBe("2026-12-31");
    expect(brusselsDay("2026-12-31T23:00:00Z")).toBe("2027-01-01");
  });
  it("aanvaardt alleen bestaande dagen tot en met vandaag", () => {
    expect(isCalendarDay("2028-02-29")).toBe(true); expect(isCalendarDay("2027-02-29")).toBe(false); expect(isCalendarDay("31/12/2026")).toBe(false);
    expect(parseServiceRange({ start: "2026-12-31" }, "2027-01-01")).toEqual({ start: "2026-12-31", end: "2026-12-31" });
    expect(() => parseServiceRange({ start: "2027-01-02" }, "2027-01-01")).toThrow(/toekomst/);
    expect(() => parseServiceRange({ start: "2026-12-31", end: "2026-12-30" }, "2027-01-01")).toThrow(/vóór/);
    for (const bad of [null, {}, { start: "2026-02-30" }, { start: "1999-12-31" }, { start: 20261231 }]) expect(() => parseServiceRange(bad, "2027-01-01")).toThrow(/geldige/);
  });
});

describe("UBL", () => {
  it("één dag: leverdatum tussen klant en betaalwijze, factuur- en vervaldatum onaangeroerd, geen btw-datum", () => {
    const xml = ubl(doc(day));
    expect(xml).toMatch(/<\/cac:AccountingCustomerParty>\s*<cac:Delivery><cbc:ActualDeliveryDate>2026-12-31<\/cbc:ActualDeliveryDate><\/cac:Delivery>\s*<cac:PaymentMeans>/);
    expect(xml).toContain("<cbc:IssueDate>2027-01-01</cbc:IssueDate>"); expect(xml).toContain("<cbc:DueDate>2027-01-15</cbc:DueDate>");
    expect(xml).not.toContain("InvoicePeriod"); expect(xml).not.toContain("TaxPointDate");
  });
  it("meerdere bonnen: totale periode en per lijn de eigen dag, zonder leverdatum ernaast", () => {
    const xml = ubl(doc(period));
    expect(xml).toMatch(/<\/cbc:BuyerReference>\s*<cac:InvoicePeriod><cbc:StartDate>2026-12-30<\/cbc:StartDate><cbc:EndDate>2027-01-01<\/cbc:EndDate><\/cac:InvoicePeriod>/);
    expect(xml).not.toContain("cac:Delivery"); expect(xml.match(/<cac:InvoicePeriod>/g)).toHaveLength(3);
    const [, a, b] = xml.split("<cac:InvoiceLine>");
    expect(a).toContain("<cbc:StartDate>2026-12-30</cbc:StartDate><cbc:EndDate>2026-12-30"); expect(b).toContain("<cbc:StartDate>2027-01-01</cbc:StartDate><cbc:EndDate>2027-01-01");
  });
  it("oude documenten zonder prestatiedatum houden exact dezelfde inhoud", () => {
    const xml = ubl(doc(null));
    expect(xml).not.toMatch(/InvoicePeriod|cac:Delivery/);
    expect(ubl(doc(day)).replace(/ {2}<cac:Delivery>.*<\/cac:Delivery>\n/, "")).toBe(xml);
  });
});

describe("PDF", () => {
  it.each([false, true])("toont factuurdatum en prestatie apart, met elke werkbon (eigen huisstijl: %s)", async (styled) => {
    const one = await pdfText(doc(day, styled));
    expect(one).toMatch(/Factuurdatum\s+(0?1\/0?1\/2027)/); expect(one).toMatch(/Prestatiedatum\s+31\/12\/2026/);
    const many = await pdfText(doc(period, styled));
    expect(many).toMatch(/Prestatieperiode\s+30\/12\/2026 t\/m 01\/01\/2027/);
    expect(many.replace(/\s+/g, " ")).toContain("Uitgevoerd: werkbon 12 op 30/12/2026; werkbon 13 op 01/01/2027");
    expect(await pdfText(doc(null, styled))).not.toContain("Prestatie");
  });
});

describe("overzicht jaargrens", () => {
  const inv = (o: Partial<CutoffInvoice>): CutoffInvoice => ({ id: "1", number: "20270001", kind: "factuur", status: "verzonden", issue_date: "2027-01-01", customer: { name: "=Klant" }, lines, net: 150, vat: 31.5, total: 181.5, paid_amount: 0, service_start: "2026-12-31", service_end: "2026-12-31", service_dates: null, ...o });
  const span = (id: string, start: string, end: string, o: Partial<CutoffInvoice> = {}) => inv({ id, number: id, service_start: start, service_end: end, ...o });
  const wo = (number: number, start: string, end = start) => ({ workOrderId: String(number), number, start, end });
  it("neemt alleen echte prestaties van 2026 met een factuurdatum na 2026", () => {
    const rows = cutoffRows([
      span("alleen-2026", "2026-12-31", "2026-12-31"), span("zelfde-jaar", "2026-12-30", "2026-12-30", { issue_date: "2026-12-31" }), span("pas-2027", "2027-01-01", "2027-01-01"),
      span("job-2025", "2025-12-29", "2025-12-30", { issue_date: "2027-01-02" }), span("vanaf-2025", "2025-12-30", "2026-01-02"), span("over-3112", "2026-12-31", "2027-01-01"),
      span("eerste-dag", "2026-01-01", "2026-01-01"), span("onbekend", "", "", { service_start: null, service_end: null }),
    ], 2026);
    expect(rows.map((r) => [r.number, r.before, r.after])).toEqual([["alleen-2026", false, false], ["eerste-dag", false, false], ["over-3112", false, true], ["vanaf-2025", true, false]]);
    expect(cutoffRows([span("job-2025", "2025-12-29", "2025-12-30", { issue_date: "2027-01-02" })], 2025)).toHaveLength(1);
  });
  it("kijkt per werkbon: 29/12/2025 en 2/1/2027 samen is geen werk van 2026", () => {
    const gap = span("gat", "2025-12-29", "2027-01-02", { issue_date: "2027-01-03", service_dates: [wo(1, "2025-12-29"), wo(2, "2027-01-02")] });
    expect(cutoffRows([gap], 2026)).toEqual([]);
    const all = cutoffRows([{ ...gap, id: "drie", service_dates: [wo(12, "2025-12-29"), wo(13, "2026-06-01"), wo(14, "2027-01-02")] }], 2026)[0];
    expect(all).toMatchObject({ before: true, after: true, total: 181.5, dates: ["werkbon 12: 29/12/2025 (netto 100,00), niet in 2026", "werkbon 13: 01/06/2026 (netto 50,00)", "werkbon 14: 02/01/2027, niet in 2026"] });
  });
  it("neemt een creditnota alleen mee met haar factuur in de lijst", () => {
    const cn = (id: string, credit_for: string) => inv({ id, number: id, kind: "creditnota", credit_for, net: -150, vat: -31.5, total: -181.5, service_start: null, service_end: null });
    const rows = cutoffRows([inv({ id: "a", number: "A" }), cn("CN-A", "a"), span("B", "2025-12-01", "2025-12-01"), cn("CN-B", "B"), cn("CN-los", "onbekend")], 2026);
    expect(rows.map((r) => r.number)).toEqual(["A", "CN-A"]);
    expect(rows[1]).toMatchObject({ creditOf: "A", net: -150, service: { end: "2026-12-31" } });
  });
  it("CSV: werkelijke datums, volledige bedragen en uitdrukkelijk geen toegerekend totaal", () => {
    const csv = cutoffCsv(cutoffRows([inv({ paid_amount: 181.5 }), span("X", "2026-12-30", "2027-01-01", { service_dates: orders, net: -150 })], 2026), 2026);
    expect(csv).toContain('"Ook werk buiten 2026";"Netto volledig document";"Btw volledig document";"Totaal volledig document";"Toegerekend aan 2026"');
    expect(csv).toContain('"Factuur";"20270001";"\'=Klant";"31/12/2026";"01/01/2027";"nee";"150,00";"31,50";"181,50";"niet berekend";"Verzonden, betaald"');
    expect(csv).toContain('"werkbon 12: 30/12/2026 (netto 100,00) | werkbon 13: 01/01/2027 (netto 50,00), niet in 2026";"01/01/2027";"na 2026"');
    expect(csv).toContain('"-150,00"'); expect(csv).not.toContain("'-150,00");
  });
  it("kiest in januari het vorige jaar en leest niets bij oude rijen", () => {
    expect(defaultCutoffYear("2027-01-01")).toBe(2026); expect(defaultCutoffYear("2026-12-31")).toBe(2026);
    expect(invoiceService({ service_start: null })).toBeNull();
  });
});
