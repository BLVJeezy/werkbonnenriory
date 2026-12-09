import { describe, expect, it } from "vitest";
import { buildManualInvoice, shippingLine } from "./invoice";

describe("Afzonderlijke verzendkosten", () => {
  it("voegt één afzonderlijke lijn toe en gebruikt de bestaande btw-berekening", () => {
    const fee = shippingLine(10, 21);
    expect(fee).toEqual({ description: "Verzendkosten", quantity: 1, unit: "st", unitPrice: 10, vatRate: 21 });
    const invoice = buildManualInvoice([fee]);
    expect(invoice.net).toBe(10);
    expect(invoice.vat).toBe(2.1);
    expect(invoice.total).toBe(12.1);
  });
  it("wijzigt geen bestaande lijnen wanneer de optionele kost niet is toegevoegd", () => {
    const original = [{ description: "Werk", quantity: 1, unit: "st", unitPrice: 100, vatRate: 6 }];
    expect(buildManualInvoice(original).total).toBe(106);
    expect(original).toEqual([{ description: "Werk", quantity: 1, unit: "st", unitPrice: 100, vatRate: 6 }]);
  });
});