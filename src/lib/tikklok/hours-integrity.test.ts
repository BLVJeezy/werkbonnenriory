/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/test/tikklok-fake-db";

// Serverfuncties rechtstreeks aanroepbaar maken; de middleware blijft zichtbaar zodat de toegang mee getest wordt.
vi.mock("@tanstack/react-start", () => {
  const make = (middleware: unknown[] = [], validate: (v: unknown) => unknown = (v) => v): any => ({
    middleware: (list: unknown[]) => make([...middleware, ...list], validate),
    inputValidator: (fn: (v: unknown) => unknown) => make(middleware, fn),
    server: (fn: unknown) => ({ guard: fn }), client: () => make(middleware, validate),
    handler: (fn: (input: unknown) => unknown) => Object.assign((data: unknown, userId = ADMIN) => Promise.resolve().then(() => fn({ data: validate(data), context: { userId, supabase: db, claims: {} } })), { list: middleware }),
  });
  return { createServerFn: () => make(), createMiddleware: () => make() };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: "aangemeld" }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: new Proxy({}, { get: (_t, key) => (db as any)[key] }) }));

import { buildOvertime } from "./hr.functions";
import { getMonthReport, getClockWarnings } from "./month-report.functions";
import { loadMonthReport } from "./month-report.server";
import { addOvertimeAdjustment, deleteOvertimeAdjustment, getAdminOvertime, getOvertimeShortfalls, getReport, getSickNoteAlerts, recoverOvertime, reviewLeaveRequest } from "./admin.functions";
import { calculatePayrollMonth, markPayrollPaid } from "./payroll.functions";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { buildMonthReport } from "./month-report";

const ADMIN = "admin", HOME = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", P2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", C1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const EIGHT = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
const call = (fn: unknown, data: unknown, user?: string) => (fn as (d: unknown, u?: string) => Promise<any>)(data, user);
let db: ReturnType<typeof fakeDb>;
let n = 0;
const entry = (clock_in: string, clock_out: string | null, employee_id = P1, tenant_id = HOME) => ({ id: `t${++n}`, tenant_id, employee_id, clock_in, clock_out });
const hr = (employee_id: string, over = {}) => ({ id: employee_id, employee_id, tenant_id: HOME, weekly_hours: 40, daily_schedule: EIGHT, employment_start_date: "2026-01-01", overtime_calculation_mode: "weekly", employment_status: "active", is_contractor: false, ...over });
/** Week van 1 tot 5 februari 2027: 40 uren, met op dinsdag een tweede registratie die twee uur overlapt (+ 1 uur echt extra). */
const overlapWeek = () => [1, 2, 3, 4, 5].map((d) => entry(`2027-02-0${d}T07:00:00Z`, `2027-02-0${d}T15:00:00Z`)).concat(entry("2027-02-02T13:00:00Z", "2027-02-02T16:00:00Z"));
const seed = (tables: Record<string, any[]> = {}) => {
  db = fakeDb({
    tenants: [{ id: HOME, status: "open", is_home: true, created_at: "1" }, { id: OTHER, status: "open", is_home: false, created_at: "2" }],
    user_roles: [{ id: "r1", user_id: ADMIN, role: "admin", tenant_id: HOME }, { id: "r2", user_id: "vreemd", role: "admin", tenant_id: OTHER }, { id: "r3", user_id: "ploeg", role: "technician", tenant_id: HOME }],
    tk_employees: [{ id: P1, tenant_id: HOME, name: "Test Een", active: true }, { id: P2, tenant_id: OTHER, name: "Ander Bedrijf", active: true }, { id: C1, tenant_id: HOME, name: "Test Onderaannemer", active: true }],
    tk_employee_profiles: [hr(P1), hr(P2, { tenant_id: OTHER }), hr(C1, { is_contractor: true, weekly_hours: null, daily_schedule: null })],
    ...tables,
  }, [ADMIN, "vreemd"]);
};
const balance = (mode: "daily" | "weekly" = "weekly", start = "2026-01-01") => buildOvertime(db, P1, 40, start, EIGHT, mode, true);
beforeEach(() => { vi.useFakeTimers({ now: new Date("2027-02-10T10:00:00Z"), toFake: ["Date"] }); n = 0; seed(); });
afterEach(() => vi.useRealTimers());

describe("saldo en overlapping", () => {
  it("telt dubbele tijd één keer, in het saldo en in het maandrooster, en laat de registraties staan", async () => {
    seed({ tk_time_entries: overlapWeek() });
    const o = await balance();
    expect([o.overtimeMinutes, o.balanceMinutes]).toEqual([60, 60]);
    expect(o.suspect.map((s) => [s.code, s.days])).toEqual([["overlap", ["2027-02-02"]]]);
    const r = await call(getMonthReport, { employeeId: P1, month: "2027-02" });
    expect(r.report.balance.balanceMinutes).toBe(60);
    expect(r.report.weeks[0]).toMatchObject({ overMinutes: 60, status: "check" });
    expect(r.report.month_totals.workedMinutes).toBe(41 * 60);
    expect(db.writes).toEqual([]);
    expect(db.tables["tk_time_entries"]).toHaveLength(6);
  });
  it("weigert terugnemen, uitbetalen en recuperatie tot de registratie verbeterd is", async () => {
    seed({ tk_time_entries: overlapWeek(), tk_leave_requests: [{ id: "l", tenant_id: HOME, employee_id: P1, request_type: "overtime_recovery", starts_on: "2027-02-12", ends_on: "2027-02-12", hours: 1, status: "pending", absence_id: null }] });
    const add = (adjustmentType: string) => call(addOvertimeAdjustment, { employeeId: P1, sourceWeek: "2027-02-01", adjustmentType, hours: "0,5" });
    await expect(call(recoverOvertime, { employeeId: P1 })).rejects.toThrow("02/02/2027");
    await expect(add("paid")).rejects.toThrow("overlapt");
    await expect(add("recovered")).rejects.toThrow("overlapt");
    await expect(call(reviewLeaveRequest, { id: "l", action: "approve" })).rejects.toThrow("overlapt");
    expect(db.writes).toEqual([]);
    // Verbeterd: de tweede registratie begint pas na de eerste.
    db.tables["tk_time_entries"]!.at(-1)!["clock_in"] = "2027-02-02T15:00:00Z";
    await add("recovered");
    expect((await balance()).balanceMinutes).toBe(30);
    expect((await call(getMonthReport, { employeeId: P1, month: "2027-02" })).report.balance.balanceMinutes).toBe(30);
  });
  it("een onderaannemer houdt de geregistreerde duur, bedragen en totalen", async () => {
    const two = [entry("2027-02-02T07:00:00Z", "2027-02-02T15:00:00Z", C1), entry("2027-02-02T13:00:00Z", "2027-02-02T16:00:00Z", C1)];
    const employees = { id: C1, name: "Test Onderaannemer", employee_profiles: { is_contractor: true, split_special_hours: false, day_hourly_rate: 50, special_hourly_rate: 60 } };
    seed({ tk_time_entries: two.map((e) => ({ ...e, employees })) });
    const rows = await call(getReport, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T23:00:00Z" });
    expect(rows.map((r: any) => [r.minutes, r.counted_minutes, r.counted_day_minutes, r.invoice_amount])).toEqual([[180, 180, 180, 150], [480, 480, 480, 400]]);
    expect(await call(getMonthReport, { employeeId: C1, month: "2027-02" })).toMatchObject({ kind: "contractor", report: { totals: { worked: 540 }, registered: { worked: 660, double: 120 }, provisional: true } });
    // Een ander bedrijf of een ploeglogin komt er niet bij.
    await expect(call(getMonthReport, { employeeId: C1, month: "2027-02" }, "vreemd")).rejects.toThrow();
    await expect(call(getMonthReport, { employeeId: C1, month: "2027-02" }, "ploeg")).rejects.toThrow();
    const warnings = await call(getClockWarnings, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T23:00:00Z" });
    expect(warnings).toMatchObject([{ code: "overlap", isContractor: true, employeeName: "Test Onderaannemer" }]);
    // Dinsdag 23u tot woensdag 7u: 7 nachturen aan het bestaande tarief en 1 daguur, in het bedrag én in het rooster.
    seed({ tk_time_entries: [{ ...entry("2027-02-02T22:00:00Z", "2027-02-03T06:00:00Z", C1), employees }] });
    expect(await call(getReport, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T23:00:00Z" })).toMatchObject([{ day_minutes: 60, special_minutes: 420, counted_special_minutes: 420, invoice_amount: 470 }]);
    expect(await call(getMonthReport, { employeeId: C1, month: "2027-02" })).toMatchObject({ report: { totals: { worked: 480, day: 60, evening: 420 }, registered: { special: 420 } } });
    // Woensdag 21 juli 2027 van 15u tot 19u: 4 uur × hoger tarief, nooit 4 uur + 1 uur avond; een vrije feestdag staat nergens in.
    seed({ tk_time_entries: [{ ...entry("2027-07-21T13:00:00Z", "2027-07-21T17:00:00Z", C1), employees }] });
    expect(await call(getReport, { from: "2027-07-01T00:00:00Z", to: "2027-07-31T21:00:00Z" })).toMatchObject([{ minutes: 240, day_minutes: 0, special_minutes: 240, holiday_minutes: 240, invoice_amount: 240 }]);
    expect(await call(getReport, { from: "2027-11-01T00:00:00Z", to: "2027-11-30T21:00:00Z" })).toEqual([]);
    expect(await call(getMonthReport, { employeeId: C1, month: "2027-07" })).toMatchObject({ report: { totals: { worked: 240, day: 0, evening: 0, holiday: 240 }, registered: { special: 240 } } });
    seed({ tk_time_entries: two.map((e) => ({ ...e, employees })) });
    const o = await buildOvertime(db, C1, 40, null, EIGHT, "weekly", true);
    expect([o.totalWorkedMinutes, o.suspect]).toEqual([660, []]);
  });
  it("werknemerstotalen in het uittreksel tellen dubbele tijd één keer, de duur per registratie blijft zoals ze is", async () => {
    const employees = { id: P1, name: "Test Een", employee_profiles: { is_contractor: false, split_special_hours: true } };
    seed({ tk_time_entries: overlapWeek().map((e) => ({ ...e, employees })) });
    const rows = await call(getReport, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T23:00:00Z" });
    const sum = (key: string) => rows.reduce((t: number, r: any) => t + r[key], 0);
    expect([sum("minutes"), sum("counted_minutes"), sum("counted_day_minutes") + sum("counted_special_minutes")]).toEqual([43 * 60, 41 * 60, 41 * 60]);
    // Een werknemer houdt de grens van 18u: uren na middernacht op een weekdag blijven daguren.
    seed({ tk_time_entries: [{ ...entry("2027-02-02T22:00:00Z", "2027-02-03T06:00:00Z", P1), employees }] });
    expect(await call(getReport, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T23:00:00Z" })).toMatchObject([{ day_minutes: 420, special_minutes: 60, invoice_amount: null }]);
  });
});

describe("loon", () => {
  const payroll = { status: "employee", wage_mode: "hourly", hourly_wage: 20, monthly_wage: null, bv_scale: "I", dependents: 0, holiday_pay_enabled: false, year_end_bonus_enabled: false };
  const settings = { id: "s", employee_rsz_pct: 0, employer_rsz_pct: 0, student_employee_pct: 0, student_employer_pct: 0, student_yearly_hours_limit: 600, holiday_pay_reserve_pct: 0, year_end_bonus_reserve_pct: 0, bv_brackets: [], dependent_reduction_per_person: 0, disclaimer: "" };
  const people = (contractor = false) => [{ id: P1, tenant_id: HOME, name: "Test Een", active: true, payroll_profiles: payroll, employee_profiles: hr(P1, { is_contractor: contractor }) }];
  const before = { id: "run", employee_id: P1, period_month: "2027-02-01", gross: 999, paid_at: null, employees: { name: "Test Een", employee_profiles: { is_contractor: false } } };
  it("bewaart geen loon op betwistbare uren en laat een eerdere berekening staan", async () => {
    seed({ tk_employees: people(), tk_payroll_settings: [settings], tk_time_entries: overlapWeek(), tk_payroll_runs: [before] });
    expect(await call(calculatePayrollMonth, { period: "2027-02" })).toMatchObject({ calculated: 0, blocked: ["Test Een"] });
    await expect(call(markPayrollPaid, { period: "2027-02", paid: true })).rejects.toThrow("Test Een");
    expect(db.writes).toEqual([]);
    // De proefberekening telt dubbele tijd niet als gewone uren: 40 uren × 20, de extra 60 minuten blijven overuren.
    const preview = await call(calculatePayrollMonth, { period: "2027-02", preview: true });
    expect(preview.preview[0]).toMatchObject({ worked_minutes: 41 * 60, gross: 800 });
    expect(preview.preview[0].warnings.join()).toContain("overlappen");
  });
  it("zonder fouten blijft de berekening dezelfde, en een onderaannemer wordt nooit geblokkeerd", async () => {
    seed({ tk_employees: people(), tk_payroll_settings: [settings], tk_time_entries: overlapWeek().slice(0, 5) });
    expect(await call(calculatePayrollMonth, { period: "2027-02" })).toMatchObject({ calculated: 1, blocked: [] });
    expect(db.writes.at(-1)!.rows[0]).toMatchObject({ worked_minutes: 2400, gross: 800 });
    seed({ tk_employees: people(true), tk_payroll_settings: [settings], tk_time_entries: overlapWeek() });
    expect(await call(calculatePayrollMonth, { period: "2027-02", preview: true })).toMatchObject({ blocked: [], preview: [{ worked_minutes: 43 * 60 }] });
  });
});

describe("beginsaldo en grenzen", () => {
  const extra = (source_week: string, minutes: number, adjustment_type = "extra") => ({ id: `a${++n}`, tenant_id: HOME, employee_id: P1, source_week, adjustment_type, minutes, leave_request_id: null });
  it("toont 680 toegevoegde minuten meteen en één keer als 11,33 u, zonder verzonnen uren", async () => {
    vi.setSystemTime(new Date("2027-01-01T14:00:00Z"));
    seed({ tk_employee_profiles: [hr(P1, { employment_start_date: "2027-01-01" })], tk_overtime_adjustments: [extra("2026-12-28", 680)] });
    const shown = await call(getAdminOvertime, { employeeId: P1 });
    expect(shown.overtime).toMatchObject({ balanceMinutes: 680, overtimeMinutes: 680, totalWorkedMinutes: 0, deficitMinutes: 0, measurementStart: null });
    expect(shown.overtime.weeks).toMatchObject([{ weekStart: "2026-12-28", workedMinutes: 0, deficitMinutes: 0, extraMinutes: 680, openMinutes: 680 }]);
    for (const month of ["2026-12", "2027-01"]) {
      const { report } = await call(getMonthReport, { employeeId: P1, month });
      expect(report.balance.balanceMinutes).toBe(680);
      expect([report.month_totals.workedMinutes, report.month_totals.overMinutes]).toEqual([0, 0]);
      expect(report.weeks.find((w: any) => w.weekStart === "2026-12-28")).toMatchObject({ extraMinutes: 680, full: { workedMinutes: 0 }, shortMinutes: null });
    }
    // Terugnemen en weer ongedaan maken werkt door op beide plaatsen.
    await call(recoverOvertime, { employeeId: P1, hours: "2" });
    expect((await call(getMonthReport, { employeeId: P1, month: "2027-01" })).report.balance.balanceMinutes).toBe(560);
    await call(deleteOvertimeAdjustment, { id: db.tables["tk_overtime_adjustments"]!.at(-1)!["id"] });
    expect((await call(getAdminOvertime, { employeeId: P1 })).overtime.balanceMinutes).toBe(680);
  });
  it("gebruikt in de winter echte Belgische middernacht als startgrens", async () => {
    vi.setSystemTime(new Date("2027-01-20T10:00:00Z"));
    // 31 december 23:10–23:50 Belgische tijd valt vóór de start, 1 januari 00:10–01:10 niet.
    seed({ tk_time_entries: [entry("2026-12-31T22:10:00Z", "2026-12-31T22:50:00Z"), entry("2026-12-31T23:10:00Z", "2027-01-01T00:10:00Z")] });
    const o = await balance("daily", "2027-01-01");
    expect(o.weeks.map((w) => [w.weekStart, w.workedMinutes, w.registeredWorkdays])).toEqual([["2026-12-28", 60, 1]]);
  });
  it("haalt correcties van vóór de startdatum niet terug en verrekent oude uitbetalingen met hun eigen opbouw", async () => {
    seed({ tk_overtime_adjustments: [extra("2025-12-01", 300), extra("2026-01-05", 120), extra("2026-01-05", 120, "paid"), extra("2027-02-01", 60)] });
    expect(await balance()).toMatchObject({ balanceMinutes: 60, extraMinutes: 180, paidMinutes: 120, missingMinutes: 0, suspect: [] });
  });
  /** Week van 4 mei 2026 (ouder dan 26 weken): 45 uur gewerkt van 40. */
  const may = () => ["04", "05", "06", "07", "08"].map((d) => entry(`2026-05-${d}T06:00:00Z`, `2026-05-${d}T15:00:00Z`));
  const recent = () => ["01", "02", "03", "04", "05"].map((d) => entry(`2027-02-${d}T07:00:00Z`, `2027-02-${d}T15:12:00Z`));
  it("verlaagt nieuwe overuren niet met een oude uitbetaling waarvan de opbouw 26 weken oud is", async () => {
    // 5 uur opgebouwd en uitbetaald in mei, 1 uur opgebouwd in februari: vroeger bleef daar 0 van over.
    seed({ tk_time_entries: [...may(), ...recent()], tk_overtime_adjustments: [extra("2026-05-04", 300, "paid")] });
    expect(await balance()).toMatchObject({ balanceMinutes: 60, overtimeMinutes: 360, paidMinutes: 300, missingMinutes: 0, olderMinutes: 0, suspect: [] });
  });
  it("laat verdiende overuren nooit stil vervallen en toont welk deel ouder is", async () => {
    seed({ tk_time_entries: [...may(), ...recent()], tk_overtime_adjustments: [extra("2026-05-04", 120, "recovered")] });
    const o = await balance();
    expect(o).toMatchObject({ balanceMinutes: 240, olderMinutes: 180, windowStart: "2026-08-10" });
    const { report } = await call(getMonthReport, { employeeId: P1, month: "2027-02" });
    expect(report.balance.balanceMinutes).toBe(240);
    expect(report.warnings.find((w: any) => w.code === "older-open")?.text).toContain("3u00");
  });
  it("vraagt een verantwoord beginsaldo wanneer de opbouw niet meer te vinden is, en verwerkt intussen niets", async () => {
    seed({ tk_time_entries: recent(), tk_overtime_adjustments: [extra("2026-05-04", 300, "paid")] });
    const o = await balance();
    expect(o).toMatchObject({ balanceMinutes: 60, missingMinutes: 300, missing: [{ weekStart: "2026-05-04", minutes: 300 }] });
    expect(o.overtimeMinutes - o.recoveredMinutes - o.paidMinutes + o.missingMinutes).toBe(o.balanceMinutes);
    await expect(call(recoverOvertime, { employeeId: P1 })).rejects.toThrow("beginsaldo");
    const book = (note?: string) => call(addOvertimeAdjustment, { employeeId: P1, sourceWeek: "2026-05-04", adjustmentType: "extra", hours: 5, note });
    await expect(book()).rejects.toThrow("steunt");
    expect(db.writes).toEqual([]);
    await book("Afrekening mei 2026");
    expect(db.tables["tk_overtime_adjustments"]!.at(-1)).toMatchObject({ created_by: ADMIN, note: "Afrekening mei 2026", minutes: 300 });
    expect(await balance()).toMatchObject({ balanceMinutes: 60, missingMinutes: 0, suspect: [] });
    expect((await call(recoverOvertime, { employeeId: P1 })).minutes).toBe(60);
  });
  it("een achteraf verlaagde week blijft verrekend, en 'niet opgedaagd' blijft een aftrek", async () => {
    // Uitbetaald op 3 uur, daarna verbeterd naar 1 uur overschot: de 2 uur te veel gaan van de volgende overuren af.
    const week = ["25", "26", "27", "28", "29"].map((d) => entry(`2027-01-${d}T07:00:00Z`, `2027-01-${d}T15:12:00Z`));
    const later = ["01", "02", "03", "04", "05"].map((d) => entry(`2027-02-${d}T07:00:00Z`, `2027-02-${d}T16:00:00Z`));
    seed({ tk_time_entries: [...week, ...later], tk_overtime_adjustments: [extra("2027-01-25", 180, "paid")] });
    expect(await balance()).toMatchObject({ balanceMinutes: 180, missingMinutes: 0 });
    seed({ tk_time_entries: later, tk_overtime_adjustments: [extra("2027-01-25", 120, "recovered")], tk_employee_incidents: [{ id: "i", employee_id: P1, tenant_id: HOME, incident_type: "no_show", occurred_on: "2027-01-26", ends_on: "2027-01-26" }] });
    expect(await balance()).toMatchObject({ balanceMinutes: 180, missingMinutes: 0 });
  });
  it("leest meer dan duizend registraties en correcties zonder af te kappen", async () => {
    const many = Array.from({ length: 1500 }, (_, i) => entry(new Date(Date.UTC(2027, 1, 1, 7) + i * 60_000).toISOString(), new Date(Date.UTC(2027, 1, 1, 7) + (i + 1) * 60_000).toISOString()));
    seed({ tk_time_entries: many, tk_overtime_adjustments: Array.from({ length: 1200 }, () => extra("2027-02-01", 1)) });
    expect(await balance()).toMatchObject({ totalWorkedMinutes: 1500, extraMinutes: 1200 });
  });
  it("een mislukte lezing geeft een fout, nooit een saldo van nul", async () => {
    const broken = { from: (t: string) => (t === "tk_time_entries" ? new Proxy({}, { get: (_x, k): any => (k === "then" ? (ok: any) => ok({ data: null, error: { message: "stuk" } }) : () => broken.from(t)) }) : db.from(t)) };
    await expect(buildOvertime(broken, P1, 40, null, EIGHT, "weekly", true)).rejects.toThrow("niet worden geladen");
  });
});

describe("Overuren en het maandrooster zijn het altijd eens", () => {
  const own = (rows: object[]) => rows.map((row, i) => ({ id: `o${i}`, tenant_id: HOME, employee_id: P1, ...row }));
  const four = () => ["01", "02", "03", "04"].map((d) => entry(`2027-02-${d}T07:00:00Z`, `2027-02-${d}T15:00:00Z`));
  const friday = { starts_on: "2027-02-05", ends_on: "2027-02-05" };
  const cases: [string, Record<string, object[]>, { short: number | null; over: number | null; covered: number }][] = [
    ["verlof", { tk_employee_absences: [{ id: "a", absence_type: "vacation", status: "approved", ...friday }] }, { short: 0, over: 0, covered: 480 }],
    ["gewettigd afwezig", { tk_employee_absences: [{ id: "a", absence_type: "other", status: "approved", ...friday }] }, { short: 0, over: 0, covered: 480 }],
    ["onbetaald verlof", { tk_employee_absences: [{ id: "a", absence_type: "unpaid", status: "approved", ...friday }] }, { short: 0, over: 0, covered: 480 }],
    ["ziekte", { tk_employee_absences: [{ id: "a", absence_type: "sick", status: "approved", ...friday }] }, { short: 0, over: 0, covered: 0 }],
    ["recuperatie van 3 uur", { tk_employee_absences: [{ id: "a", absence_type: "vacation", status: "approved", ...friday }], tk_leave_requests: [{ id: "r", request_type: "overtime_recovery", status: "approved", hours: 3, absence_id: "a", ...friday }] }, { short: 300, over: 0, covered: 180 }],
    ["een aanvraag in behandeling", { tk_leave_requests: [{ id: "r", request_type: "vacation", status: "pending", hours: null, absence_id: null, ...friday }] }, { short: null, over: null, covered: 0 }],
    ["niets", {}, { short: 480, over: 0, covered: 0 }],
  ];
  it.each(cases)("bij %s", async (_name, tables, want) => {
    for (const mode of ["daily", "weekly"] as const) {
      seed({ tk_time_entries: four(), tk_employee_profiles: [hr(P1, { overtime_calculation_mode: mode })], ...Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, own(rows)])) });
      const week = (await call(getAdminOvertime, { employeeId: P1 })).overtime.weeks[0];
      const cell = (await call(getMonthReport, { employeeId: P1, month: "2027-02" })).report.weeks[0];
      expect([cell.shortMinutes, cell.overMinutes]).toEqual([want.short, want.over]);
      expect([week.deficitMinutes, week.surplusMinutes, week.coveredMinutes, week.undetermined]).toEqual([want.short ?? 0, want.over ?? 0, want.covered, want.short == null]);
      expect((await call(getOvertimeShortfalls, undefined)).rows.map((row: any) => row.deficitMinutes)).toEqual(want.short ? [want.short] : []);
    }
  });
  it("verlof verlaagt verdiende overuren niet en maakt er geen bij", async () => {
    seed({ tk_time_entries: [...four(), entry("2027-02-01T15:00:00Z", "2027-02-01T17:00:00Z")], tk_employee_absences: own([{ id: "a", absence_type: "vacation", status: "approved", ...friday }]) });
    expect(await balance()).toMatchObject({ balanceMinutes: 0, deficitMinutes: 0 });
  });
  it("een roosterwissel midden in de week geeft in Overuren hetzelfde als in het rooster", async () => {
    const FOUR = { mon: 4, tue: 4, wed: 4, thu: 4, fri: 4, sat: 0, sun: 0 };
    const history = (schedule: boolean) => own([{ weekly_hours: 40, daily_schedule: schedule ? EIGHT : null, effective_from: "2026-01-01" }, { weekly_hours: 20, daily_schedule: schedule ? FOUR : null, effective_from: "2027-02-03" }]);
    seed({ tk_time_entries: four(), tk_employee_hours_history: history(true) });
    // 8 + 8 + 4 + 4 + 4 = 28 te werken, 32 gewerkt.
    expect(await balance()).toMatchObject({ balanceMinutes: 240, suspect: [] });
    seed({ tk_time_entries: four(), tk_employee_hours_history: history(false) });
    const open = await balance();
    expect(open).toMatchObject({ balanceMinutes: 0, suspect: [{ code: "schedule-split" }] });
    await expect(call(recoverOvertime, { employeeId: P1 })).rejects.toThrow("weekuren wijzigen");
    // Historiek die pas later begint: niet raden met het huidige rooster.
    seed({ tk_time_entries: four(), tk_employee_hours_history: history(true).slice(1) });
    expect((await balance()).suspect).toMatchObject([{ code: "schedule-unknown" }]);
  });
});

describe("loonmaand op Belgische middernacht", () => {
  const payroll = { status: "employee", wage_mode: "hourly", hourly_wage: 20, monthly_wage: null, bv_scale: "I", dependents: 0, holiday_pay_enabled: false, year_end_bonus_enabled: false };
  const settings = { id: "s", employee_rsz_pct: 0, employer_rsz_pct: 0, student_employee_pct: 0, student_employer_pct: 0, student_yearly_hours_limit: 600, holiday_pay_reserve_pct: 0, year_end_bonus_reserve_pct: 0, bv_brackets: [], dependent_reduction_per_person: 0, disclaimer: "" };
  const world = (tk_time_entries: any[], over: object = {}, more: Record<string, any[]> = {}) => seed({
    tk_employees: [{ id: P1, tenant_id: HOME, name: "Test Een", active: true, payroll_profiles: payroll, employee_profiles: hr(P1, over) }],
    tk_employee_profiles: [hr(P1, over)], tk_payroll_settings: [settings], tk_time_entries, ...more,
  });
  const minutes = async (period: string) => (await call(calculatePayrollMonth, { period, preview: true })).preview[0];
  it("splitst een nachtdienst op de maandgrens, in winter- en zomeruur, gelijk aan het maandrooster", async () => {
    vi.setSystemTime(new Date("2027-08-10T10:00:00Z"));
    // Winter: 31 jan 22:00 – 1 feb 02:00. Zomer: 30 juni 22:00 – 1 juli 02:00. Zomeruur: 31 maart 23:30 – 1 april 00:30.
    world([entry("2027-01-31T21:00:00Z", "2027-02-01T01:00:00Z"), entry("2027-06-30T20:00:00Z", "2027-07-01T00:00:00Z"), entry("2027-03-31T21:30:00Z", "2027-03-31T22:30:00Z")]);
    for (const [month, want] of [["2027-01", 120], ["2027-02", 120], ["2027-03", 30], ["2027-04", 30], ["2027-06", 120], ["2027-07", 120]] as const) {
      const row = await minutes(month);
      expect([month, row.worked_minutes, row.worked_day_minutes + row.worked_special_minutes]).toEqual([month, want, want]);
      expect((await call(getMonthReport, { employeeId: P1, month })).report.month_totals.workedMinutes).toBe(want);
    }
  });
  it("telt echte minuten op de dagen van zomer- en winteruur", async () => {
    vi.setSystemTime(new Date("2027-12-10T10:00:00Z"));
    // 28 maart 01:00–04:00 duurt 2 uur, 31 oktober 01:00–04:00 duurt 4 uur.
    world([entry("2027-03-28T00:00:00Z", "2027-03-28T02:00:00Z"), entry("2027-10-30T23:00:00Z", "2027-10-31T03:00:00Z")]);
    expect([(await minutes("2027-03")).worked_minutes, (await minutes("2027-10")).worked_minutes]).toEqual([120, 240]);
  });
  it("plaatst overuren na middernacht in dezelfde maand als de gewerkte tijd", async () => {
    // Week van 25 januari: 40 uur plus zondagnacht 31 jan 22:00 – 02:00. Alle vier de uren zijn overuren.
    const week = ["25", "26", "27", "28", "29"].map((d) => entry(`2027-01-${d}T07:00:00Z`, `2027-01-${d}T15:00:00Z`));
    world([...week, entry("2027-01-31T21:00:00Z", "2027-02-01T01:00:00Z")]);
    const [january, february] = [await minutes("2027-01"), await minutes("2027-02")];
    expect([january.worked_minutes, january.snapshot.bankedOvertimeMinutes, january.gross]).toEqual([42 * 60, 120, 800]);
    expect([february.worked_minutes, february.snapshot.bankedOvertimeMinutes, february.gross]).toEqual([120, 120, 0]);
  });
  const run = (period: string, over: object = {}) => ({ id: `run${period}`, employee_id: P1, status: "employee", period_month: `${period}-01`, gross: 999, worked_minutes: 1, paid_at: "2027-02-05T10:00:00Z", snapshot: {}, employees: { name: "Test Een", employee_profiles: hr(P1) }, ...over });
  it("wijzigt een betaald loon nooit, ook niet bij herberekenen of opnieuw markeren", async () => {
    world([entry("2027-01-05T07:00:00Z", "2027-01-05T15:00:00Z")], {}, { tk_payroll_runs: [run("2027-01")] });
    const before = structuredClone(db.tables["tk_payroll_runs"]);
    expect(await call(calculatePayrollMonth, { period: "2027-01" })).toMatchObject({ calculated: 0, kept: ["Test Een"] });
    await call(markPayrollPaid, { period: "2027-01", paid: true });
    expect(db.tables["tk_payroll_runs"]).toEqual(before);
  });
  it("betaalt minuten rond een oude maandgrens niet dubbel en laat ze niet vallen", async () => {
    const night = entry("2027-01-31T21:00:00Z", "2027-02-01T01:00:00Z"), early = entry("2027-01-31T23:30:00Z", "2027-02-01T02:00:00Z");
    // Januari is al betaald volgens de oude grens, met de hele nacht erin: februari begint daarna.
    world([night], {}, { tk_payroll_runs: [run("2027-01")] });
    expect((await minutes("2027-02")).worked_minutes).toBe(0);
    world([early], {}, { tk_payroll_runs: [run("2027-01")] });
    expect((await minutes("2027-02")).worked_minutes).toBe(0);
    // Niet betaald, of al met de nieuwe grens: gewoon splitsen.
    for (const over of [{ paid_at: null }, { snapshot: { dayBoundary: "Europe/Brussels" } }]) {
      world([night], {}, { tk_payroll_runs: [run("2027-01", over)] });
      expect((await minutes("2027-02")).worked_minutes).toBe(120);
    }
    // Omgekeerd: februari is oud betaald zonder die nacht, dus januari houdt ze volledig.
    world([night], {}, { tk_payroll_runs: [run("2027-02")] });
    expect((await minutes("2027-01")).worked_minutes).toBe(240);
  });
  it("laat een oud, onbetaald loon met een registratie over de grens niet zomaar als betaald markeren", async () => {
    world([entry("2027-01-31T21:00:00Z", "2027-02-01T01:00:00Z")], {}, { tk_payroll_runs: [run("2027-01", { paid_at: null })] });
    await expect(call(markPayrollPaid, { period: "2027-01", paid: true })).rejects.toThrow("oude grens");
    expect(await call(calculatePayrollMonth, { period: "2027-01" })).toMatchObject({ calculated: 1 });
    await call(markPayrollPaid, { period: "2027-01", paid: true });
    expect(db.tables["tk_payroll_runs"]![0]).toMatchObject({ worked_minutes: 120, paid_at: expect.any(String) });
  });
  it("bewaart geen loon zolang het rooster van de maand niet vaststaat", async () => {
    const tk_employee_hours_history = [{ id: "h", tenant_id: HOME, employee_id: P1, weekly_hours: 40, daily_schedule: EIGHT, effective_from: "2027-01-20" }];
    world([entry("2027-01-05T07:00:00Z", "2027-01-05T15:00:00Z")], {}, { tk_employee_hours_history });
    const result = await call(calculatePayrollMonth, { period: "2027-01" });
    expect(result).toMatchObject({ calculated: 0, blocked: ["Test Een"] });
    expect(result.blockedReasons[0]).toContain("28/12/2026");
    expect(db.writes).toEqual([]);
    expect(await call(calculatePayrollMonth, { period: "2027-02" })).toMatchObject({ calculated: 1, blocked: [] });
  });
  it("een onderaannemer houdt zijn bestaande maandgrens en duur", async () => {
    const before = [entry("2027-01-31T21:00:00Z", "2027-02-01T01:00:00Z"), entry("2027-01-31T23:30:00Z", "2027-02-01T02:00:00Z")];
    world(before, { is_contractor: true });
    expect([(await minutes("2027-01")).worked_minutes, (await minutes("2027-02")).worked_minutes]).toEqual([240 + 150, 0]);
  });
  it("meldt dat loon voor goedgekeurde afwezigheid niet berekend is", async () => {
    world([], {}, { tk_employee_absences: [{ id: "a", tenant_id: HOME, employee_id: P1, absence_type: "other", starts_on: "2027-02-03", ends_on: "2027-02-03", status: "approved" }] });
    expect((await minutes("2027-02")).warnings.join()).toContain("niet in dit bedrag berekend");
  });
});

describe("toegang", () => {
  const ask = { employeeId: P2, month: "2027-02" };
  it("vraagt een aanmelding, het eigen bedrijf en de beheerder", async () => {
    for (const fn of [getMonthReport, getClockWarnings]) expect((fn as any).list).toEqual(["aangemeld", requireHomeTenant]);
    await expect(call(getMonthReport, { ...ask, employeeId: P1 }, "ploeg")).rejects.toThrow("beheerder");
    await expect(call(getClockWarnings, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T00:00:00Z" }, "ploeg")).rejects.toThrow("beheerder");
  });
  it("geeft niets van een medewerker van een ander bedrijf", async () => {
    seed({ tk_time_entries: [entry("2027-02-02T07:00:00Z", "2027-02-02T15:00:00Z", P2, OTHER), entry("2027-02-02T08:00:00Z", "2027-02-02T16:00:00Z", P2, OTHER)] });
    await expect(call(getMonthReport, ask)).rejects.toThrow("Medewerker niet gevonden");
    await expect(call(recoverOvertime, { employeeId: P2 })).rejects.toThrow("Medewerker niet gevonden");
    expect(await call(getClockWarnings, { from: "2027-02-01T00:00:00Z", to: "2027-02-28T00:00:00Z" })).toEqual([]);
    const { assertHomeUser } = await import("@/lib/tenant.server");
    await expect(assertHomeUser("vreemd", "Dit onderdeel")).rejects.toThrow("nog niet gekoppeld");
  });
});

describe("maandtotalen en rooster op de ingangsdatum", () => {
  const input = (over: object) => ({ now: "2027-06-15T10:00:00Z", month: "2027-03", employee: { id: P1, name: "Test", active: true }, profile: hr(P1, { overtime_calculation_mode: "daily" }), history: [], entries: [], absences: [], leaveRequests: [], timeRequests: [], incidents: [], adjustments: [], explainedWeeks: [], holidayParameters: [], contracts: [], balance: null, ...over }) as Parameters<typeof buildMonthReport>[0];
  const days = (list: string[], hours = 8) => list.map((d) => ({ id: d, clock_in: `${d}T07:00:00Z`, clock_out: new Date(Date.parse(`${d}T07:00:00Z`) + hours * 3_600_000).toISOString() }));
  it("wijst een weektekort alleen toe aan dagen van de maand zelf", () => {
    // Week 28 juni – 2 juli 2027: maandag 2 uur te weinig (juni), vrijdag niet gewerkt (juli).
    const entries = [...days(["2027-06-28"], 6), ...days(["2027-06-29", "2027-06-30", "2027-07-01"])];
    const only = { profile: hr(P1, { employment_start_date: "2027-06-28", overtime_calculation_mode: "daily" }), contracts: [{ ends_on: "2027-07-02" }] };
    const [june, july] = ["2027-06", "2027-07"].map((month) => buildMonthReport(input({ now: "2027-08-10T10:00:00Z", month, entries, ...only })));
    expect([june!.weeks.at(-1)!.shortMinutes, july!.weeks[0]!.shortMinutes]).toEqual([600, 600]);
    expect([june!.month_totals.shortMinutes, july!.month_totals.shortMinutes]).toEqual([120, 480]);
  });
  it("geeft geen cijfer in plaats van nul wanneer niets te beoordelen is", () => {
    const r = buildMonthReport(input({ profile: null, entries: days(["2027-03-02"]) }));
    expect(r.month_totals).toMatchObject({ scheduledMinutes: null, overMinutes: null, shortMinutes: null });
    const running = buildMonthReport(input({ now: "2027-03-02T12:00:00Z", entries: days(["2027-03-01"]) }));
    expect(running.month_totals.shortMinutes).toBeNull();
  });
  const FOUR = { mon: 4, tue: 4, wed: 4, thu: 4, fri: 4, sat: 0, sun: 0 };
  const change = [{ weekly_hours: 40, daily_schedule: EIGHT, effective_from: "2026-01-01" }, { weekly_hours: 20, daily_schedule: FOUR, effective_from: "2027-03-03" }];
  const changeWeek = () => [...days(["2027-03-01", "2027-03-02"]), ...days(["2027-03-03", "2027-03-04", "2027-03-05"], 4)];
  it("rekent een roosterwissel midden in de week per dag", () => {
    const r = buildMonthReport(input({ profile: hr(P1, { weekly_hours: 20, daily_schedule: FOUR }), history: change, entries: changeWeek() }));
    expect(r.weeks[0]!.days.slice(0, 5).map((d) => d.scheduledMinutes)).toEqual([480, 480, 240, 240, 240]);
    expect(r.weeks[0]).toMatchObject({ overMinutes: 0, shortMinutes: 0, status: "ok", full: { scheduledMinutes: 28 * 60 } });
    expect(r.weeks[0]!.notes.join()).toContain("Nieuw rooster vanaf 03/03/2027");
  });
  it("neemt bij dezelfde ingangsdatum de laatst bewaarde wijziging", () => {
    const twice = [{ weekly_hours: 20, daily_schedule: FOUR, effective_from: "2027-03-01", created_at: "2027-02-02T00:00:00Z" }, { weekly_hours: 40, daily_schedule: EIGHT, effective_from: "2027-03-01", created_at: "2027-02-01T00:00:00Z" }];
    for (const history of [twice, [...twice].reverse()]) expect(buildMonthReport(input({ history, entries: [] })).weeks[0]!.full.scheduledMinutes).toBe(20 * 60);
  });
  it("noemt een variabel rooster zonder dagverdeling onvolledig in plaats van te gokken", () => {
    const history = change.map((h) => ({ ...h, daily_schedule: null }));
    const r = buildMonthReport(input({ profile: hr(P1, { weekly_hours: 20, daily_schedule: null }), history, entries: changeWeek() }));
    expect(r.weeks[0]).toMatchObject({ overMinutes: null, shortMinutes: null, status: "check", full: { scheduledMinutes: null } });
    expect(r.warnings.filter((w) => w.level === "check").map((w) => w.code)).toContain("schedule-split");
    // Per dag ingesteld geldt de bestaande verdeling over maandag tot vrijdag wel.
    expect(buildMonthReport(input({ profile: hr(P1, { weekly_hours: 20, daily_schedule: null, overtime_calculation_mode: "daily" }), history, entries: changeWeek() })).weeks[0]).toMatchObject({ overMinutes: 0, status: "ok" });
  });
  it("meldt een fout buiten de maand die het saldo beïnvloedt", () => {
    const suspect = [{ id: "overlap:x+y", level: "check" as const, code: "overlap", days: ["2027-01-05"], text: "Overlapping.", entryIds: ["x", "y"], target: "entry" as const }];
    const r = buildMonthReport(input({ balance: { balanceMinutes: 10, overtimeMinutes: 10, recoveredMinutes: 0, paidMinutes: 0, suspect } }));
    expect(r.provisional).toBe(true);
    expect(r.warnings[0]!.text).toContain("buiten deze maand");
  });
});

describe("attest dat na de loonbetaling binnenkomt", () => {
  const sick = (id: string, over = {}) => ({ id, tenant_id: HOME, employee_id: P1, employees: { name: "Test Een" }, request_type: "sick", starts_on: "2027-01-06", ends_on: "2027-01-06", status: "approved", reviewed_at: "2027-01-07T09:00:00Z", ...over });
  const note = (request_id: string, created_at: string, sha = "a", over = {}) => ({ request_id, document_id: `${request_id}-${sha}-${created_at}`, employee_id: P1, tenant_id: HOME, file_sha256: sha, created_at, ...over });
  const paid = (over = {}) => ({ id: "loon", tenant_id: HOME, employee_id: P1, period_month: "2027-01-01", gross: 1000, paid_at: "2027-02-01T12:00:00Z", ...over });
  const alerts = (period: string, user?: string) => call(getSickNoteAlerts, { period }, user);
  const start = (notes: unknown[], request = {}, run = {}) => seed({ tk_leave_requests: [sick("z", request)], tk_leave_request_documents: notes as never, tk_payroll_runs: [paid(run)] });

  it("meldt een attest van 2 februari apart bij de betaalde maand januari én bij februari, zonder iets te wijzigen", async () => {
    start([]);
    expect(await alerts("2027-01")).toMatchObject([{ hasNote: false, afterPayment: false, lateNote: null }]);
    expect(await alerts("2027-02")).toEqual([]);
    db.tables["tk_leave_request_documents"]!.push(note("z", "2027-02-02T08:00:00Z"));
    for (const period of ["2027-01", "2027-02"]) expect(await alerts(period)).toMatchObject([{ id: "z", month: "2027-01", from: "2027-01-06", to: "2027-01-06", hasNote: true, pending: false, paid: true, afterPayment: false, lateNote: "2027-02-02" }]);
    expect(await alerts("2027-03")).toEqual([]);
    expect(Object.keys((await alerts("2027-01"))[0]).sort()).toEqual(["afterPayment", "from", "hasNote", "id", "lateNote", "month", "name", "paid", "pending", "plannedDays", "to"]);
    expect(db.writes).toEqual([]);
  });
  it("meldt niets bij een attest van vóór de betaling, een onbetaalde maand of een bestand dat er al was", async () => {
    start([note("z", "2027-01-20T08:00:00Z")]);
    expect((await alerts("2027-01"))[0].lateNote).toBeNull();
    start([note("z", "2027-02-02T08:00:00Z")], {}, { paid_at: null });
    expect((await alerts("2027-01"))[0]).toMatchObject({ paid: false, lateNote: null });
    start([note("eerder", "2027-01-08T08:00:00Z"), note("z", "2027-02-02T08:00:00Z")]);
    expect((await alerts("2027-01"))[0].lateNote).toBeNull();
    // Een echt ander attest naast het oude telt wel.
    db.tables["tk_leave_request_documents"]!.push(note("z", "2027-02-03T23:30:00Z", "b"));
    expect((await alerts("2027-01"))[0].lateNote).toBe("2027-02-04");
  });
  it("behoudt de melding voor een beoordeling na de betaling", async () => {
    start([], { reviewed_at: "2027-02-03T09:00:00Z" });
    expect((await alerts("2027-01"))[0]).toMatchObject({ afterPayment: true, lateNote: null });
    start([note("z", "2027-02-02T08:00:00Z")], { status: "pending", reviewed_at: null });
    expect((await alerts("2027-01"))[0]).toMatchObject({ pending: true, afterPayment: true, lateNote: "2027-02-02" });
  });
  it("kijkt per betaalde maand en mengt geen andere medewerker of ander bedrijf", async () => {
    start([note("z", "2027-02-02T08:00:00Z")], { starts_on: "2026-12-30" });
    db.tables["tk_payroll_runs"]!.push(paid({ id: "dec", period_month: "2026-12-01", paid_at: "2026-12-31T12:00:00Z" }), paid({ id: "collega", employee_id: C1, paid_at: "2027-01-01T00:00:00Z" }));
    expect((await alerts("2027-02")).map((r: any) => [r.month, r.from, r.to])).toEqual([["2026-12", "2026-12-30", "2026-12-31"], ["2027-01", "2027-01-01", "2027-01-06"]]);
    db.tables["tk_leave_requests"]!.push(sick("ander", { tenant_id: OTHER, employee_id: P2, employees: { name: "Ander Bedrijf" } }));
    db.tables["tk_leave_request_documents"]!.push(note("ander", "2027-02-02T08:00:00Z", "c", { tenant_id: OTHER, employee_id: P2 }));
    for (const period of ["2027-01", "2027-02"]) expect(JSON.stringify(await alerts(period))).not.toMatch(/Ander|"ander"/);
    await expect(alerts("2027-01", "ploeg")).rejects.toThrow();
    expect((getSickNoteAlerts as any).list).toContain(requireHomeTenant);
  });
});
