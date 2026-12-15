import { describe, expect, it } from "vitest";
import { keepGroupsTogether, moveGroup, moveLine } from "@/lib/quote-line-order";

const l = (id: string, group?: string) => ({ id, ...(group ? { group } : {}) });
const ids = (rows: { id: string }[]) => rows.map((r) => r.id).join(" ");
const lines = [l("a1", "A"), l("a2", "A"), l("b1", "B"), l("b2", "B"), l("los")];

describe("offertelijnen en titels van plaats wisselen", () => {
  it("wisselt twee lijnen onder dezelfde titel", () => {
    expect(ids(moveLine(lines, 0, 1))).toBe("a2 a1 b1 b2 los");
    expect(ids(moveLine(lines, 3, -1))).toBe("a1 a2 b2 b1 los");
  });
  it("laat een lijn nooit onder een andere titel belanden", () => {
    expect(moveLine(lines, 1, 1)).toBe(lines);
    expect(moveLine(lines, 2, -1)).toBe(lines);
    expect(moveLine(lines, 0, -1)).toBe(lines);
    expect(moveLine(lines, 4, 1)).toBe(lines);
  });
  it("verplaatst een titel met al zijn lijnen", () => {
    expect(ids(moveGroup(lines, "B", -1))).toBe("b1 b2 a1 a2 los");
    expect(ids(moveGroup(lines, "A", 1))).toBe("b1 b2 a1 a2 los");
    expect(ids(moveGroup(lines, "B", 1))).toBe("a1 a2 los b1 b2");
  });
  it("doet niets bij de eerste titel omhoog of de laatste omlaag", () => {
    expect(moveGroup(lines, "A", -1)).toBe(lines);
    expect(moveGroup([l("a1", "A"), l("b1", "B")], "B", 1)).toHaveLength(2);
    expect(ids(moveGroup([l("a1", "A"), l("b1", "B")], "B", 1))).toBe("a1 b1");
  });
  it("houdt lijnen van dezelfde titel bij elkaar zonder de gekozen volgorde te wijzigen", () => {
    expect(ids(keepGroupsTogether([l("b1", "B"), l("a1", "A"), l("los"), l("b2", "B")]))).toBe("b1 b2 a1 los");
    expect(keepGroupsTogether(lines)).toBe(lines);
  });
});
