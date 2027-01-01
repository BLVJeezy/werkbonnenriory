import { afterEach, describe, expect, it, vi } from "vitest";
import { checkClock, sliceMinutes, type ClockEntry } from "./clock-checks";
import { buildMonthReport, hoursDecimal, hoursMinutes, isoWeekOf, monthGrid, type MonthReportInput } from "./month-report";
import { brusselsMidnight } from "@/lib/employee-portal";
import { addDays } from "./overtime-rules";
import { fakeDb } from "@/test/tikklok-fake-db";
import { buildOvertime } from "./hr.functions";

// Verzonnen medewerker en uren. Alle tijden hieronder zijn Belgische klokuren.
const at = (day: string, time: string) => {
  const [h = 0, m = 0] = time.split(":").map(Number);
  // Overdag ligt de verschuiving van de dag zelf al vast; rond middernacht gebruiken de tests UTC.
  const noon = Date.parse(brusselsMidnight(addDays(day, 1))) - 24 * 3_600_000;
  return new Date(noon + (h * 60 + m) * 60_000).toISOString();
};
let n = 0;
const shift = (day: string, from: string, to: string | null): ClockEntry => ({ id: `e${++n}`, clock_in: at(day, from), clock_out: to ? at(day, to) : null });
const week = (monday: string, hours: number[]) => hours.flatMap((h, i) => (h ? [shift(addDays(monday, i), "08:00", `${8 + Math.floor(h)}:${String(Math.round((h % 1) * 60)).padStart(2, "0")}`)] : []));
const EIGHT = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
const profile = { weekly_hours: 40, daily_schedule: EIGHT as unknown, employment_start_date: "2025-01-01", overtime_calculation_mode: "daily", employment_status: "active" };
const base = (over: Partial<MonthReportInput> = {}): MonthReportInput => ({
  now: "2027-06-15T10:00:00Z", month: "2027-02", employee: { id: "p1", name: "Test Persoon", active: true }, profile,
  history: [], entries: [], absences: [], leaveRequests: [], timeRequests: [], incidents: [], adjustments: [], explainedWeeks: [], holidayParameters: [], contracts: [], balance: null, ...over,
});
const full = [8, 8, 8, 8, 8];
const fourWeeks = (first = full) => [...week("2027-02-01", first), ...week("2027-02-08", full), ...week("2027-02-15", full), ...week("2027-02-22", full)];
const report = (over: Partial<MonthReportInput> = {}) => buildMonthReport(base(over));
const day = (r: ReturnType<typeof report>, date: string) => r.weeks.flatMap((w) => w.days).find((d) => d.date === date)!;
const codes = (r: ReturnType<typeof report>, level = "check") => r.warnings.filter((w) => w.level === level).map((w) => w.code);
afterEach(() => vi.useRealTimers());

describe("weergave in decimalen en in uren en minuten", () => {
  it("rekent met hele minuten", () => {
    expect([hoursDecimal(450), hoursMinutes(450)]).toEqual(["7,50 u", "7u30"]);
    expect([hoursDecimal(25), hoursMinutes(25)]).toEqual(["0,42 u", "0u25"]);
    const [entry] = [shift("2027-02-01", "09:00", "10:30")];
    const r = report({ entries: [entry!] });
    expect(hoursDecimal(day(r, "2027-02-01").workedMinutes)).toBe("1,50 u");
  });
  it("telt minuten op, geen afgeronde decimalen", () => {
    // Drie keer 20 minuten is exact 1 uur; 3 × 0,33 zou 0,99 geven.
    const r = report({ entries: [shift("2027-02-01", "08:00", "08:20"), shift("2027-02-02", "08:00", "08:20"), shift("2027-02-03", "08:00", "08:20")] });
    expect(hoursDecimal(r.month_totals.workedMinutes)).toBe("1,00 u");
  });
});

describe("weekbeoordeling", () => {
  it("is groen bij genoeg uren en rood bij te weinig in een afgesloten week", () => {
    expect(report({ entries: fourWeeks() }).weeks.map((w) => w.status)).toEqual(["ok", "ok", "ok", "ok"]);
    const short = report({ entries: fourWeeks([8, 8, 8, 8, 6]) });
    expect(short.weeks[0]).toMatchObject({ status: "short", shortMinutes: 120, overMinutes: 0 });
    expect(day(short, "2027-02-05")).toMatchObject({ shortMinutes: 120, overMinutes: 0 });
    expect(short.month_totals.shortMinutes).toBe(120);
  });
  it("heft een lange en een korte dag in dezelfde week op, zoals het saldo", () => {
    const r = report({ entries: fourWeeks([10, 6, 8, 8, 8]) });
    expect(day(r, "2027-02-01").overMinutes).toBe(120);
    expect(day(r, "2027-02-02").shortMinutes).toBe(120);
    expect(r.weeks[0]).toMatchObject({ status: "ok", overMinutes: 0, shortMinutes: 0 });
  });
  it("telt overuren per week in beide berekeningen", () => {
    for (const mode of ["daily", "weekly"]) {
      const r = report({ entries: fourWeeks([10, 8, 8, 8, 8]), profile: { ...profile, overtime_calculation_mode: mode } });
      expect(r.mode).toBe(mode);
      expect(r.weeks[0]).toMatchObject({ status: "ok", overMinutes: 120 });
      expect(r.month_totals.overMinutes).toBe(120);
    }
  });
  it("oordeelt niet over een lopende of toekomstige week", () => {
    const r = report({ now: "2027-02-10T18:00:00Z", entries: [...week("2027-02-01", full), ...week("2027-02-08", [8, 8, 8])] });
    expect(r.weeks.map((w) => w.status)).toEqual(["ok", "running", "upcoming", "upcoming"]);
    expect(r.weeks[1]?.shortMinutes).toBeNull();
    expect(day(r, "2027-02-11").shortMinutes).toBeNull();
    expect(r.month_totals.shortMinutes).toBe(0);
  });
});

describe("afwezigheid", () => {
  const absence = (absence_type: string, status = "approved", d = "2027-02-05", to = d) => [{ id: "a1", absence_type, starts_on: d, ends_on: to, status }];
  it("dekt goedgekeurde ziekte en verlof apart van gewerkte tijd", () => {
    for (const [type, label] of [["sick", "Ziekte"], ["vacation", "Verlof"], ["unpaid", "Onbetaald verlof"], ["other", "Gewettigd afwezig"]] as const) {
      const r = report({ entries: fourWeeks([8, 8, 8, 8, 0]), absences: absence(type) });
      expect(r.weeks[0]).toMatchObject({ status: "ok", overMinutes: 0, shortMinutes: 0 });
      expect(day(r, "2027-02-05")).toMatchObject({ workedMinutes: 0, coveredMinutes: 480, shortMinutes: 0, labels: [{ text: label }] });
      expect(r.month_totals).toMatchObject({ workedMinutes: 152 * 60, coveredMinutes: 480 });
    }
  });
  it("maakt van verlof nooit overuren", () => {
    const r = report({ entries: fourWeeks([10, 8, 8, 8, 0]), absences: absence("vacation") });
    expect(r.weeks[0]).toMatchObject({ status: "ok", overMinutes: 0 });
    expect(r.weeks[0]?.notes.join()).toContain("levert geen overuren op");
  });
  it("laat een niet-goedgekeurde aanvraag nakijken in plaats van groen of rood", () => {
    const pending = report({ entries: fourWeeks([8, 8, 8, 8, 0]), leaveRequests: [{ id: "r", request_type: "vacation", starts_on: "2027-02-05", ends_on: "2027-02-05", hours: null, status: "pending", absence_id: null }] });
    expect(pending.weeks[0]).toMatchObject({ status: "check", shortMinutes: null });
    expect(day(pending, "2027-02-05")).toMatchObject({ coveredMinutes: 0, shortMinutes: null });
    expect(report({ entries: fourWeeks([8, 8, 8, 8, 0]), absences: absence("sick", "planned") }).weeks[0]?.status).toBe("check");
    expect(report({ entries: fourWeeks([8, 8, 8, 8, 0]), absences: absence("sick", "rejected") }).weeks[0]?.status).toBe("short");
  });
  it("een ziekmelding zonder goedgekeurde periode wordt een waarschuwing", () => {
    const incidents = [{ id: "i", incident_type: "sick", occurred_on: "2027-02-05", ends_on: "2027-02-05" }];
    expect(codes(report({ entries: fourWeeks([8, 8, 8, 8, 0]), incidents }))).toEqual(["sick-report"]);
    expect(codes(report({ entries: fourWeeks([8, 8, 8, 8, 0]), incidents, absences: absence("sick") }))).toEqual([]);
  });
  it("waarschuwt bij gewerkte uren op een ziektedag", () => {
    const r = report({ entries: fourWeeks(), absences: absence("sick") });
    expect(codes(r)).toEqual(["worked-absent"]);
    expect(r.weeks[0]?.status).toBe("check");
  });
  it("recuperatie dekt alleen het goedgekeurde aantal uren", () => {
    const leaveRequests = (hours: number | null) => [{ id: "r", request_type: "overtime_recovery", starts_on: "2027-02-05", ends_on: "2027-02-05", hours, status: "approved", absence_id: "a1" }];
    const some = report({ entries: fourWeeks([8, 8, 8, 8, 4]), absences: absence("vacation"), leaveRequests: leaveRequests(3) });
    expect(day(some, "2027-02-05")).toMatchObject({ coveredMinutes: 180, shortMinutes: 60, labels: [{ text: "Recuperatie" }] });
    expect(some.weeks[0]?.status).toBe("short");
    expect(codes(some, "note")).toContain("recovery-booking");
    expect(codes(report({ entries: fourWeeks([8, 8, 8, 8, 4]), absences: absence("vacation"), leaveRequests: leaveRequests(null) }))).toContain("recovery-hours");
  });
  it("vraagt geen uren op een feestdag en wel in het weekend als dat in het rooster staat", () => {
    const r = report({ month: "2027-01", entries: week("2027-01-04", full) });
    expect(day(r, "2027-01-01")).toMatchObject({ coveredMinutes: 480, shortMinutes: 0, labels: [{ text: "Feestdag: Nieuwjaar" }] });
    const saturday = report({ entries: [shift("2027-02-06", "08:00", "12:00")], profile: { ...profile, weekly_hours: 24, daily_schedule: { ...EIGHT, mon: 0, tue: 0, wed: 0, sat: 8 } } });
    expect(day(saturday, "2027-02-06")).toMatchObject({ scheduledMinutes: 480, shortMinutes: 240 });
  });
});

describe("rooster door de tijd", () => {
  const history = [
    { weekly_hours: 40, daily_schedule: EIGHT, effective_from: "2025-01-01" },
    { weekly_hours: 20, daily_schedule: { mon: 4, tue: 4, wed: 4, thu: 4, fri: 4, sat: 0, sun: 0 }, effective_from: "2027-02-15" },
  ];
  const now20 = { ...profile, weekly_hours: 20, daily_schedule: history[1]!.daily_schedule };
  it("oude weken houden het oude rooster", () => {
    const r = report({ profile: now20, history, entries: [...week("2027-02-01", full), ...week("2027-02-08", full), ...week("2027-02-15", [4, 4, 4, 4, 4]), ...week("2027-02-22", [4, 4, 4, 4, 4])] });
    expect(r.weeks.map((w) => [(w.full.scheduledMinutes ?? NaN) / 60, w.status])).toEqual([[40, "ok"], [40, "ok"], [20, "ok"], [20, "ok"]]);
  });
  it("waarschuwt wanneer het oude rooster ontbreekt", () => {
    expect(report({ profile: now20, history: history.slice(1), entries: fourWeeks() }).weeks.map((w) => w.status)).toEqual(["check", "check", "ok", "ok"]);
  });
  it("vraagt niets vóór de startdatum of na het contract", () => {
    const r = report({ profile: { ...profile, employment_start_date: "2027-02-10" }, contracts: [{ ends_on: "2027-02-23" }], entries: [...week("2027-02-08", [0, 0, 8, 8, 8]), ...week("2027-02-15", full), ...week("2027-02-22", [8, 8])] });
    expect(r.weeks.map((w) => [w.status, (w.full.scheduledMinutes ?? NaN) / 60])).toEqual([["none", 0], ["ok", 24], ["ok", 40], ["ok", 16]]);
  });
  it("zonder rooster geen oordeel, wel een waarschuwing", () => {
    for (const p of [null, { ...profile, weekly_hours: null, daily_schedule: null }]) {
      const r = report({ profile: p, entries: fourWeeks() });
      expect(codes(r)).toEqual(["no-schedule"]);
      expect(r.weeks.every((w) => w.status === "check" && w.overMinutes === null && w.shortMinutes === null)).toBe(true);
    }
  });
});

describe("kalender, jaarwissel en zomeruur", () => {
  it("volgt ISO-weken over het jaar en telt de maand maar één keer", () => {
    expect(isoWeekOf("2027-01-01")).toEqual({ week: 53, year: 2026 });
    expect(isoWeekOf("2027-01-04")).toEqual({ week: 1, year: 2027 });
    expect(monthGrid("2027-01")).toMatchObject({ gridStart: "2026-12-28", gridEnd: "2027-01-31" });
    const entries = week("2026-12-28", [8, 8, 8, 8, 0]);
    const december = report({ month: "2026-12", entries }), january = report({ month: "2027-01", entries });
    expect(december.month_totals.workedMinutes).toBe(32 * 60);
    expect(january.month_totals.workedMinutes).toBe(0);
    expect(january.weeks[0]).toMatchObject({ partial: true, isoWeek: 53, isoYear: 2026, full: { workedMinutes: 32 * 60 }, inMonth: { workedMinutes: 0 } });
  });
  it("splitst 23:55–00:20 op oudejaar in 5 en 20 minuten", () => {
    const entries = [{ id: "nye", clock_in: "2026-12-31T22:55:00Z", clock_out: "2026-12-31T23:20:00Z" }];
    const december = report({ month: "2026-12", entries }), january = report({ month: "2027-01", entries });
    expect([day(december, "2026-12-31").workedMinutes, day(december, "2027-01-01").workedMinutes]).toEqual([5, 20]);
    expect([december.month_totals.workedMinutes, january.month_totals.workedMinutes]).toEqual([5, 20]);
  });
  it("een nacht van zondag op maandag telt voor overuren in de week van het intikken", () => {
    const entries = [...fourWeeks(), { id: "night", clock_in: "2027-02-07T22:00:00Z", clock_out: "2027-02-08T01:00:00Z" }];
    const r = report({ entries });
    expect([day(r, "2027-02-07").workedMinutes, day(r, "2027-02-08").workedMinutes]).toEqual([60, 600]);
    expect(r.weeks.map((w) => w.overMinutes)).toEqual([180, 0, 0, 0]);
    expect(r.weeks[1]?.notes.join()).toContain("2u00 begon op zondag");
  });
  it("telt echte minuten bij de overgang naar zomer- en winteruur", () => {
    const at = (a: string, b: string) => sliceMinutes(Date.parse(a), Date.parse(b));
    expect(at("2027-03-27T23:00:00Z", "2027-03-28T22:00:00Z")).toEqual([{ day: "2027-03-28", minutes: 23 * 60 }]);
    expect(at("2027-10-30T22:00:00Z", "2027-10-31T23:00:00Z")).toEqual([{ day: "2027-10-31", minutes: 25 * 60 }]);
    const odd = at("2027-02-01T22:59:31Z", "2027-02-02T07:14:29Z");
    expect(odd.reduce((s, p) => s + p.minutes, 0)).toBe(Math.round((Date.parse("2027-02-02T07:14:29Z") - Date.parse("2027-02-01T22:59:31Z")) / 60_000));
  });
});

describe("fouten in registraties", () => {
  const NOW = Date.parse("2027-02-03T12:00:00Z");
  it("telt dubbele tijd één keer en bewaart de ruwe duur", () => {
    const a = shift("2027-02-01", "08:00", "12:00"), b = shift("2027-02-01", "11:00", "14:00"), c = shift("2027-02-01", "09:00", "10:00");
    const r = checkClock([b, a, c], NOW);
    expect(r.counted.reduce((s, e) => s + e.minutes, 0)).toBe(6 * 60);
    expect(r.counted.reduce((s, e) => s + e.rawMinutes, 0)).toBe(8 * 60);
    expect(r.warnings.map((w) => [w.code, w.days, w.entryIds])).toEqual([["overlap", ["2027-02-01"], [a.id, c.id]], ["overlap", ["2027-02-01"], [a.id, b.id]]]);
  });
  it("aansluitende registraties zijn geen overlapping", () => {
    expect(checkClock([shift("2027-02-01", "08:00", "12:00"), shift("2027-02-01", "12:00", "16:00")], NOW).warnings).toEqual([]);
  });
  it("onderscheidt nu werken van vergeten uit te tikken", () => {
    const today = shift("2027-02-03", "08:00", null), old = shift("2027-02-01", "08:00", null);
    expect(checkClock([today], NOW)).toMatchObject({ working: [{ id: today.id }], warnings: [] });
    expect(checkClock([old], NOW)).toMatchObject({ working: [], warnings: [{ code: "open", days: ["2027-02-01"] }] });
  });
  it("meldt ongeldige, toekomstige en te lange registraties", () => {
    expect(checkClock([{ id: "x", clock_in: at("2027-02-01", "10:00"), clock_out: at("2027-02-01", "10:00") }], NOW).warnings.map((w) => w.code)).toEqual(["invalid"]);
    expect(checkClock([shift("2027-02-05", "08:00", "09:00")], NOW).warnings.map((w) => w.code)).toEqual(["future"]);
    expect(checkClock([{ id: "y", clock_in: at("2027-02-01", "08:00"), clock_out: at("2027-02-02", "09:00") }], NOW).warnings.map((w) => w.code)).toEqual(["long"]);
  });
  it("een week met een open registratie is niet groen of rood", () => {
    const r = report({ entries: [...fourWeeks([8, 8, 8, 8, 0]), shift("2027-02-05", "08:00", null)] });
    expect(r.weeks[0]).toMatchObject({ status: "check", overMinutes: null, shortMinutes: null });
    expect(r.provisional).toBe(true);
  });
  it("past alles aan zodra de registratie verbeterd is", () => {
    const open = shift("2027-02-05", "08:00", null), rest = fourWeeks([8, 8, 8, 8, 0]);
    const fixed = report({ entries: [...rest, { ...open, clock_out: at("2027-02-05", "17:00") }] });
    expect(fixed.weeks[0]).toMatchObject({ status: "ok", overMinutes: 60 });
    expect(fixed.provisional).toBe(false);
  });
  it("een niet beoordeelde urenaanvraag telt niet mee maar wordt gemeld", () => {
    const r = report({ entries: fourWeeks([8, 8, 8, 8, 0]), timeRequests: [{ id: "q", clock_in: at("2027-02-05", "08:00"), clock_out: at("2027-02-05", "16:00"), status: "pending", approved_entry_id: null }] });
    expect(codes(r)).toEqual(["correction"]);
    expect(day(r, "2027-02-05").workedMinutes).toBe(0);
  });
});

describe("gelijk aan het bestaande overurensaldo", () => {
  const own = <T extends object>(rows: T[]) => rows.map((r, i) => ({ id: `r${i}`, ...r, employee_id: "p1" }));
  it("rekent elke week exact zoals buildOvertime, met correcties die apart blijven", async () => {
    vi.useFakeTimers({ now: new Date("2027-03-10T10:00:00Z"), toFake: ["Date"] });
    const entries = [...week("2027-02-01", [9, 8, 8, 8, 8]), ...week("2027-02-08", [8, 8, 8, 8, 4]), ...week("2027-02-15", [8, 8, 8, 9.5]), ...week("2027-02-22", full),
      { id: "nacht", clock_in: "2027-02-21T22:00:00Z", clock_out: "2027-02-22T00:30:00Z" }];
    const absences = [{ id: "s", absence_type: "sick", starts_on: "2027-02-19", ends_on: "2027-02-19", status: "approved" }];
    const adjustments = [
      { source_week: "2027-02-01", adjustment_type: "recovered", minutes: 30, leave_request_id: null },
      { source_week: "2027-02-01", adjustment_type: "paid", minutes: 15, leave_request_id: null },
      { source_week: "2027-02-08", adjustment_type: "extra", minutes: 60, leave_request_id: null },
    ];
    for (const mode of ["daily", "weekly"] as const) {
      const overtime = await buildOvertime(fakeDb({ tk_time_entries: own(entries), tk_overtime_adjustments: own(adjustments), tk_employee_absences: own(absences) }), "p1", 40, "2025-01-01", EIGHT, mode, true);
      const r = buildMonthReport(base({ now: "2027-03-10T10:00:00Z", profile: { ...profile, overtime_calculation_mode: mode }, entries, absences, adjustments, balance: overtime }));
      expect(r.weeks.map((w) => [w.weekStart, w.overMinutes, w.shortMinutes, w.extraMinutes, w.recoveredMinutes, w.paidMinutes]))
        .toEqual([...overtime.weeks].reverse().map((w) => [w.weekStart, w.surplusMinutes, w.deficitMinutes, w.extraMinutes, w.recoveredMinutes, w.paidMinutes]));
      // 60 + 240 opgebouwd + 60 toegevoegd − 30 − 15: één keer verrekend, niet per week opnieuw.
      expect(r.balance?.balanceMinutes).toBe(60 + 240 + 60 - 30 - 15);
    }
  });
});
