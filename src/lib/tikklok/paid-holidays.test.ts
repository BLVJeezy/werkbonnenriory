import { describe, expect, it } from "vitest";
import { belgianHolidays, calculatePaidHolidays, holidayParametersSchema } from "./paid-holidays";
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
