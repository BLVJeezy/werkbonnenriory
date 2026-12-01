import { describe, expect, it } from "vitest";
import { planRecovery, recoveryNote, shortfallRows, weekLedger } from "./overtime-weeks";

// Verzonnen personen en weken; cijfers volgen de regels van Time Keeper Pro 59da15ae.
const week = (weekStart: string, worked: number, expected: number, extra = 0, current = false) => {
  const diff = worked - expected;
  return { weekStart, isCurrentWeek: current, workedMinutes: worked, expectedMinutes: expected, diffMinutes: diff, surplusMinutes: Math.max(0, diff), deficitMinutes: Math.max(0, -diff), extraMinutes: extra, openMinutes: Math.max(0, diff) + extra };
};
const A = { id: "a", name: "Testpersoon A" }, B = { id: "b", name: "Testpersoon B" };

describe("wekelijkse overuren", () => {
  it("meldt alleen afgesloten weken met een tekort, nieuwste eerst, met de bewaarde verklaring", () => {
    const rows = shortfallRows([
      { employee: A, weeks: [week("2030-01-07", 2000, 2280), week("2030-01-14", 2400, 2280), week("2030-01-21", 600, 2280, 0, true)] },
      { employee: B, weeks: [week("2030-01-14", 2100, 2280)] },
    ], [{ employee_id: "a", week_start: "2030-01-07", note: "Rijles" }, { employee_id: "b", week_start: "2030-01-07", note: "andere week" }]);
    expect(rows.map((r) => [r.employeeId, r.weekStart, r.deficitMinutes, r.note])).toEqual([["b", "2030-01-14", 180, null], ["a", "2030-01-07", 280, "Rijles"]]);
  });

  it("een week met te weinig uren trekt niets van het saldo af", () => {
    const ledger = weekLedger([week("2030-01-07", 2000, 2280), week("2030-01-14", 2400, 2280)], "weekly", 0, 0);
    expect(ledger.map((r) => [r.week.weekStart, r.earned, r.open])).toEqual([["2030-01-07", 0, 0], ["2030-01-14", 120, 120]]);
  });

  it("boekt teruggenomen en uitbetaalde uren eerst van de oudste weken af; open telt op tot het saldo", () => {
    const weeks = [week("2030-01-21", 2460, 2280), week("2030-01-07", 2400, 2280), week("2030-01-14", 2340, 2280, 30)];
    const ledger = weekLedger(weeks, "weekly", 100, 60);
    expect(ledger.map((r) => [r.week.weekStart, r.earned, r.handled, r.open])).toEqual([["2030-01-07", 120, 120, 0], ["2030-01-14", 90, 40, 50], ["2030-01-21", 180, 0, 180]]);
    expect(ledger.reduce((n, r) => n + r.open, 0)).toBe(120 + 90 + 180 - 160);
  });

  it("telt de lopende week alleen mee bij weekberekening en een positief verschil", () => {
    const weeks = [week("2030-01-07", 2400, 2280), week("2030-01-14", 2400, 2280, 0, true), week("2030-01-21", 100, 2280, 0, true)];
    expect(weekLedger(weeks, "weekly", 0, 0).map((r) => r.week.weekStart)).toEqual(["2030-01-07", "2030-01-14"]);
    expect(weekLedger(weeks, "daily", 0, 0).map((r) => r.week.weekStart)).toEqual(["2030-01-07"]);
  });

  it("neemt terug over de oudste open weken en nooit meer dan het saldo", () => {
    const weeks = [{ weekStart: "2030-01-14", openMinutes: 90 }, { weekStart: "2030-01-07", openMinutes: 120 }, { weekStart: "2030-01-21", openMinutes: 0 }];
    expect(planRecovery(weeks, 210, 150)).toEqual({ rows: [{ weekStart: "2030-01-07", minutes: 120 }, { weekStart: "2030-01-14", minutes: 30 }], taken: 150 });
    expect(planRecovery(weeks, 210, null).taken).toBe(210);
    expect(planRecovery(weeks, 210, 9999).taken).toBe(210); // saldo wordt nooit negatief
    expect(planRecovery(weeks, 100, 9999).taken).toBe(100); // begrensd door het saldo, niet door de weken
    expect(planRecovery(weeks, 0, 60)).toEqual({ rows: [], taken: 0 });
  });

  it("noteert een afgetrokken tekort leesbaar in het weeklogboek", () => {
    expect(recoveryNote("Rijles", 125)).toBe("Rijles · 2u 05m van saldo afgetrokken");
    expect(recoveryNote(null, 60)).toBe("Tekort · 1u 00m van saldo afgetrokken");
  });
});
