import { describe, expect, it } from "vitest";
import { PRODUCT_GROUPS, productRevenue, visibleProductGroups } from "./product-revenue";

describe("Zichtbare productgroepen", () => {
  it("toont standaard alle zes bestaande groepen", () => {
    expect(visibleProductGroups(null).map((group) => group.key)).toEqual(["cam32", "cam75", "cam125", "septisch", "regenput", "riostop"]);
  });
  it("selecteren verandert omzet, historische credits en classificatie niet", () => {
    const lines = [{ name: "Ledigen septische put", quantity: 2, amount: 100 }, { name: "Ledigen septische put", quantity: -1, amount: -20 }, { name: "Riostop", quantity: 1, amount: 50 }];
    expect(productRevenue(lines, visibleProductGroups(["septisch", "onbekend"]))).toEqual(productRevenue(lines, PRODUCT_GROUPS).filter((group) => group.key === "septisch"));
    expect(productRevenue(lines, visibleProductGroups(["septisch"]))[0]?.amount).toBe(80);
    expect(visibleProductGroups([])).toEqual([]);
  });
});