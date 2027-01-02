/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/test/tikklok-fake-db";

vi.mock("@tanstack/react-start", () => {
  const make = (validate: (v: unknown) => unknown = (v) => v): any => ({
    middleware: () => make(validate), inputValidator: (fn: (v: unknown) => unknown) => make(fn), server: (fn: unknown) => ({ guard: fn }), client: () => make(validate),
    handler: (fn: (input: unknown) => unknown) => (data: unknown) => Promise.resolve().then(() => fn({ data: validate(data), context: { userId: ADMIN, supabase: db, claims: {} } })),
  });
  return { createServerFn: () => make(), createMiddleware: () => make() };
});
vi.mock("@/integrations/supabase/auth-middleware", () => ({ requireSupabaseAuth: "aangemeld" }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: new Proxy({}, { get: (_t, key) => (db as any)[key] }) }));

import { buildOvertime } from "./hr.functions";
import { loadMonthReport } from "./month-report.server";
import { overtimeFor } from "./leave.server";
import { saveEmployeeProfile } from "./admin.functions";
import { calculatePayrollMonth } from "./payroll.functions";
import { balanceMode, storedMode } from "./overtime-rules";

// "Tel altijd de overuren per week. Een dag met teveel uren compenseert een dag met minuren. Binnen dezelfde week." Verzonnen medewerkers.
type Row = Record<string, any>;
const ADMIN = "admin", HOME = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222", P = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EIGHT = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
let db: ReturnType<typeof fakeDb>;
const punch = (from: string, minutes: number): Row => ({ clock_in: from, clock_out: new Date(Date.parse(from) + minutes * 60_000).toISOString() });
const addDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Uren per dag vanaf een maandag, elke dag vanaf 05:00 UTC. */
const week = (monday: string, hours: number[]) => hours.flatMap((h, i) => (h ? [punch(`${addDay(monday, i)}T05:00:00Z`, h * 60)] : []));
const seed = (entries: Row[], over: { profile?: Row; tables?: Record<string, Row[]> } = {}) => {
  const own = (rows: Row[]) => rows.map((r, i) => ({ id: `r${String(i).padStart(3, "0")}`, employee_id: P, tenant_id: HOME, ...r }));
  db = fakeDb({
    tenants: [{ id: HOME, status: "open", is_home: true, created_at: "1" }, { id: OTHER, status: "open", is_home: false, created_at: "2" }],
    user_roles: [{ id: "r1", user_id: ADMIN, role: "admin", tenant_id: HOME }],
    tk_employees: [{ id: P, tenant_id: HOME, name: "Test Persoon", active: true }],
    tk_employee_profiles: [{ id: P, employee_id: P, tenant_id: HOME, weekly_hours: 40, daily_schedule: EIGHT, employment_start_date: "2026-01-01", overtime_calculation_mode: "weekly", employment_status: "active", is_contractor: false, ...over.profile }],
    tk_time_entries: own(entries), ...Object.fromEntries(Object.entries(over.tables ?? {}).map(([k, v]) => [k, own(v)])),
  }, [ADMIN]);
};
const me = () => db.tables["tk_employee_profiles"]![0]!;
const saldo = () => buildOvertime(db, P, Number(me()["weekly_hours"]), me()["employment_start_date"], me()["daily_schedule"], storedMode(me()["overtime_calculation_mode"]), true);
const report = async (month: string) => { const r = await loadMonthReport(db, P, month); if (r.kind !== "employee") throw new Error("geen werknemer"); return r.report; };
/** Nettoverschil van één week, en het maandrooster moet hetzelfde zeggen. */
const net = async (monday: string, month = monday.slice(0, 7)) => {
  const w = (await saldo()).weeks.find((x) => x.weekStart === monday)!, r = (await report(month)).weeks.find((x) => x.weekStart === monday)!;
  expect([r.overMinutes, r.shortMinutes]).toEqual([w.surplusMinutes, w.deficitMinutes]);
  return (w.surplusMinutes - w.deficitMinutes) / 60;
};
beforeEach(() => void vi.useFakeTimers({ now: new Date("2027-06-16T10:00:00Z"), toFake: ["Date"] }));
afterEach(() => void vi.useRealTimers());

describe("overuren per week", () => {
  for (const mode of ["weekly", "daily"]) {
    it.each([[[10, 6, 8, 8, 8], 0], [[11, 7, 8, 8, 8], 2], [[9, 5, 8, 8, 8], -2]])(`verrekent dagen binnen de week (bewaard als ${mode}): %j geeft %i uur`, async (hours, expected) => {
      seed(week("2027-02-01", hours), { profile: { overtime_calculation_mode: mode } });
      expect(await net("2027-02-01")).toBe(expected);
      const o = await saldo();
      expect([o.calculationMode, o.balanceMinutes]).toEqual(["weekly", Math.max(0, expected) * 60]);
      // De dagen blijven zichtbaar met hun eigen verschil.
      expect(o.weeks[0]!.days.slice(0, 2).map((d) => d.diffMinutes / 60)).toEqual([hours[0]! - 8, hours[1]! - 8]);
      const r = await report("2027-02");
      expect(r.mode).toBe("weekly");
      expect([r.weeks[0]!.days[0]!.overMinutes, r.weeks[0]!.days[1]!.shortMinutes]).toEqual([(hours[0]! - 8) * 60, (8 - hours[1]!) * 60]);
    });
  }
  it("draagt een tekort niet over naar een andere week", async () => {
    seed([...week("2027-02-01", [10, 8, 8, 8, 8]), ...week("2027-02-08", [5, 8, 8, 8, 8])]);
    expect([await net("2027-02-01"), await net("2027-02-08")]).toEqual([2, -3]);
    expect((await saldo()).balanceMinutes).toBe(120);
  });
  it("rekent zaterdag en zondag bij dezelfde week, maandag niet meer", async () => {
    seed([...week("2027-02-01", [8, 8, 8, 8, 4, 2, 2]), ...week("2027-02-08", [10, 8, 8, 8, 8])]);
    expect([await net("2027-02-01"), await net("2027-02-08")]).toEqual([0, 2]);
  });
  it("houdt een week over de maandgrens als één week", async () => {
    // Week van maandag 29 maart 2027: woensdag 31 maart 2 uur meer, vrijdag 2 april 2 uur minder.
    seed(week("2027-03-29", [0, 8, 10, 8, 6]));
    // Paasmaandag 29 maart vraagt geen uren.
    expect([await net("2027-03-29", "2027-03"), await net("2027-03-29", "2027-04")]).toEqual([0, 0]);
    for (const month of ["2027-03", "2027-04"]) expect((await report(month)).month_totals.overMinutes).toBe(0);
  });
  it("volgt Belgische dagen en echte duur bij de overgang naar zomer- en wintertijd", async () => {
    // Zondag 28 maart 00:30–04:30 op de klok is 3 uur; zondag 31 oktober 00:30–04:30 is 5 uur.
    seed([...week("2027-03-22", [8, 8, 8, 8, 5]), punch("2027-03-27T23:30:00Z", 180)]);
    expect(await net("2027-03-22")).toBe(0);
    vi.setSystemTime("2027-11-17T10:00:00Z");
    seed([...week("2027-10-25", [8, 8, 8, 8, 3]), punch("2027-10-30T22:30:00Z", 300), punch("2027-10-31T23:30:00Z", 60)]);
    // De laatste tikking begint maandag 1 november 00:30 Belgische tijd en hoort bij de volgende week.
    expect(await net("2027-10-25", "2027-10")).toBe(0);
    expect((await saldo()).weeks.map((w) => w.weekStart)).toEqual(["2027-11-01", "2027-10-25"]);
  });
  it("een lopende week is voorlopig: geen tekort, en een overschot pas boven de volledige weekuren", async () => {
    const o = async (hours: number[]) => { seed(week("2027-06-14", hours)); const s = await saldo(); return [s.weeks[0]!.isCurrentWeek, s.balanceMinutes, s.deficitMinutes]; };
    vi.setSystemTime("2027-06-18T20:00:00Z");
    expect(await o([10, 4])).toEqual([true, 0, 0]);
    expect(await o([10, 8, 8, 8, 8])).toEqual([true, 120, 0]);
    expect((await report("2027-06")).weeks.find((w) => w.weekStart === "2027-06-14")!.shortMinutes).toBeNull();
  });
  it("ziekte en feestdag vragen geen uren; verlof dekt enkel een tekort", async () => {
    const absent = (absence_type: string) => ({ tables: { tk_employee_absences: [{ absence_type, starts_on: "2027-02-05", ends_on: "2027-02-05", status: "approved" }] } });
    for (const [hours, type, expected] of [[[10, 6, 8, 8], "sick", 0], [[11, 7, 8, 8], "sick", 2], [[9, 5, 8, 8], "sick", -2], [[10, 6, 8, 8], "vacation", 0]] as const) {
      seed(week("2027-02-01", [...hours]), absent(type));
      expect(await net("2027-02-01"), `${type} ${hours}`).toBe(expected);
    }
    seed(week("2027-05-03", [10, 6, 8, 0, 8])); // Hemelvaart, donderdag 6 mei
    expect(await net("2027-05-03")).toBe(0);
  });
  it("rekent meteen met een verbeterde tikking", async () => {
    seed(week("2027-02-01", [11, 7, 8, 8, 8]));
    expect(await net("2027-02-01")).toBe(2);
    db.tables["tk_time_entries"]![0]!["clock_out"] = "2027-02-01T14:00:00Z";
    expect(await net("2027-02-01")).toBe(0);
  });
  it("laat geboekte correcties en uitbetalingen exact staan", async () => {
    const tables = { tk_overtime_adjustments: [
      { source_week: "2027-02-01", adjustment_type: "extra", minutes: 680, leave_request_id: null }, { source_week: "2027-02-01", adjustment_type: "paid", minutes: 480, leave_request_id: null }] };
    for (const mode of ["weekly", "daily"]) {
      seed([...week("2027-02-01", [10, 6, 8, 8, 8]), ...week("2027-02-08", [9, 5, 8, 8, 8])], { profile: { overtime_calculation_mode: mode }, tables });
      const o = await saldo();
      expect([o.extraMinutes, o.paidMinutes, o.balanceMinutes]).toEqual([680, 480, 200]);
      expect(db.writes).toEqual([]);
    }
  });
});

describe("wie de weekregel volgt", () => {
  it("andere bedrijven en onderaannemers houden hun bewaarde keuze; zonder keuze is het per week", async () => {
    expect([storedMode("daily"), storedMode("weekly"), storedMode(null), storedMode(undefined), storedMode("")]).toEqual(["daily", "weekly", "weekly", "weekly", "weekly"]);
    expect([balanceMode("daily", { home: true, contractor: false }), balanceMode("daily", { home: false, contractor: false }), balanceMode("daily", { home: true, contractor: true })]).toEqual(["weekly", "daily", "daily"]);
    for (const over of [{ tenant_id: OTHER }, { is_contractor: true }]) {
      seed(week("2027-06-14", [8, 8, 8]), { profile: { ...over, overtime_calculation_mode: "daily" } });
      expect((await saldo()).calculationMode).toBe("daily");
    }
    seed([], { profile: { overtime_calculation_mode: null } });
    expect((await overtimeFor(db, P, me() as any)).calculationMode).toBe("weekly");
    expect((await buildOvertime(db, P, 40)).calculationMode).toBe("weekly");
  });
  it("een onderaannemer houdt zijn cijfers", async () => {
    const figures = async (mode: string) => { seed(week("2027-02-01", [10, 6, 8, 8, 9]), { profile: { is_contractor: true, overtime_calculation_mode: mode } }); const o = await saldo(); return [o.calculationMode, o.balanceMinutes, o.deficitMinutes, o.weeks[0]!.days[0]!.diffMinutes]; };
    expect(await figures("daily")).toEqual(["daily", 60, 0, 120]);
    expect(await figures("weekly")).toEqual(["weekly", 60, 0, 0]);
  });
  it("bewaart een werknemer per week, ook zonder of met een andere keuze, en laat een onderaannemer kiezen", async () => {
    const save = async (data: Row) => { seed([], { profile: { employee_id: "x" } }); await (saveEmployeeProfile as any)({ employee_id: P, weekly_hours: "40", ...data }); return db.tables["tk_employee_profiles"]!.find((p) => p["employee_id"] === P)!["overtime_calculation_mode"]; };
    const rates = { is_contractor: true, day_hourly_rate: "30", special_hourly_rate: "40" };
    expect([await save({}), await save({ overtime_calculation_mode: "daily" }), await save({ overtime_calculation_mode: "weekly" })]).toEqual(["weekly", "weekly", "weekly"]);
    expect([await save(rates), await save({ ...rates, overtime_calculation_mode: "daily" })]).toEqual(["weekly", "daily"]);
  });
});

it("het loon blijft los van de interne weekregel en een betaalde maand blijft staan", async () => {
  const payroll = { status: "employee", wage_mode: "hourly", hourly_wage: 20, monthly_wage: null, bv_scale: "I", dependents: 0, holiday_pay_enabled: false, year_end_bonus_enabled: false };
  const settings = { id: "s", employee_rsz_pct: 0, employer_rsz_pct: 0, student_employee_pct: 0, student_employer_pct: 0, student_yearly_hours_limit: 600, holiday_pay_reserve_pct: 0, year_end_bonus_reserve_pct: 0, bv_brackets: [], dependent_reduction_per_person: 0, disclaimer: "" };
  const load = (mode: string, tables: Record<string, Row[]> = {}) => {
    seed([...week("2027-05-03", [10, 6, 8, 0, 8]), ...week("2027-05-10", [10, 8, 8, 8, 8])], { profile: { overtime_calculation_mode: mode }, tables });
    db.tables["tk_payroll_settings"] = [settings];
    Object.assign(db.tables["tk_employees"]![0]!, { payroll_profiles: payroll, employee_profiles: me() });
  };
  // Feestdagloon volgt de bewaarde keuze van het dossier: vast dagrooster berekend, anders te bevestigen.
  const wage = async (mode: string) => { load(mode); const [row] = (await (calculatePayrollMonth as any)({ period: "2027-05", preview: true })).preview; return [row.snapshot.paidHolidays.length, row.snapshot.bankedOvertimeMinutes, row.warnings.join().includes("feestdagloon")]; };
  expect(await wage("daily")).toEqual([2, 120, false]);
  expect(await wage("weekly")).toEqual([0, 120, true]);
  const run = { period_month: "2027-05-01", gross: 999, paid_at: "2027-06-02T10:00:00Z" };
  load("daily", { tk_payroll_runs: [run] });
  await (calculatePayrollMonth as any)({ period: "2027-05" });
  expect(db.tables["tk_payroll_runs"]).toHaveLength(1);
  expect(db.tables["tk_payroll_runs"]![0]).toMatchObject(run);
});
