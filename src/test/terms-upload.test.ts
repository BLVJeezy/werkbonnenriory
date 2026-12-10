import { describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import { appendTermsPdf, readTermsPdf, MAX_TERMS_BYTES } from "@/lib/terms-pdf";
import { companyProfile } from "@/lib/company-profile";
import { createInvoicePdf } from "@/lib/invoice-pdf";

async function pdf(pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([400, 500]);
  return doc.save();
}
const own = { name: "Fictief bv", vat: "BE0123456789" };

describe("eigen algemene voorwaarden", () => {
  it("een bedrijf met opgeladen voorwaarden krijgt precies die pagina's achteraan; zonder upload geen voorwaarden", async () => {
    const read = await readTermsPdf(await pdf(3));
    if ("problem" in read) throw new Error(read.problem);
    expect(read.pages).toBe(3);
    const withTerms = await PDFDocument.create(); withTerms.addPage();
    await appendTermsPdf(withTerms, { ...own, termsPdf: read.base64 });
    expect(withTerms.getPageCount()).toBe(4);
    expect(withTerms.getPage(3).getSize()).toEqual({ width: 400, height: 500 });
    const without = await PDFDocument.create(); without.addPage();
    await appendTermsPdf(without, own);
    expect(without.getPageCount()).toBe(1);
  });

  it("het eerste bedrijf houdt zijn vaste voorwaarden", async () => {
    const doc = await PDFDocument.create(); doc.addPage();
    await appendTermsPdf(doc);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    expect(companyProfile({ profile_fallback: true, company_terms_pdf: "x" }).ownBrand).toBeUndefined();
  });

  it("de instellingen van een eigen bedrijf dragen de voorwaarden mee naar de factuur", async () => {
    const read = await readTermsPdf(await pdf(2));
    if ("problem" in read) throw new Error(read.problem);
    const profile = companyProfile({ profile_fallback: false, company_name: "Fictief bv", company_vat: "BE0123456789", company_terms_pdf: read.base64 });
    expect(profile.ownBrand?.termsPdf).toBe(read.base64);
    const data = { number: "F-1", issueDate: "2026-12-10", dueDate: "2026-12-24", workOrderNumber: 0, customer: { name: "Klant", address: null, siteAddress: null, email: "k@example.com", vatNumber: null }, lines: [{ description: "Werk", quantity: 1, unit: "st", unitPrice: 10, amount: 10 }], vatRate: 21, net: 10, vat: 2.1, total: 12.1, paidAmount: 0, terms: null };
    const base = { name: "Fictief bv", vat: "BE0123456789", iban: null, bic: null };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const plain = await PDFDocument.load(await createInvoicePdf({ ...data, company: { ...base, profile: { ...profile, ownBrand: own } } } as any));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const withTerms = await PDFDocument.load(await createInvoicePdf({ ...data, company: { ...base, profile } } as any));
    expect(withTerms.getPageCount()).toBe(plain.getPageCount() + 2);
  });

  it("weigert wat geen bruikbare PDF is", async () => {
    expect(await readTermsPdf(new TextEncoder().encode("gewone tekst"))).toMatchObject({ problem: expect.stringMatching(/PDF-bestand/) });
    expect(await readTermsPdf(new TextEncoder().encode("%PDF-1.7 kapot"))).toMatchObject({ problem: expect.stringMatching(/niet gelezen/) });
    expect(await readTermsPdf(new Uint8Array(MAX_TERMS_BYTES + 1))).toMatchObject({ problem: expect.stringMatching(/te groot/) });
    expect(await readTermsPdf(await pdf(21))).toMatchObject({ problem: expect.stringMatching(/maximaal 20/) });
  });
});
