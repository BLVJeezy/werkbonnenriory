import { describe, expect, it } from "vitest";
import { correctionSummary, dayReport, dayTraceCsv, entryMinutes, sliceEntry, weekBasis, weekDifference, weekStartOf, type RawEntry } from "./day-report";
import { planRecovery } from "./overtime-weeks";

// Verzonnen medewerkers en uren.
const E1 = "00000000-0000-4000-8000-0000000000e1", E2 = "00000000-0000-4000-8000-0000000000e2";
const entry = (id: string, clock_in: string, clock_out: string | null, employee_id = E1): RawEntry => ({ id, employee_id, clock_in, clock_out });
// 31 december 2026 23:55 tot 1 januari 2027 00:20, Belgische tijd (UTC+1).
const newYear = entry("raw-nye", "2026-12-31T22:55:00Z", "2026-12-31T23:20:00Z");

describe("jaarwissel 31 december → 1 januari", () => {
  it("is precies 25 minuten op één registratienummer", () => {
    expect(entryMinutes(newYear)).toBe(25);
    expect(weekBasis([newYear])).toEqual([{ employeeId: E1, weekStart: "2026-12-28", minutes: 25, entryIds: ["raw-nye"] }]);
  });
  it("toont 5 minuten op 31 december en 20 op 1 januari", () => {
    expect(sliceEntry(newYear).map((s) => [s.day, s.minutes, s.carriedIn])).toEqual([["2026-12-31", 5, false], ["2027-01-01", 20, true]]);
    const report = dayReport([newYear], { from: "2026-12-31", to: "2027-01-01" });
    expect(report.rows.map((r) => [r.day, r.minutes])).toEqual([["2026-12-31", 5], ["2027-01-01", 20]]);
    expect(report.rows.every((r) => r.entryIds.length === 1 && r.entryIds[0] === "raw-nye")).toBe(true);
  });
  it("een rapport van alleen januari toont de 20 overgedragen minuten, niet 25 en niet 0", () => {
    const january = dayReport([newYear], { from: "2027-01-01", to: "2027-01-31" });
    expect(january.rows).toEqual([{ employeeId: E1, day: "2027-01-01", minutes: 20, carriedInMinutes: 20, entryIds: ["raw-nye"] }]);
    const csv = dayTraceCsv([newYear], { from: "2027-01-01", to: "2027-01-31" }).split("\r\n");
    expect(csv[1]).toBe(`${E1};2027-01-01;raw-nye;2026-12-31T22:55:00Z;2026-12-31T23:20:00Z;20;25;ja;2026-12-31;2026-12-28`);
  });
  it("de eerste weken van 2027 beginnen op maandag", () => {
    expect(weekStartOf("2027-01-01")).toBe("2026-12-28");
    expect(weekStartOf("2027-01-03")).toBe("2026-12-28");
    expect(weekStartOf("2027-01-04")).toBe("2027-01-04");
  });
});

describe("zomer- en wintertijd", () => {
  it("28 maart 2027: de nacht telt 23 uur, een registratie over het uur telt de echte minuten", () => {
    // 01:30 wintertijd tot 03:30 zomertijd is één echt uur.
    const spring = entry("dst-spring", "2027-03-28T00:30:00Z", "2027-03-28T01:30:00Z");
    expect(entryMinutes(spring)).toBe(60);
    const whole = entry("dst-day", "2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z"); // 00:00 tot 00:00 Belgische tijd
    expect(sliceEntry(whole)).toEqual([{ entryId: "dst-day", employeeId: E1, day: "2027-03-28", minutes: 23 * 60, carriedIn: false }]);
  });
  it("31 oktober 2027: de dag telt 25 uur en wordt niet over twee dagen gesmeerd", () => {
    const whole = entry("dst-autumn", "2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z");
    expect(sliceEntry(whole)).toEqual([{ entryId: "dst-autumn", employeeId: E1, day: "2027-10-31", minutes: 25 * 60, carriedIn: false }]);
  });
});

describe("meerdere sessies, pauze en open registratie", () => {
  const morning = entry("m", "2027-01-05T07:00:00Z", "2027-01-05T11:00:00Z");
  const afternoon = entry("a", "2027-01-05T11:30:00Z", "2027-01-05T15:45:00Z");
  const open = entry("o", "2027-01-06T07:00:00Z", null);
  it("telt alleen de gewerkte minuten: de pauze tussen twee sessies telt niet", () => {
    const { rows } = dayReport([morning, afternoon], { from: "2027-01-05", to: "2027-01-05" });
    expect(rows).toEqual([{ employeeId: E1, day: "2027-01-05", minutes: 240 + 255, carriedInMinutes: 0, entryIds: ["m", "a"] }]);
  });
  it("toont een open registratie apart en verzint geen einde", () => {
    const report = dayReport([morning, open], { from: "2027-01-05", to: "2027-01-07" });
    expect(report.open).toEqual([{ entryId: "o", employeeId: E1, day: "2027-01-06", clockIn: "2027-01-06T07:00:00Z" }]);
    expect(report.rows.map((r) => r.day)).toEqual(["2027-01-05"]);
    expect(weekBasis([morning, open])[0]?.minutes).toBe(240);
    expect(dayTraceCsv([open], { from: "2027-01-06", to: "2027-01-06" })).toContain(`${E1};2027-01-06;o;2027-01-06T07:00:00Z;;;;nee`);
  });
  it("houdt medewerkers uit elkaar", () => {
    const { rows } = dayReport([morning, entry("b", "2027-01-05T08:00:00Z", "2027-01-05T09:00:00Z", E2)], { from: "2027-01-05", to: "2027-01-05" });
    expect(rows.map((r) => [r.employeeId, r.minutes])).toEqual([[E1, 240], [E2, 60]]);
  });
  it("de som van de dagstukken is altijd exact de registratie, ook met seconden", () => {
    const odd = entry("odd", "2027-02-01T22:59:31Z", "2027-02-02T07:14:29Z");
    expect(sliceEntry(odd).reduce((n, s) => n + s.minutes, 0)).toBe(entryMinutes(odd));
  });
});

describe("loonbasis per week, nooit per dag", () => {
  it("een korte dag geeft geen tekort zolang de week klopt", () => {
    const week = [entry("d1", "2027-01-04T07:00:00Z", "2027-01-04T17:00:00Z"), entry("d2", "2027-01-05T07:00:00Z", "2027-01-05T13:00:00Z")];
    const basis = weekBasis(week);
    expect(basis).toHaveLength(1);
    expect(weekDifference(basis[0]?.minutes ?? 0, 16 * 60)).toEqual({ surplusMinutes: 0, deficitMinutes: 0 });
    expect(weekDifference(15 * 60, 16 * 60)).toEqual({ surplusMinutes: 0, deficitMinutes: 60 });
    expect(weekDifference(15 * 60, null)).toEqual({ surplusMinutes: 0, deficitMinutes: 0 });
  });
  it("terugnemen gaat nooit onder nul", () => {
    const weeks = [{ weekStart: "2027-01-04", openMinutes: 30 }, { weekStart: "2027-01-11", openMinutes: 20 }];
    expect(planRecovery(weeks, 50, 500).taken).toBe(50);
    expect(planRecovery(weeks, 0, 60)).toEqual({ rows: [], taken: 0 });
  });
});

describe("correctieverzoeken", () => {
  it("in behandeling telt niet mee; goedgekeurd telt één keer via de registratie", () => {
    const approvedEntry = entry("fix", "2027-01-07T07:00:00Z", "2027-01-07T08:00:00Z");
    const requests = [
      { id: "r1", employee_id: E1, clock_in: "2027-01-08T07:00:00Z", clock_out: "2027-01-08T09:30:00Z", status: "pending", approved_entry_id: null },
      { id: "r2", employee_id: E1, clock_in: "2027-01-07T07:00:00Z", clock_out: "2027-01-07T08:00:00Z", status: "approved", approved_entry_id: "fix" },
      { id: "r3", employee_id: E1, clock_in: "2027-01-09T07:00:00Z", clock_out: "2027-01-09T08:00:00Z", status: "rejected", approved_entry_id: null },
    ];
    const summary = correctionSummary(requests, [approvedEntry]);
    expect(summary.pending).toEqual([{ id: "r1", employeeId: E1, day: "2027-01-08", minutes: 150 }]);
    expect(summary.approvedCounted).toBe(1);
    expect(summary.approvedWithoutEntry).toEqual([]);
    expect(dayReport([approvedEntry], { from: "2027-01-07", to: "2027-01-09" }).rows.reduce((n, r) => n + r.minutes, 0)).toBe(60);
  });
});
