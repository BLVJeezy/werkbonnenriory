import { describe, expect, it } from "vitest";
import { cardTransactionDate, isCardText, mentionsNumber, referencedDocs, sameName, structuredReferences } from "./payment-evidence";

const docs = ["20261030", "20261052", "2045", "2026"].map((number) => ({ id: number, number }));
const owner = (text: string, list = docs) => { const r = referencedDocs(text, list); return r.kind === "document" ? r.docs.map((d) => d.number) : r.kind; };

describe("waar een mededeling naar verwijst", () => {
  it("gestructureerde mededeling in elke schrijfwijze, los van het eigen rekeningnummer", () => {
    for (const t of ["002026103058 · BE52001907467109", "+++002/0261/03058+++", "***002/0261/03058***", "002/0261/03058"]) expect(owner(t), t).toEqual(["20261030"]);
    expect(structuredReferences("BE52001907467109")).toEqual([]);
  });
  it("een kort factuurnummer dat toevallig in een langere reeks zit, telt niet", () => {
    expect(owner("002026104553")).toBe("onbekend");
    expect(owner("betaling 31/12/2026")).toBe("geen");
    expect(owner("BE52204500001234")).toBe("geen");
    expect(owner("factuur 2045")).toEqual(["2045"]);
    expect(owner("000000204508")).toEqual(["2045"]);
  });
  it("een fout controlegetal of een tegenstrijdig nummer is geen bewijs", () => {
    expect(owner("002026103059")).toBe("onbekend");
    expect(owner("002026103058 factuur 20261052")).toBe("tegenstrijdig");
    expect(owner("002026103058", [{ id: "a", number: "20261030" }, { id: "b", number: "20261030" }])).toBe("tegenstrijdig");
  });
  it("factuurnummers zoals klanten ze schrijven", () => {
    for (const t of ["Factuurnr. 20261030", "FKT 20261030", "factuur 2026-1030", "cn20261030"]) expect(mentionsNumber(t, "20261030"), t).toBe(true);
    expect(mentionsNumber("dossier 120261030", "20261030")).toBe(false);
    expect(mentionsNumber("2023/2342", "2023/2342")).toBe(true);
  });
  it("kaartuitbetaling en de dag van de terminal", () => {
    expect(isCardText("STICHTING BEHEERDERDENGELDEN CCV", "AFREK. BANCONTACT")).toBe(true); expect(isCardText("EUROPABANK N.V.", "")).toBe(true); expect(isCardText("Accvanto NV", "huur")).toBe(false);
    expect(cardTransactionDate("AFREK. BANCONTACT TRANSACTIE DAT. 20261218 MREF. X")).toBe("2026-12-18");
    expect(cardTransactionDate("847a AFREK. CCV PAY DAT. 20261121/6325 AANT. 1")).toBe("2026-11-21");
    expect(cardTransactionDate("VISA-UID: 1 DD. 2026-dec-08   BRUTO: 432,54")).toBe("2026-12-08");
    expect(cardTransactionDate("DAT. 20261341")).toBeNull(); expect(cardTransactionDate("kaart")).toBeNull();
  });
  it("naam: hele woorden, geen algemene woorden", () => {
    expect(sameName("CARMANS-BUDO JAN + MIET", "Jan Carmans")).toBe(true); expect(sameName("VME residentie Zonnehof", "Residentie Maanhof")).toBe(false); expect(sameName("Petersen", "Peter Smid")).toBe(false);
  });
});
