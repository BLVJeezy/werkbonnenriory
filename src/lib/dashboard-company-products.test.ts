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