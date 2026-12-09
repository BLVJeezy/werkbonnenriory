import { describe, expect, it } from "vitest";
import { documentLayout, documentLayoutSchema } from "./document-layout";
import { supplierFooterLine, supplierFooterLines } from "./company-id";

describe("Veilige documentopmaak", () => {
  it("behoudt de huidige Riory-opmaak bij lege of ongeldige instellingen", () => {
    for (const value of [null, undefined, {}, { logoWidth: 999, footerLines: 2 }]) {
      expect(documentLayout(value)).toEqual({ logoWidth: 160, footerLines: 1 });
    }
  });
  it("weigert uitvoerbare code en financiële wijzigingen in AI-voorstellen", () => {
    expect(documentLayoutSchema.safeParse({ logoWidth: 140, footerLines: 2, code: "delete()" }).success).toBe(false);
    expect(documentLayoutSchema.safeParse({ logoWidth: 140, footerLines: 2, total: 0 }).success).toBe(false);
  });
  it("verliest geen bedrijfsgegevens bij verdeling over twee regels", () => {
    const company = { name: "Riory BV", vat: "BE0840931404" };
    expect(supplierFooterLines(company).join("  -  ")).toBe(supplierFooterLine(company));
    expect(supplierFooterLines(company, 2)).toHaveLength(2);
    expect(supplierFooterLines(company, 2).join("  -  ")).toBe(supplierFooterLine(company));
  });
});