import { describe, expect, it } from "vitest";
import { companyProductGroups, linkedDashboardProduct, linkedProductLines, productRevenue, visibleCompanyProductGroups } from "./product-revenue";
import { appProductLines } from "./product-sales";
import { buildAnnualRevenueSummary } from "./dashboard-annual";

const products = [{ id: "calendar", name: "Scheurkalender Zinspiratie" }];
const lines = [
  { name: "Scheurkalender Zinspiratie\nEditie 2026", quantity: 2, amount: 49.90 },
  { name: "Scheurkalender Zinspiratie", quantity: -1, amount: -24.95 },
  { name: "Riostop", quantity: 1, amount: 105 },
];

describe("dashboard uses the active company's catalogue", () => {
  it("shows its own product and nets credit notes, never Riory's fixed groups", () => {
    const groups = companyProductGroups(products, false);
    expect(productRevenue(linkedProductLines(lines, products), groups)).toEqual([
      { key: "calendar", label: "Scheurkalender Zinspiratie", quantity: 1, amount: 24.95 },
    ]);
  });
  it("never accepts an ID from another catalogue, even with the same name", () => {
    expect(linkedDashboardProduct({ name: products[0]!.name, productId: "another-company" }, products)).toBeUndefined();
    expect(linkedProductLines(lines, [])).toEqual([]);
  });
  it("keeps ambiguous and unknown descriptions unlinked instead of guessing", () => {
    expect(linkedDashboardProduct({ name: "Scheurkalender" }, products)).toBeUndefined();
    expect(linkedDashboardProduct({ name: products[0]!.name }, [...products, { id: "duplicate", name: products[0]!.name }])).toBeUndefined();
  });
  it("retains Riory groups only for products actually present in Riory's catalogue", () => {
    expect(companyProductGroups([{ id: "r", name: "Riostop" }], true).map(g => g.key)).toEqual(["riostop"]);
    expect(companyProductGroups([], true)).toEqual([]);
  });
  it("replaces inherited Riory selections with own products but respects intentionally empty selections", () => {
    const groups = companyProductGroups(products, false);
    expect(visibleCompanyProductGroups(groups, ["cam32", "riostop"])).toEqual(groups);
    expect(visibleCompanyProductGroups(groups, [])).toEqual([]);
    expect(visibleCompanyProductGroups(groups, ["calendar"])).toEqual(groups);
  });
  it("retains stored product IDs and net snapshot amounts", () => {
    const sales = appProductLines([{ id: "i", number: "1", issue_date: "2026-11-10", kind: "factuur", lines: [{ product_id: "calendar", description: "Oude kalendernaam", quantity: 2, amount: 49.9 }] }], "2026-11-01", "2026-11-30");
    expect(linkedProductLines(sales, products)[0]).toMatchObject({ productId: "calendar", name: products[0]!.name, amount: 49.9 });
  });
  it("uses the same catalogue for top products and keeps unmatched revenue explicitly unassigned", () => {
    const summary = buildAnnualRevenueSummary({ year: 2026, sourceFilter: "all", metric: "revenue", products, home: false,
      appInvoices: [{ id: "i", number: "1", issue_date: "2026-11-10", kind: "factuur", status: "verzonden", net: 129.95, lines: lines.map(l => ({ ...l, description: l.name })) }], simplaInvoices: [],
    });
    expect(summary.slices.find(s => s.label === products[0]!.name)?.amountExVat).toBe(24.95);
    expect(summary.slices.find(s => s.label === "Niet toegewezen")?.amountExVat).toBe(105);
    expect(summary.slices.some(s => s.label.includes("Riostop"))).toBe(false);
  });
});
describe("dashboard met een volledige productlijst", () => {
  it("blijft vlot en geeft dezelfde bedragen bij 150 producten en 6000 factuurregels", async () => {
    const { companyProductGroups, linkedProductLines, productRevenue } = await import("./product-revenue");
    const products = Array.from({ length: 150 }, (_, i) => ({ id: `p${i}`, name: `Próduct  ${i}\nlange omschrijving` }));
    products.push({ id: "dubbel-a", name: "Dubbel" }, { id: "dubbel-b", name: "dubbel" });
    const lines = Array.from({ length: 6000 }, (_, i) => ({ name: i % 50 === 0 ? "Dubbel" : `product ${i % 150}`, quantity: 1, amount: 2, source: i % 2 ? "app" as const : "simpla" as const }));
    const started = performance.now();
    const groups = companyProductGroups(products, false);
    const linked = linkedProductLines(lines, products);
    const all = productRevenue(linked, groups);
    const app = productRevenue(linked.filter(l => l.source === "app"), groups);
    const elapsed = performance.now() - started;
    // Dubbelzinnige naam koppelt niet: 120 van de 6000 regels vallen weg.
    expect(linked).toHaveLength(5880);
    expect(all.reduce((s, g) => s + g.amount, 0)).toBe(11760);
    expect(all.find(g => g.key === "p1")?.amount).toBe(80);
    expect(app.reduce((s, g) => s + g.amount, 0)).toBe(6000);
    expect(all.find(g => g.key === "dubbel-a")?.amount).toBe(0);
    // Vroeger duurde dit tientallen seconden; ruime marge tegen trage testmachines.
    expect(elapsed).toBeLessThan(1500);
  });
});
