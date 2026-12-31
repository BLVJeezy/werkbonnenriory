import { describe, expect, it, vi } from "vitest";
import { getDocumentProxy } from "unpdf";
import { companyProfile } from "@/lib/company-profile";
import { createInvoicePdf, type InvoicePdfData } from "@/lib/invoice-pdf";
import { invoiceUbl } from "@/lib/invoice-ubl";
import { sendOne } from "@/lib/invoice-sending.server";
import { brusselsDay, cutoffCsv, cutoffRows, defaultCutoffYear, invoiceService, isCalendarDay, parseServiceRange, staleDraftReason, type CutoffInvoice } from "@/lib/service-date";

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

describe("concept over de jaargrens", () => {
  const draft = { id: "i", issue_date: "2026-12-31", status: "concept" };
  it("mag op de dag zelf en later in hetzelfde jaar vertrekken, maar niet meer in het nieuwe jaar", () => {
    expect(staleDraftReason(draft, "2026-12-31")).toBeNull(); expect(staleDraftReason(draft, "2027-01-01")).toMatch(/antedateren/);
    expect(staleDraftReason({ ...draft, status: "fout" }, "2027-01-01")).toMatch(/creditnota/);
  });
  it("laat echt uitgereikte documenten en onderbroken verzendingen ongemoeid", () => {
    expect(staleDraftReason({ ...draft, status: "verzonden" }, "2027-01-01")).toBeNull();
    expect(staleDraftReason({ ...draft, status: "fout", pdf_sent_at: "2026-12-31T22:59:00Z" }, "2027-01-01")).toBeNull();
    expect(staleDraftReason({ ...draft, peppol_sent_at: "2026-12-31T22:59:00Z" }, "2027-01-01")).toBeNull();
  });
  it("de verzending stopt vóór er iets gelezen, gewijzigd of verstuurd wordt", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-31T23:00:00Z") });
    const from = vi.fn(); const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    try { expect(await sendOne({ from }, draft)).toMatchObject({ ok: false, error: expect.stringMatching(/antedateren/) }); expect(from).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled(); }
    finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
  });
});

describe("overzicht jaargrens", () => {
  const inv = (o: Partial<CutoffInvoice>): CutoffInvoice => ({ id: "1", number: "20270001", kind: "factuur", status: "verzonden", issue_date: "2027-01-01", customer: { name: "=Klant" }, lines, net: 150, vat: 31.5, total: 181.5, paid_amount: 0, service_start: "2026-12-31", service_end: "2026-12-31", service_dates: null, ...o });
  it("neemt alleen werk van 2026 met factuurdatum in 2027, plus de creditnota erop", () => {
    const rows = cutoffRows([
      inv({}), inv({ id: "2", number: "20261", issue_date: "2026-12-31" }), inv({ id: "3", number: "20270002", service_start: "2027-01-01", service_end: "2027-01-01" }),
      inv({ id: "4", number: "20270003", service_start: null, service_end: null }), inv({ id: "5", number: "20270004", kind: "creditnota", credit_for: "1", net: -150, vat: -31.5, total: -181.5, service_start: null, service_end: null }),
      inv({ id: "6", number: "20270005", service_start: "2026-12-30", service_end: "2027-01-01", service_dates: orders, paid_amount: 181.5 }),
    ], 2026);
    expect(rows.map((r) => r.number)).toEqual(["20270001", "20270004", "20270005"]);
    expect(rows[1]).toMatchObject({ creditOf: "20270001", net: -150, service: { end: "2026-12-31" } });
    expect(rows[2]).toMatchObject({ crossesYear: true, status: "Verzonden, betaald", perOrder: "werkbon 12: 30/12/2026 (netto 100,00) | werkbon 13: 01/01/2027 (netto 50,00)" });
    const csv = cutoffCsv(rows);
    expect(csv).toContain('"Factuur";"20270001";"\'=Klant";"31/12/2026";"31/12/2026";"01/01/2027";"150,00";"31,50";"181,50";"Verzonden";"nee"');
    // Negatieve bedragen blijven leesbaar als getal.
    expect(csv).toContain('"-150,00"'); expect(csv).not.toContain("'-150,00");
  });
  it("kiest in januari het vorige jaar en leest niets bij oude rijen", () => {
    expect(defaultCutoffYear("2027-01-01")).toBe(2026); expect(defaultCutoffYear("2026-12-31")).toBe(2026);
    expect(invoiceService({ service_start: null })).toBeNull();
  });
});
