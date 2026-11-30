import { describe, expect, it } from "vitest";
import { fillMissingVatRates, lineTotals, normalizePurchaseInvoice, purchaseInvoiceWarnings, setPurchaseLineDiscount, setPurchaseDocumentDiscount, purchaseDiscountTotals, applyPurchaseLines, editPurchaseLine, purchaseLineFromFormula, purchaseLineNetIsManual, purchaseLineSums, purchaseTotalsDeviation, type PurchaseLine } from "./purchase-invoice";

describe("normalizePurchaseInvoice", () => {
  it("trekt de apart uitgelezen korting van het documenttotaal af met behoud van bron-btw", () => {
    const raw = { lines: [
      { description: "Handschoenen", amount: 6.75, vat: 1.42, vatRate: 21 },
      { description: "Kniebeschermers", amount: 79.81, vat: 16.76, vatRate: 21 },
      { description: "Korting: Korting Kontant", amount: -2.6, vat: -0.55, vatRate: 21 },
    ], net: 86.56, vat: 17.63, total: 104.19 };
    const invoice = normalizePurchaseInvoice(raw);
    expect(invoice.net).toBe(83.96);
    expect(invoice.vat).toBe(17.63);
    expect(invoice.total).toBe(101.59);
    expect(normalizePurchaseInvoice(invoice).total).toBe(101.59);
  });
  it("normaliseert het uitgelezen IBAN van de leverancier", () => {
    expect(normalizePurchaseInvoice({ supplierIban: " be68 5390 0754 7034 " }).supplierIban).toBe("BE68539007547034");
  });
  it("vult ontbrekende BIC uit de vaste IBAN-bankcodetabel", () => {
    expect(normalizePurchaseInvoice({ supplierIban: "BE71096123456769" }).supplierBic).toBe("GKCCBEBB");
  });
  it("behoudt de expliciet uitgelezen BIC", () => {
    expect(normalizePurchaseInvoice({ supplierIban: "BE68539007547034", supplierBic: "gkcc bebb xxx" }).supplierBic).toBe("GKCCBEBBXXX");
  });
  it("verzint geen bankgegevens bij ontbrekende brongegevens", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "Leverancier" });
    expect(inv.supplierIban).toBeNull();
    expect(inv.supplierBic).toBeNull();
  });
  it("leest korting zonder reeds afgeprijsde bedragen dubbel te verminderen", () => {
    const inv = normalizePurchaseInvoice({ lines: [{ quantity: 2, unitPrice: 50, net: 90, vatRate: 21, discountPercent: 10, discountAmount: 10 }], net: 90, vat: 18.9, total: 108.9 });
    expect(inv.lines[0]).toMatchObject({ amount: 90, discountPercent: 10, discountAmount: 10, discountBase: 100 });
    expect(inv.total).toBe(108.9);
  });
  it("leidt ontbrekend netto af na korting", () => {
    expect(normalizePurchaseInvoice({ lines: [{ quantity: 2, unitPrice: 50, discountPercent: 10, vatRate: 21 }] }).lines[0]).toMatchObject({ amount: 90, vat: 18.9, total: 108.9 });
  });
  it("leest een eurokorting zonder percentage en behoudt netto na korting", () => {
    const inv = normalizePurchaseInvoice({ lines: [{ quantity: 2, unitPrice: 50, net: 85, vatRate: 21, discountAmount: 15, discountPercent: null }], net: 85, vat: 17.85, total: 102.85 });
    expect(inv.lines[0]).toMatchObject({ amount: 85, discountAmount: 15, discountPercent: null, discountBase: 100 });
    expect(inv.total).toBe(102.85);
  });
  it("verdeelt een totaal eurokorting eenmalig over lijnen met verschillende btw", () => {
    const lines = [6, 21].map(vatRate => ({ description: 'Lijn', quantity: 1, unit: 'st', unitPrice: 100, amount: 100, vatRate }));
    const after = setPurchaseDocumentDiscount(lines, 15, 'amount');
    expect(after.map(l => l.discountAmount)).toEqual([7.5, 7.5]);
    expect(purchaseDiscountTotals(lines, after, { net: 200, vat: 27, total: 227 })).toEqual({ net: 185, vat: 24.98, total: 209.98 });
    expect(() => setPurchaseDocumentDiscount(lines, 201, 'amount')).toThrow();
  });
  it("behoudt exact de kortingcenten bij verdeling", () => {
    const lines = [1, 1, 1].map(amount => ({ description: 'Lijn', quantity: 1, unit: 'st', unitPrice: amount, amount, vatRate: 21 }));
    expect(setPurchaseDocumentDiscount(lines, 0.01, 'amount').reduce((s, l) => s + (l.discountAmount ?? 0), 0)).toBe(0.01);
  });
  it("behoudt expliciet nul netto bij volledige korting", () => {
    expect(normalizePurchaseInvoice({ lines: [{ quantity: 1, unitPrice: 100, net: 0, vat: 0, total: 0, discountPercent: 100 }] }).lines[0]).toMatchObject({ amount: 0, vat: 0, total: 0 });
  });
  it("vervangt een manuele korting en herrekent document en btw", () => {
    const line = { description: 'Buis', quantity: 2, unit: 'st', unitPrice: 50, amount: 100, vatRate: 21, vat: 21, total: 121 };
    const first = setPurchaseLineDiscount(line, 10, 'percent');
    const second = setPurchaseLineDiscount(first, 20, 'amount');
    expect(second.amount).toBe(80);
    expect(purchaseDiscountTotals([line], [second], { net: 100, vat: 21, total: 121 })).toEqual({ net: 80, vat: 16.8, total: 96.8 });
    expect(setPurchaseLineDiscount(second, 0, 'percent').amount).toBe(100);
    expect(() => setPurchaseLineDiscount(line, 101, 'percent')).toThrow();
  });
  it("berekent korting per btw-tarief", () => {
    const lines = [6, 21].map(vatRate => ({ description: 'Lijn', quantity: 1, unit: 'st', unitPrice: 100, amount: 100, vatRate }));
    expect(purchaseDiscountTotals(lines, lines.map(l => setPurchaseLineDiscount(l, 10, 'percent')), { net: 200, vat: 27, total: 227 })).toEqual({ net: 180, vat: 24.3, total: 204.3 });
  });
  it("normaliseert ruwe AI-output met komma-getallen", () => {
    const inv = normalizePurchaseInvoice({
      supplierName: "  Desco BV ", supplierVat: "BE0404123456", supplierIban: "BE71 0961 2345 6769",
      invoiceNumber: "2026-1042", invoiceDate: "2026-10-20", dueDate: "2026-11-03",
      lines: [{ description: "Kabel", quantity: "2", unit: "st", unitPrice: "12,50" }],
      net: "25,00", vat: "5,25", total: "30,25", paymentRef: "+++123/4567/89012+++",
    });
    expect(inv.supplierName).toBe("Desco BV");
    expect(inv.lines[0]).toEqual({ description: "Kabel", quantity: 2, unit: "st", unitPrice: 12.5, amount: 25, vatRate: null, vat: null, total: null });
    expect(inv.total).toBe(30.25);
  });

  it("leest per lijn tarief, ex btw, btw en incl btw", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", lines: [{ description: "Koffie", quantity: 2, unit: "st", unitPrice: 30, net: 60, vatRate: 21, vat: 12.6, total: 72.6 }] });
    expect(inv.lines[0]).toMatchObject({ amount: 60, vatRate: 21, vat: 12.6, total: 72.6 });
    expect(lineTotals(inv.lines[0]!)).toEqual({ net: 60, vat: 12.6, total: 72.6 });
  });

  it("rekent btw en incl uit een tarief", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", lines: [{ description: "Uren", quantity: 3, unit: "uur", unitPrice: 60, vatRate: "21%" }] });
    expect(inv.lines[0]).toMatchObject({ amount: 180, vatRate: 21, vat: 37.8, total: 217.8 });
  });

  it("rekent netto af uit een inclusief bedrag", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", lines: [{ description: "Broodjes", quantity: 1, unit: "st", total: 121, vatRate: 21 }] });
    expect(inv.lines[0]).toMatchObject({ amount: 100, vat: 21, total: 121 });
  });

  it("snapt het btw-tarief uit netto en btw", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", lines: [{ description: "Sloop", quantity: 1, net: 100, vat: 6 }] });
    expect(inv.lines[0]!.vatRate).toBe(6);
  });

  it("verzint geen btw als het document die niet toont", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", lines: [{ description: "Kasticket", quantity: 1, amount: 12.1 }] });
    expect(inv.lines[0]).toMatchObject({ amount: 12.1, vatRate: null, vat: null, total: null });
  });

  it("rekent netto af uit lijnen als het ontbreekt", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", lines: [{ description: "a", quantity: 2, unitPrice: 10 }], total: 0, vat: 0 });
    expect(inv.net).toBe(20);
    expect(inv.total).toBe(20);
  });

  it("weigert kapotte datums en lege leverancier", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "", invoiceDate: "20/10/2026", dueDate: "morgen" });
    expect(inv.supplierName).toBe("Onbekend");
    expect(inv.invoiceDate).toBeNull();
    expect(inv.dueDate).toBeNull();
  });

  it("schrijft een BIC in hoofdletters zonder spaties", () => {
    const inv = normalizePurchaseInvoice({ supplierName: "X", supplierBic: " gkcc bebB ", lines: [], net: 0, vat: 0, total: 0 });
    expect(inv.supplierBic).toBe("GKCCBEBB");
    expect(normalizePurchaseInvoice({ supplierName: "X", supplierBic: "   " }).supplierBic).toBeNull();
  });
});

describe("purchaseInvoiceWarnings", () => {
  const ok = normalizePurchaseInvoice({
    supplierName: "Desco", supplierIban: "BE71 0961 2345 6769", invoiceNumber: "1",
    dueDate: "2026-11-03", lines: [{ description: "Kabel", quantity: 1, unitPrice: 100 }], net: 100, vat: 21, total: 121,
  });
  it("geeft geen waarschuwingen bij een consistente factuur", () => {
    expect(purchaseInvoiceWarnings(ok)).toEqual([]);
  });
  it("waarschuwt als lijnen niet kloppen met netto", () => {
    expect(purchaseInvoiceWarnings({ ...ok, net: 90 }).some((w) => w.includes("wijkt af"))).toBe(true);
  });
  it("waarschuwt als de btw van de lijnen niet klopt met de btw op het document", () => {
    const withVat = normalizePurchaseInvoice({
      supplierName: "Desco", supplierIban: "BE71 0961 2345 6769", invoiceNumber: "1", dueDate: "2026-11-03",
      lines: [{ description: "Kabel", quantity: 1, net: 100, vat: 21 }], net: 100, vat: 12, total: 112,
    });
    expect(purchaseInvoiceWarnings(withVat).some((w) => w.includes("Btw van de lijnen"))).toBe(true);
  });
  it("waarschuwt bij ontbrekend IBAN en vervaldag", () => {
    const w = purchaseInvoiceWarnings({ ...ok, supplierIban: null, dueDate: null });
    expect(w.some((x) => x.includes("IBAN"))).toBe(true);
    expect(w.some((x) => x.includes("vervaldag"))).toBe(true);
  });
});

describe("fillMissingVatRates", () => {
  it("vult ontbrekende tarieven met het documenttarief", () => {
    const lines = fillMissingVatRates([
      { description: "A", quantity: 1, unit: "st", unitPrice: 100, amount: 100 },
      { description: "B", quantity: 1, unit: "st", unitPrice: 50, amount: 50, vatRate: 6 },
    ], 150, 31.5);
    expect(lines[0]!).toMatchObject({ vatRate: 21, vat: 21, total: 121 });
    expect(lines[1]!.vatRate).toBe(6);
  });
  it("valt terug op 21% als het document geen tarief verraadt", () => {
    const lines = fillMissingVatRates([{ description: "A", quantity: 1, unit: "st", unitPrice: 10, amount: 10 }], 0, 0);
    expect(lines[0]!.vatRate).toBe(21);
  });
});

describe("totalen volgen de lijnen in de aankoopfactuureditor", () => {
  type Doc = { lines: PurchaseLine[]; net: number; vat: number; total: number };
  const line = (o: Partial<PurchaseLine> = {}): PurchaseLine => ({ description: "Buis", quantity: 2, unit: "st", unitPrice: 10, amount: 20, vatRate: 21, vat: 4.2, total: 24.2, ...o });
  const doc = (lines: PurchaseLine[] = [line()]): Doc => ({ lines, ...purchaseLineSums(lines) });
  const edit = (d: Doc, i: number, patch: Partial<PurchaseLine>) => applyPurchaseLines(d, d.lines.map((l, n) => (n === i ? editPurchaseLine(l, patch) : l)));
  const blank: PurchaseLine = { description: "", quantity: 1, unit: "st", unitPrice: 0, amount: 0 };
  const totals = (d: Doc) => ({ net: d.net, vat: d.vat, total: d.total });

  it("een blanco nieuwe lijn verandert niets tot ze ingevuld is, daarna telt ze mee", () => {
    let d = applyPurchaseLines(doc(), [...doc().lines, blank]);
    expect(totals(d)).toEqual({ net: 20, vat: 4.2, total: 24.2 });
    d = edit(d, 1, { unitPrice: 50 });
    expect(totals(d)).toEqual({ net: 70, vat: 4.2, total: 74.2 }); // geen btw-tarief: btw niet geraden
    d = edit(d, 1, { vatRate: 21 });
    expect(totals(d)).toEqual({ net: 70, vat: 14.7, total: 84.7 });
    d = edit(d, 1, { quantity: 3 });
    expect(totals(d)).toEqual({ net: 170, vat: 35.7, total: 205.7 });
  });

  it("aantal en prijs wijzigen herrekent lijn en document", () => {
    let d = edit(doc(), 0, { quantity: 3 });
    expect(d.lines[0]).toMatchObject({ amount: 30, vat: 6.3, total: 36.3 });
    d = edit(d, 0, { unitPrice: 12.5 });
    expect(totals(d)).toEqual({ net: 37.5, vat: 7.88, total: 45.38 });
  });

  it("verwijderen haalt de lijn uit de totalen", () => {
    const d = doc([line(), line({ quantity: 1, unitPrice: 100, amount: 100, vat: 21, total: 121 })]);
    expect(totals(applyPurchaseLines(d, d.lines.slice(1)))).toEqual({ net: 100, vat: 21, total: 121 });
  });

  it("0% en 21% en een leeg tarief", () => {
    let d = edit(doc(), 0, { vatRate: 0 });
    expect(totals(d)).toEqual({ net: 20, vat: 0, total: 20 });
    d = edit(d, 0, { vatRate: 21 });
    expect(totals(d)).toEqual({ net: 20, vat: 4.2, total: 24.2 });
    d = edit(d, 0, { vatRate: null });
    expect(d.lines[0]).toMatchObject({ vatRate: null, vat: null, total: null });
    expect(totals(d)).toEqual({ net: 20, vat: 0, total: 20 });
  });

  it("korting wordt één keer toegepast, ook na een prijswijziging", () => {
    const discounted = setPurchaseLineDiscount(line({ quantity: 1, unitPrice: 100, amount: 100, vat: 21, total: 121 }), 10, "percent");
    let d = applyPurchaseLines(doc([line({ quantity: 1, unitPrice: 100, amount: 100, vat: 21, total: 121 })]), [discounted]);
    expect(totals(d)).toEqual({ net: 90, vat: 18.9, total: 108.9 });
    d = edit(d, 0, { quantity: 2 });
    expect(d.lines[0]).toMatchObject({ amount: 180, discountBase: 200, discountAmount: 20, discountPercent: 10 });
    expect(totals(d)).toEqual({ net: 180, vat: 37.8, total: 217.8 });
    const fixed = setPurchaseLineDiscount(line({ quantity: 1, unitPrice: 100, amount: 100 }), 15, "amount");
    expect(editPurchaseLine(fixed, { quantity: 2 })).toMatchObject({ amount: 185, discountBase: 200, discountAmount: 15 });
  });

  it("een uitdrukkelijk negatieve lijn verlaagt het totaal en krijgt geen korting", () => {
    let d = applyPurchaseLines(doc(), [...doc().lines, blank]);
    d = edit(d, 1, { vatRate: 21 });
    d = edit(d, 1, { unitPrice: -5 });
    expect(d.lines[1]).toMatchObject({ amount: -5, vat: -1.05, total: -6.05 });
    expect(totals(d)).toEqual({ net: 15, vat: 3.15, total: 18.15 });
    expect(editPurchaseLine({ ...line({ unitPrice: -10, amount: -20 }), discountPercent: 10 }, { quantity: 1 }).amount).toBe(-10);
  });

  it("een zelf ingevuld netto blijft staan bij aantal of prijs, tot je uitdrukkelijk herberekent", () => {
    let d = edit(doc(), 0, { amount: 19.5 });
    expect(totals(d)).toEqual({ net: 19.5, vat: 4.1, total: 23.6 });
    expect(purchaseLineNetIsManual(d.lines[0]!)).toBe(true);
    d = edit(d, 0, { quantity: 5 });
    expect(d.lines[0]!.amount).toBe(19.5);
    expect(totals(d)).toEqual({ net: 19.5, vat: 4.1, total: 23.6 });
    d = applyPurchaseLines(d, [purchaseLineFromFormula(d.lines[0]!)]);
    expect(totals(d)).toEqual({ net: 50, vat: 10.5, total: 60.5 });
    // ingelezen lijn zonder stukprijs: het netto van het document is het anker
    expect(editPurchaseLine(line({ quantity: 1, unitPrice: 0, amount: 50 }), { quantity: 4 }).amount).toBe(50);
  });

  it("een zelf ingevuld netto trekt een bestaande korting niet nog eens af", () => {
    const discounted = setPurchaseLineDiscount(line({ quantity: 1, unitPrice: 100, amount: 100 }), 10, "percent");
    const typed = editPurchaseLine(discounted, { amount: 85 });
    expect(typed).toMatchObject({ amount: 85, discountAmount: 10, discountBase: 95, discountPercent: null });
    expect(setPurchaseLineDiscount(typed, 10, "amount").amount).toBe(85);
  });

  it("een afwijking van het document blijft op de cent bewaard", () => {
    const source: Doc = { lines: [line()], net: 20, vat: 4.21, total: 24.22 }; // document rondt anders af
    expect(purchaseTotalsDeviation(source)).toEqual({ net: 0, vat: 0.01, total: 0.02 });
    let d = edit(source, 0, { quantity: 4 });
    expect(totals(d)).toEqual({ net: 40, vat: 8.41, total: 48.42 });
    expect(purchaseTotalsDeviation(d)).toEqual({ net: 0, vat: 0.01, total: 0.02 });
    d = applyPurchaseLines(d, [...d.lines, blank]);
    d = applyPurchaseLines(d, d.lines.slice(0, 1));
    expect(totals(d)).toEqual({ net: 40, vat: 8.41, total: 48.42 });
    // een handmatig getypt totaal gedraagt zich net zo
    const manual = edit({ ...doc(), total: 25 }, 0, { unitPrice: 20 });
    expect(totals(manual)).toEqual({ net: 40, vat: 8.4, total: 49.2 });
    expect(purchaseTotalsDeviation(doc())).toBeNull();
  });

  it("ingelezen lijnbedragen worden niet stil herschreven", () => {
    const imported = line({ vat: 4.19, total: 24.19 });
    const d: Doc = { lines: [imported, line()], net: 40, vat: 8.39, total: 48.39 };
    const after = edit(d, 1, { quantity: 3 });
    expect(after.lines[0]).toEqual(imported);
    expect(totals(after)).toEqual({ net: 50, vat: 10.49, total: 60.49 });
  });

  it("omschrijving, eenheid en rekening veranderen geen bedragen", () => {
    const imported = line({ vat: 4.19, total: 24.19 });
    const d: Doc = { lines: [imported], net: 20, vat: 4.21, total: 24.3 };
    const after = edit(edit(edit(d, 0, { description: "Andere tekst" }), 0, { account: "604000" }), 0, { unit: "m" });
    expect(totals(after)).toEqual(totals(d));
    expect(after.lines[0]).toEqual({ ...imported, description: "Andere tekst", account: "604000", unit: "m" });
  });

  it("creditnota-lijnen houden hun teken", () => {
    const d = doc([line({ unitPrice: -10, amount: -20, vat: -4.2, total: -24.2 })]);
    expect(totals(edit(d, 0, { quantity: 3 }))).toEqual({ net: -30, vat: -6.3, total: -36.3 });
  });
});
