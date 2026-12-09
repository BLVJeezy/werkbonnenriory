import { describe, expect, it } from "vitest";
import { listCsv } from "./list-export";

describe("Lijstexport", () => {
  it("exporteert uitsluitend de aangeleverde zichtbare selectie", () => {
    const csv = listCsv(["Product", "Prijs"], [["Zichtbaar", 12.5]]);
    expect(csv).toBe('\uFEFF"Product";"Prijs"\r\n"Zichtbaar";"12.5"');
    expect(csv).not.toContain("Verborgen");
  });
  it("voorkomt spreadsheetformules en behoudt getallen en aanhalingstekens", () => {
    expect(listCsv(["Naam"], [['=HYPERLINK("test")'], [" +SUM(1)"], [-2]])).toBe('\uFEFF"Naam"\r\n"\'=HYPERLINK(""test"")"\r\n"\' +SUM(1)"\r\n"-2"');
  });
});