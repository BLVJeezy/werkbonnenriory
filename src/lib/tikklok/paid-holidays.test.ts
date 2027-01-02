import { describe, expect, it } from "vitest";
import { belgianHolidays, calendarHolidays, calculatePaidHolidays, holidayParametersSchema } from "./paid-holidays";
const input = { period: "2026-11", eligible: true, monthly: false, hourlyRate: 17.17, startDate: "2026-08-31", variable: false, current: { weekly_hours: 36.5, daily_schedule: { mon: 7.3, tue: 7.3, wed: 7.3, thu: 7.3, fri: 7.3, sat: 0, sun: 0 } }, history: [], parameters: [], workedDates: [] };
describe("Belgische betaalde feestdagen", () => {
  it("bevat alle tien wettelijke feestdagen van 2026", () => {
    expect(belgianHolidays(2026).map((h) => h.date)).toEqual(["2026-01-01", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-07-21", "2026-08-15", "2026-11-01", "2026-11-11", "2026-12-25"]);
    expect(belgianHolidays(2027).find((h) => h.name === "Paasmaandag")?.date).toBe("2027-03-29");
  });
  it("betaalt 11 november aan normaal uurloon", () => { const r = calculatePaidHolidays(input); expect(r.minutes).toBe(438); expect(r.gross).toBe(125.34); });
  it("betaalt een vervangingsdag eenmaal", () => {
    const r = calculatePaidHolidays({ ...input, parameters: [{ holidayDate: "2026-11-01", replacementDate: "2026-11-02", hours: null, amount: null }] });
    expect(r.lines.map((l) => l.date)).toEqual(["2026-11-02", "2026-11-11"]); expect(r.gross).toBe(250.68);
  });
  it("gebruikt de historische daguren", () => {
    const r = calculatePaidHolidays({ ...input, history: [{ effective_from: "2026-08-31", weekly_hours: 24, daily_schedule: { wed: 4 } }, { effective_from: "2026-11-12", weekly_hours: 36.5, daily_schedule: { wed: 7.3 } }] });
    expect(r.minutes).toBe(240); expect(r.gross).toBe(68.68);
  });
  it("vraagt bevestiging voor variabele roosters", () => {
    expect(calculatePaidHolidays({ ...input, variable: true }).gross).toBe(0);
    expect(calculatePaidHolidays({ ...input, variable: true, parameters: [{ holidayDate: "2026-11-11", replacementDate: null, hours: null, amount: 100 }] }).gross).toBe(100);
  });
  it("telt een feestdag niet dubbel bij vast maandloon", () => { expect(calculatePaidHolidays({ ...input, monthly: true }).gross).toBe(0); });
  it("sluit niet-vaste werknemers en dagen vóór indiensttreding uit", () => {
    expect(calculatePaidHolidays({ ...input, eligible: false }).minutes).toBe(0);
    expect(calculatePaidHolidays({ ...input, startDate: "2026-11-12" }).minutes).toBe(0);
  });
  it("voegt niet automatisch feestdagloon bij reeds gewerkte feestdagen", () => { expect(calculatePaidHolidays({ ...input, workedDates: ["2026-11-11"] }).gross).toBe(0); });
  it("weigert dubbele feestdagen en ongeldige vervangingsdatums", () => {
    expect(holidayParametersSchema.safeParse([{ holidayDate: "2026-11-11", replacementDate: "2027-01-01" }]).success).toBe(false);
    expect(holidayParametersSchema.safeParse([{ holidayDate: "2026-11-11" }, { holidayDate: "2026-11-11" }]).success).toBe(false);
  });
});
import { paidHolidayDates } from "./paid-holidays";
describe("paidHolidayDates", () => {
  it("telt 11/11 en de vervangingsdag 2/11 als betaalde feestdag", () => {
    const isHoliday = paidHolidayDates([{ holidayDate: "2026-11-01", replacementDate: "2026-11-02" }]);
    expect(isHoliday("2026-11-11")).toBe(true);
    expect(isHoliday("2026-11-02")).toBe(true);
    expect(isHoliday("2026-11-01")).toBe(false);
    expect(isHoliday("2026-11-03")).toBe(false);
  });
});

describe("feestdagen in de kalender", () => {
  const official = (year: number) => calendarHolidays(`${year}-01-01`, `${year}-12-31`);
  it("toont de tien wettelijke feestdagen op hun echte datum, ook in het weekend", () => {
    expect(official(2027).map((h) => [h.date, h.name])).toEqual([
      ["2027-01-01", "Nieuwjaar"], ["2027-03-29", "Paasmaandag"], ["2027-05-01", "Dag van de Arbeid"], ["2027-05-06", "Hemelvaart"], ["2027-05-17", "Pinkstermaandag"],
      ["2027-07-21", "Nationale feestdag"], ["2027-08-15", "Tenhemelopneming"], ["2027-11-01", "Allerheiligen"], ["2027-11-11", "Wapenstilstand"], ["2027-12-25", "Kerstmis"],
    ]);
    expect([2026, 2028].map((y) => official(y).slice(1, 5).map((h) => h.date))).toEqual([["2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25"], ["2028-04-17", "2028-05-01", "2028-05-25", "2028-06-05"]]);
    expect(calendarHolidays("2026-12-28", "2027-01-31").map((h) => h.date)).toEqual(["2027-01-01"]);
  });
  it("zet alleen een ingevulde vervangingsdag apart en leidt er zelf geen af", () => {
    expect(official(2026).filter((h) => h.kind === "replacement")).toEqual([]);
    const params = [{ holidayDate: "2026-11-01", replacementDate: "2026-11-02" }, { holidayDate: "2026-11-11", replacementDate: null }];
    expect(calendarHolidays("2026-11-01", "2026-11-30", params).map((h) => h.text)).toEqual(["Feestdag: Allerheiligen (vervangen door 02/11/2026)", "Vervangingsdag voor Allerheiligen (01/11/2026)", "Feestdag: Wapenstilstand"]);
  });
});
