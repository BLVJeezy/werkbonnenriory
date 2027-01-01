import { assertAccountAdmin } from "@/lib/admin-accounts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
type AuthClient = SupabaseClient<Database>;
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { compare } from "bcryptjs";
import { requireApprovedDevice } from "@/lib/tikklok/device-access.server";
import {
  computePayroll,
  type PayrollComputationResult,
  type PayrollSettings,
  type PayrollStatus,
  statusLabel,
} from "@/lib/tikklok/payroll-engine";
import { splitWorkedMinutes } from "@/lib/tikklok/special-hours";
import { crossesBoundary, DAY_BOUNDARY, NO_PAID_NEIGHBOURS, payrollMonthOf, payrollWindow, periodHours, type PaidNeighbours, type PeriodHours } from "@/lib/tikklok/payroll-hours";
import { brusselsMidnight } from "@/lib/employee-portal";
import { addDays, scheduleByDay, toRegime, weekStartOf, type HoursHistoryRow } from "@/lib/tikklok/overtime-rules";
import { checkClock, daysBetween, dayShort, SUSPECT_CODES, type ClockEntry } from "@/lib/tikklok/clock-checks";
import { normalizeSimulation, simulationSchema, monthlyOvertimeMinutes } from "@/lib/tikklok/payroll-simulation";
import { normalizeAdvances } from "@/lib/tikklok/salary-advances";
import { fetchAll } from '@/lib/fetch-all';
import { calculatePaidHolidays, holidayParametersSchema, type HolidayParameter, type PaidHolidayLine } from "@/lib/tikklok/paid-holidays";
import { loadHolidayParameters, loose, schemaMissing } from "@/lib/tikklok/pending-schema.server";
import { contractMonth, personnelCost, completePersonnelTotal, overlappingPersonnelCategories, personnelCategory } from './personnel-budget';

async function ensureAdmin(client: AuthClient, userId: string) {
  await assertAccountAdmin(client, userId);
}

async function loadSettings(): Promise<PayrollSettings & { id: string; disclaimer: string }> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.from("tk_payroll_settings").select("*").limit(1).maybeSingle();
  if (error || !data) throw new Error("Instellingen niet gevonden");
  return {
    id: data.id,
    employee_rsz_pct: Number(data.employee_rsz_pct),
    employer_rsz_pct: Number(data.employer_rsz_pct),
    student_employee_pct: Number(data.student_employee_pct),
    student_employer_pct: Number(data.student_employer_pct),
    student_yearly_hours_limit: data.student_yearly_hours_limit,
    holiday_pay_reserve_pct: Number(data.holiday_pay_reserve_pct),
    year_end_bonus_reserve_pct: Number(data.year_end_bonus_reserve_pct),
    bv_brackets: data.bv_brackets as any,
    dependent_reduction_per_person: Number(data.dependent_reduction_per_person),
    disclaimer: data.disclaimer,
  };
}

function monthRange(period: string) {
  // period = "YYYY-MM"
  const [y = 0, m = 0] = period.split("-").map(Number);
  if (!y || !m) throw new Error("Ongeldige periode");
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  return { from: from.toISOString(), to: to.toISOString(), firstDay: from.toISOString().slice(0, 10) };
}

// ---------- Settings ----------

export const getPayrollSettings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    await ensureAdmin(context.supabase, context.userId);
    return loadSettings();
  });

export const updatePayrollSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: Partial<PayrollSettings> & { disclaimer?: string }) => data)
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const current = await loadSettings();
    const patch: any = {};
    const numericKeys: (keyof PayrollSettings)[] = [
      "employee_rsz_pct","employer_rsz_pct","student_employee_pct","student_employer_pct",
      "holiday_pay_reserve_pct","year_end_bonus_reserve_pct","dependent_reduction_per_person",
    ];
    for (const k of numericKeys) if (data[k] !== undefined) patch[k] = data[k];
    if (data.student_yearly_hours_limit !== undefined) patch.student_yearly_hours_limit = data.student_yearly_hours_limit;
    if (data.bv_brackets !== undefined) patch.bv_brackets = data.bv_brackets;
    if (data.disclaimer !== undefined) patch.disclaimer = data.disclaimer;
    const { error } = await supabaseAdmin.from("tk_payroll_settings").update(patch).eq("id", current.id);
    if (error) throw new Error("Instellingen opslaan mislukt");
    return { ok: true };
  });

// ---------- Profiles ----------

export type PayrollProfileRow = {
  employee_id: string;
  employee_name: string;
  status: PayrollStatus;
  status_label: string;
  barema: string | null;
  wage_mode: "monthly" | "hourly";
  monthly_wage: number | null;
  hourly_wage: number | null;
  weekly_hours: number | null;
  bv_scale: "I" | "II" | "III";
  dependents: number;
  holiday_pay_enabled: boolean;
  year_end_bonus_enabled: boolean;
  fixed_bv_monthly: number | null;
  notes: string | null;
  simulation_parameters: ReturnType<typeof normalizeSimulation>;
  holiday_parameters: HolidayParameter[];
};

export const listPayrollProfiles = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }): Promise<PayrollProfileRow[]> => {
    await ensureAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: emps, error: e1 } = await supabaseAdmin
      .from("tk_employees").select("id, name").order("name");
    if (e1) throw new Error("Kon personeel niet ophalen");
    const { data: profs, error: e2 } = await supabaseAdmin
      .from("tk_payroll_profiles").select("*");
    if (e2) throw new Error("Kon loonprofielen niet ophalen");
    const map = new Map((profs ?? []).map((p) => [p.employee_id, p]));
    return (emps ?? []).map((e) => {
      const p = map.get(e.id);
      const status = (p?.status ?? "employee") as PayrollStatus;
      return {
        employee_id: e.id,
        employee_name: e.name,
        status,
        status_label: statusLabel(status),
        barema: p?.barema ?? null,
        wage_mode: (p?.wage_mode ?? "monthly") as "monthly" | "hourly",
        monthly_wage: p?.monthly_wage != null ? Number(p.monthly_wage) : null,
        hourly_wage: p?.hourly_wage != null ? Number(p.hourly_wage) : null,
        weekly_hours: p?.weekly_hours != null ? Number(p.weekly_hours) : null,
        bv_scale: (p?.bv_scale ?? "I") as "I" | "II" | "III",
        dependents: p?.dependents ?? 0,
        holiday_pay_enabled: p?.holiday_pay_enabled ?? true,
        year_end_bonus_enabled: p?.year_end_bonus_enabled ?? true,
        fixed_bv_monthly: p?.fixed_bv_monthly != null ? Number(p.fixed_bv_monthly) : null,
        notes: p?.notes ?? null,
        simulation_parameters: normalizeSimulation(p?.simulation_parameters),
        holiday_parameters: holidayParametersSchema.catch([]).parse((p as { holiday_parameters?: unknown } | undefined)?.holiday_parameters ?? []),
      };
    });
  });

const profileSchema = z.object({
  employee_id: z.string().uuid(),
  status: z.enum(["employee","temp","student","director"]),
  barema: z.string().max(80).nullable().optional(),
  wage_mode: z.enum(["monthly","hourly"]),
  monthly_wage: z.number().nonnegative().nullable().optional(),
  hourly_wage: z.number().nonnegative().nullable().optional(),
  weekly_hours: z.number().nonnegative().nullable().optional(),
  bv_scale: z.enum(["I","II","III"]),
  dependents: z.number().int().min(0).max(20),
  holiday_pay_enabled: z.boolean(),
  year_end_bonus_enabled: z.boolean(),
  fixed_bv_monthly: z.number().nonnegative().nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  simulation_parameters: simulationSchema.optional(),
  holiday_parameters: holidayParametersSchema.optional(),
});

export const savePayrollProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: any) => profileSchema.parse(data))
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("tk_payroll_profiles")
      .upsert({ employee_id: data.employee_id, status: data.status, wage_mode: data.wage_mode, bv_scale: data.bv_scale, dependents: data.dependents, holiday_pay_enabled: data.holiday_pay_enabled, year_end_bonus_enabled: data.year_end_bonus_enabled, barema: data.barema ?? null, monthly_wage: data.monthly_wage ?? null, hourly_wage: data.hourly_wage ?? null, weekly_hours: data.weekly_hours ?? null, fixed_bv_monthly: data.fixed_bv_monthly ?? null, notes: data.notes ?? null, simulation_parameters: data.simulation_parameters ?? {} }, { onConflict: "employee_id" });
    if (error) throw new Error("Loonprofiel opslaan mislukt");
    if (data.holiday_parameters) {
      // Separate write: the column comes from a pending database file. Until it exists an
      // empty list changes nothing, and a filled list is refused instead of silently dropped.
      const { error: holidayError } = await loose(supabaseAdmin).from("tk_payroll_profiles").update({ holiday_parameters: data.holiday_parameters }).eq("employee_id", data.employee_id);
      if (holidayError && !(schemaMissing(holidayError) && data.holiday_parameters.length === 0)) {
        throw new Error(schemaMissing(holidayError) ? "Feestdagen kunnen pas bewaard worden na de database-update van de tikklok" : "Feestdagen opslaan mislukt");
      }
    }
    return { ok: true };
  });

// ---------- Runs (calculation) ----------

/** Onderaannemers: de bestaande telling, ongewijzigd (volledige registratie in de UTC-maand van het intikken, ruwe duur). */
function contractorHours(entries: ClockEntry[], fromISO: string): PeriodHours {
  let total = 0, day = 0, special = 0;
  const days = new Set<string>();
  for (const row of entries.filter((e) => Date.parse(e.clock_in) >= Date.parse(fromISO))) {
    const split = splitWorkedMinutes(row.clock_in, row.clock_out);
    total += split.totalMinutes ?? 0;
    if ((split.totalMinutes ?? 0) > 0) days.add(new Date(row.clock_in).toLocaleDateString("en-CA", { timeZone: "Europe/Brussels" }));
    day += split.dayMinutes ?? 0;
    special += split.specialMinutes ?? 0;
  }
  return { total, day, special, dates: [...days], suspect: [], movedMinutes: 0 };
}

const entryLoader = async () => {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { loadClockEntries } = await import("@/lib/tikklok/clock-entries.server");
  return (employeeId: string, from: string, to: string) => loadClockEntries(supabaseAdmin, employeeId, from, to);
};

async function studentHoursThisYear(employeeId: string, period: string, contractor = false) {
  const load = await entryLoader(), year = Number(period.slice(0, 4));
  if (contractor) {
    const from = new Date(Date.UTC(year, 0, 1)).toISOString();
    return contractorHours(await load(employeeId, from, new Date(Date.UTC(year + 1, 0, 1)).toISOString()), from).total / 60;
  }
  const from = `${year}-01-01`, to = `${year + 1}-01-01`;
  return periodHours(await load(employeeId, brusselsMidnight(from), brusselsMidnight(to)), from, to, Date.now()).total / 60;
}

type PayrollPerson = { weekly_hours?: number | string | null; daily_schedule?: unknown; employment_start_date?: string | null; overtime_calculation_mode?: string | null; is_contractor?: boolean | null } | null | undefined;

/**
 * Uren van één loonmaand plus alles wat bewaren of als betaald markeren tegenhoudt. Bij een onderaannemer is dat niets:
 * die houdt zijn bestaande telling.
 */
async function payrollHours(employeeId: string, period: string, person: PayrollPerson, status: string) {
  const load = await entryLoader();
  if (person?.is_contractor) {
    const { from, to } = monthRange(period);
    return { hours: contractorHours(await load(employeeId, from, to), from), reasons: [] as string[], history: null, paid: NO_PAID_NEIGHBOURS, crosses: false };
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const w = payrollWindow(period);
  const [entries, { data: neighbours, error: neighbourError }, { data: history, error: historyError }] = await Promise.all([
    // Een dag extra aan elke kant: genoeg om te zien wat door de oude UTC-grens verschoof.
    load(employeeId, brusselsMidnight(addDays(w.firstDay, -1)), brusselsMidnight(addDays(w.nextDay, 1))),
    supabaseAdmin.from("tk_payroll_runs").select("period_month, paid_at, snapshot").eq("employee_id", employeeId).in("period_month", [`${w.previous}-01`, w.nextDay]),
    supabaseAdmin.from("tk_employee_hours_history").select("effective_from, weekly_hours, daily_schedule, created_at").eq("employee_id", employeeId).order("effective_from").order("created_at"),
  ]);
  if (neighbourError) throw new Error("Eerder berekende lonen konden niet worden geladen");
  if (historyError) throw new Error("Urenhistoriek voor feestdagloon kon niet worden geladen");
  const now = Date.now();
  type Snapshot = { dayBoundary?: string; paidNeighbours?: PaidNeighbours } | null;
  /** Betaald volgens de oude grens, of daarna bewust op die oude toewijzing afgestemd. */
  const settled = (month: string, side: keyof PaidNeighbours) => {
    const run = (neighbours ?? []).find((n) => n.period_month === `${month}-01`), snapshot = run?.snapshot as Snapshot | undefined;
    return !!run && ((!!run.paid_at && snapshot?.dayBoundary !== DAY_BOUNDARY) || !!snapshot?.paidNeighbours?.[side]);
  };
  const paid: PaidNeighbours = { previous: settled(w.previous, "next"), next: settled(w.next, "previous") };
  const hours = periodHours(entries, w.firstDay, w.nextDay, now, paid);
  const reasons: string[] = [];
  if (hours.suspect.length) reasons.push("registraties overlappen of kloppen niet; verbeter ze eerst bij Rapporten");
  const start = person?.employment_start_date;
  const schedule = scheduleByDay((history ?? []) as HoursHistoryRow[], toRegime(person?.weekly_hours == null ? null : Number(person.weekly_hours), person?.daily_schedule ?? null), person?.overtime_calculation_mode === "weekly" ? "weekly" : "daily", (day) => !start || day >= start);
  // Ook de weken die over de maandgrens lopen: hun weektotaal bepaalt mee de overuren van deze maand.
  const gaps = status === "temp" || status === "director" ? [] : daysBetween(weekStartOf(w.firstDay), addDays(weekStartOf(addDays(w.nextDay, -1)), 6)).filter((day) => schedule(day).gap);
  if (gaps[0]) reasons.push(`het uurrooster van ${dayShort(gaps[0])}${gaps.length > 1 ? ` en ${gaps.length - 1} andere dagen` : ""} staat niet vast; vul de ingangsdatum of het dagrooster aan in het dossier`);
  return { hours, reasons, history: history ?? [], paid, crosses: crossesBoundary(entries, now, [w.previous, period]) || crossesBoundary(entries, now, [period, w.next]) };
}

export const calculatePayrollMonth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: { period: string; preview?: boolean }) => {
    if (!/^\d{4}-\d{2}$/.test(data?.period ?? "")) throw new Error("Ongeldige periode (YYYY-MM)");
    return { period: data.period, preview: data.preview === true };
  })
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const settings = await loadSettings();
    const { firstDay } = monthRange(data.period);
    // Een betaald loon is een afgesloten document: het wordt nooit opnieuw berekend of overschreven.
    const { data: paidRuns, error: paidError } = await supabaseAdmin.from("tk_payroll_runs").select("employee_id, paid_at").eq("period_month", firstDay).not("paid_at", "is", null);
    if (paidError) throw new Error("Eerder betaalde lonen konden niet worden geladen");
    const paidIds = new Set((paidRuns ?? []).map((run) => run.employee_id));

    const { data: emps, error } = await supabaseAdmin
      .from("tk_employees")
      .select("id, name, active, payroll_profiles:tk_payroll_profiles(status, wage_mode, monthly_wage, hourly_wage, bv_scale, dependents, holiday_pay_enabled, year_end_bonus_enabled, fixed_bv_monthly, barema, weekly_hours, simulation_parameters), employee_profiles:tk_employee_profiles(*)")
      .eq("active", true);
    if (error) throw new Error("Kon personeel niet ophalen");

    const rows: any[] = [];
    const blocked: string[] = [], blockedReasons: string[] = [], kept: string[] = [];
    for (const e of emps ?? []) {
      const p = (e as any).payroll_profiles as any;
      if (!p) continue; // geen profiel → niet berekenen
      const hr = (e as any).employee_profiles;
      if (paidIds.has(e.id) && !data.preview) { kept.push(e.name); continue; }
      const { hours: worked, reasons, history: loadedHistory, paid } = await payrollHours(e.id, data.period, hr, p.status);
      // Een loon op betwistbare uren of een onbekend rooster wordt nooit bewaard; een eerdere berekening blijft staan.
      if (reasons.length && !data.preview) { blocked.push(e.name); blockedReasons.push(`${e.name}: ${reasons.join("; ")}`); continue; }
      let yearHours: number | undefined = undefined;
      if (p.status === "student") yearHours = (await studentHoursThisYear(e.id, data.period, Boolean(hr?.is_contractor))) - worked.total / 60;

      const { buildOvertime } = await import("@/lib/tikklok/hr.functions");
      const overtime = await buildOvertime(supabaseAdmin, e.id, hr?.weekly_hours == null ? null : Number(hr.weekly_hours), hr?.employment_start_date, hr?.daily_schedule, hr?.overtime_calculation_mode === "weekly" ? "weekly" : "daily", true);
      // De overuren volgen dezelfde maandgrens als de gewerkte uren, ook naast een al betaalde maand.
      const bankedMinutes = monthlyOvertimeMinutes(hr?.is_contractor ? overtime.weeks : overtime.weeks.map((week) => ({ ...week, slices: week.slices.map((s) => ({ ...s, date: `${payrollMonthOf(s.date, s.startedAt, data.period, paid)}-${s.date.slice(8)}` })) })), data.period);
      const advances = normalizeAdvances(hr?.salary_advances).reduce((sum, a) => sum + a.amount, 0);
      const simulation = normalizeSimulation(p.simulation_parameters);
      const { data: history, error: historyError } = loadedHistory ? { data: loadedHistory, error: null } : await supabaseAdmin.from("tk_employee_hours_history").select("effective_from, weekly_hours, daily_schedule").eq("employee_id", e.id).order("effective_from");
      if (historyError) throw new Error("Urenhistoriek voor feestdagloon kon niet worden geladen");
      const { data: absences, error: absenceError } = hr?.is_contractor || p.wage_mode !== "hourly" ? { data: [], error: null } : await supabaseAdmin.from("tk_employee_absences").select("absence_type").eq("employee_id", e.id).eq("status", "approved").lt("starts_on", payrollWindow(data.period).nextDay).gte("ends_on", firstDay);
      if (absenceError) throw new Error("Afwezigheden konden niet worden geladen");
      const { data: sickNotes, error: sickError } = hr?.is_contractor ? { data: [], error: null } : await supabaseAdmin.from("tk_leave_requests").select("starts_on, ends_on").eq("employee_id", e.id).eq("request_type", "sick").eq("status", "pending").lt("starts_on", payrollWindow(data.period).nextDay).gte("ends_on", firstDay).order("starts_on");
      if (sickError) throw new Error("Ziektebriefjes konden niet worden geladen");
      const notes = [
        ...(reasons.length ? [`Kan nog niet bewaard worden: ${reasons.join("; ")}.`] : []),
        ...(overtime.missingMinutes ? ["Het openstaande overurensaldo mist een beginsaldo: zie Overuren."] : []),
        ...(worked.movedMinutes ? [`${worked.movedMinutes} minuten rond middernacht op de maandgrens volgen de al betaalde buurmaand, zodat ze niet dubbel of niet betaald worden.`] : []),
        ...(sickNotes?.length ? [`Ziekmelding of ziektebriefje nog te verwerken: ${sickNotes.map((r) => `${r.starts_on.split("-").reverse().join("/")} t/m ${r.ends_on.split("-").reverse().join("/")}`).join(", ")}. Deze dagen zijn nog niet als ziekte geregistreerd.`] : []),
        ...(absences?.length ? ["Goedgekeurde afwezigheid in deze maand: loon voor ziekte, verlof of gewettigde afwezigheid is niet in dit bedrag berekend. Controleer dit bij het sociaal secretariaat."] : []),
      ];
      const holidays = calculatePaidHolidays({
        period: data.period, eligible: p.status === "employee" && !hr?.is_contractor,
        monthly: p.wage_mode === "monthly", hourlyRate: Number(p.hourly_wage ?? 0),
        startDate: hr?.employment_start_date ?? null, variable: hr?.overtime_calculation_mode === "weekly",
        current: { weekly_hours: hr?.weekly_hours ?? null, daily_schedule: hr?.daily_schedule ?? null },
        history: history ?? [], parameters: holidayParametersSchema.catch([]).parse(await loadHolidayParameters(supabaseAdmin, e.id)), workedDates: worked.dates,
      });
      const result = computePayroll({
        profile: {
          status: p.status,
          wage_mode: p.wage_mode,
          monthly_wage: p.monthly_wage != null ? Number(p.monthly_wage) : null,
          hourly_wage: p.hourly_wage != null ? Number(p.hourly_wage) : null,
          bv_scale: p.bv_scale,
          dependents: p.dependents,
          holiday_pay_enabled: p.holiday_pay_enabled,
          year_end_bonus_enabled: p.year_end_bonus_enabled,
          fixed_bv_monthly: p.fixed_bv_monthly != null ? Number(p.fixed_bv_monthly) : null,
        },
        settings,
        workedMinutes: worked.total,
        studentYearHoursSoFar: yearHours,
        workedDays: worked.dates.length,
        bankedOvertimeMinutes: p.status === "temp" || p.status === "director" ? 0 : bankedMinutes,
        advances, simulation,
        paidHolidayMinutes: holidays.minutes,
        paidHolidayGross: holidays.gross,
      });

      rows.push({
        employee_id: e.id,
        period_month: firstDay,
        status: p.status,
        worked_minutes: worked.total,
        worked_day_minutes: worked.day,
        worked_special_minutes: worked.special,
        gross: result.gross,
        rsz_employee: result.rszEmployee,
        rsz_employer: result.rszEmployer,
        taxable: result.taxable,
        bv: result.bv,
        net: result.net,
        holiday_pay_reserve: result.holidayPayReserve,
        year_end_bonus_reserve: result.yearEndBonusReserve,
        employer_cost: result.employerCost,
        warnings: [...result.warnings, ...holidays.warnings, ...notes],
        snapshot: { profile: p, settings, workedMinutes: worked.total, workedDays: worked.dates.length, bankedOvertimeMinutes: bankedMinutes, ...(hr?.is_contractor ? {} : { dayBoundary: DAY_BOUNDARY, paidNeighbours: paid }), overtimeOpenMinutes: overtime.balanceMinutes, paidHolidays: holidays.lines, breakdown: result },
      });
    }

    if (data.preview) return { calculated: rows.length, keptPaid: 0, blocked, blockedReasons, kept, preview: rows };
    const { savePayrollRuns } = await import("./payroll-save.server");
    return { ...(await savePayrollRuns(supabaseAdmin, firstDay, rows)), blocked, blockedReasons, kept, preview: [] };
  });

export type PayrollRunRow = {
  id: string;
  employee_id: string;
  employee_name: string;
  status: PayrollStatus;
  status_label: string;
  period_month: string;
  worked_minutes: number;
  gross: number;
  rsz_employee: number;
  rsz_employer: number;
  taxable: number;
  bv: number;
  net: number;
  employer_cost: number;
  holiday_pay_reserve: number;
  year_end_bonus_reserve: number;
  warnings: string[];
  paid_at: string | null;
  hourly_wage: number | null;
  monthly_wage: number | null;
  wage_mode: "monthly" | "hourly";
  overtime_open_minutes: number;
  job_category: string | null;
  job_title: string | null;
  breakdown: PayrollComputationResult | null;
  paid_holidays: PaidHolidayLine[];
  overtime_value: number;
  banked_overtime_minutes: number;
  payable: number;
};

async function loadPayrollRunRows(period: string): Promise<PayrollRunRow[]> {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { firstDay } = monthRange(period);
    const { data: rows, error } = await supabaseAdmin
      .from("tk_payroll_runs")
      .select("id, employee_id, period_month, status, worked_minutes, gross, rsz_employee, rsz_employer, taxable, bv, net, employer_cost, holiday_pay_reserve, year_end_bonus_reserve, warnings, paid_at, snapshot, employees:tk_employees!inner(name)")
      .eq("period_month", firstDay);
    if (error) throw new Error("Loongegevens ophalen mislukt");
    const ids = (rows ?? []).map((r: any) => r.employee_id);
    const { data: profiles } = ids.length
      ? await supabaseAdmin.from("tk_employee_profiles").select("employee_id, weekly_hours, employment_start_date, daily_schedule, overtime_calculation_mode, job_category, job_title").in("employee_id", ids)
      : { data: [] as any[] };
    const pmap = new Map((profiles ?? []).map((p: any) => [p.employee_id, p]));
    const { buildOvertime } = await import("@/lib/tikklok/hr.functions");
    const overtimeMap = new Map<string, number>();
    for (const id of ids) {
      const p: any = pmap.get(id);
      try {
        const o = await buildOvertime(supabaseAdmin, id, p?.weekly_hours == null ? null : Number(p.weekly_hours), p?.employment_start_date ?? null, p?.daily_schedule ?? null, p?.overtime_calculation_mode === "weekly" ? "weekly" : "daily");
        overtimeMap.set(id, Math.max(0, o.balanceMinutes));
      } catch { overtimeMap.set(id, 0); }
    }
    return [...(rows ?? [])].sort((a: any, b: any) => String(a.employees?.name ?? "").localeCompare(String(b.employees?.name ?? ""), "nl")).map((r: any) => ({
      paid_at: r.paid_at ?? null,
      hourly_wage: r.snapshot?.profile?.hourly_wage != null ? Number(r.snapshot.profile.hourly_wage) : null,
      monthly_wage: r.snapshot?.profile?.monthly_wage != null ? Number(r.snapshot.profile.monthly_wage) : null,
      wage_mode: r.snapshot?.profile?.wage_mode === "hourly" ? "hourly" : "monthly",
      overtime_open_minutes: r.snapshot?.overtimeOpenMinutes ?? overtimeMap.get(r.employee_id) ?? 0,
      breakdown: r.snapshot?.breakdown ?? null,
      paid_holidays: r.snapshot?.paidHolidays ?? [],
      overtime_value: Math.round((r.snapshot?.overtimeOpenMinutes ?? overtimeMap.get(r.employee_id) ?? 0) / 60 * Number(r.snapshot?.profile?.hourly_wage ?? 0) * 1.5 * 100) / 100,
      banked_overtime_minutes: r.snapshot?.bankedOvertimeMinutes ?? 0,
      payable: r.snapshot?.breakdown?.payable ?? Number(r.net),
      job_category: (pmap.get(r.employee_id) as any)?.job_category ?? null,
      job_title: (pmap.get(r.employee_id) as any)?.job_title ?? null,
      id: r.id,
      employee_id: r.employee_id,
      employee_name: r.employees?.name ?? "Onbekend",
      status: r.status as PayrollStatus,
      status_label: statusLabel(r.status as PayrollStatus),
      period_month: r.period_month,
      worked_minutes: r.worked_minutes,
      gross: Number(r.gross),
      rsz_employee: Number(r.rsz_employee),
      rsz_employer: Number(r.rsz_employer),
      taxable: Number(r.taxable),
      bv: Number(r.bv),
      net: Number(r.net),
      employer_cost: Number(r.employer_cost),
      holiday_pay_reserve: Number(r.holiday_pay_reserve),
      year_end_bonus_reserve: Number(r.year_end_bonus_reserve),
      warnings: (r.warnings as string[]) ?? [],
    }));
}

export const listPayrollRuns = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: { period: string }) => {
    if (!/^\d{4}-\d{2}$/.test(data?.period ?? "")) throw new Error("Ongeldige periode");
    return { period: data.period };
  })
  .handler(async ({ data, context }): Promise<PayrollRunRow[]> => {
    await ensureAdmin(context.supabase, context.userId);
    return loadPayrollRunRows(data.period);
  });

export const markPayrollPaid = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: { period: string; paid: boolean }) => {
    if (!/^\d{4}-\d{2}$/.test(data?.period ?? "")) throw new Error("Ongeldige periode");
    return { period: data.period, paid: data.paid !== false };
  })
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { firstDay } = monthRange(data.period);
    if (data.paid) {
      const { data: runs, error: runError } = await supabaseAdmin.from("tk_payroll_runs")
        .select("employee_id, status, snapshot, employees:tk_employees!inner(name, employee_profiles:tk_employee_profiles(is_contractor, weekly_hours, daily_schedule, employment_start_date, overtime_calculation_mode))").eq("period_month", firstDay).is("paid_at", null);
      if (runError) throw new Error("Status opslaan mislukt");
      const blocked: string[] = [];
      for (const run of (runs ?? []) as any[]) {
        const { reasons, crosses } = await payrollHours(run.employee_id, data.period, run.employees?.employee_profiles, run.status);
        if (crosses && run.snapshot?.dayBoundary !== DAY_BOUNDARY) reasons.push("een registratie loopt over de maandgrens en dit loon is nog met de oude grens berekend");
        if (reasons.length) blocked.push(`${run.employees.name} (${reasons.join("; ")})`);
      }
      if (blocked.length) throw new Error(`Niet als betaald gemarkeerd: ${blocked.join(", ")}. Bereken het loon daarna opnieuw.`);
    }
    const { error } = await supabaseAdmin
      .from("tk_payroll_runs")
      .update(data.paid ? { paid_at: new Date().toISOString(), paid_by: context.userId } : { paid_at: null, paid_by: null })
      .eq("period_month", firstDay)
      .filter("paid_at", data.paid ? "is" : "not.is", null);
    if (error) throw new Error("Status opslaan mislukt");
    return { ok: true };
  });

export const getPayslipCompany = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    await ensureAdmin(context.supabase, context.userId);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin.from("tk_company_settings").select("company_name, street_address, postal_code, city, enterprise_number, rsz_number").limit(1).maybeSingle();
    return data ?? { company_name: "", street_address: null, postal_code: null, city: null, enterprise_number: null, rsz_number: null };
  });

export const exportPayrollCsv = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: { period: string }) => {
    if (!/^\d{4}-\d{2}$/.test(data?.period ?? "")) throw new Error("Ongeldige periode");
    return { period: data.period };
  })
  .handler(async ({ data, context }) => {
    await ensureAdmin(context.supabase, context.userId);
    const rows = await loadPayrollRunRows(data.period);
    const header = ["Periode","Naam","Statuut","Gewerkte uren","Reguliere uren","Betaalde feestdaguren","Feestdagloon bruto (in maandloon inbegrepen)","Bruto","RSZ-basis","RSZ werknemer","RSZ werkgever","Belastbaar","Bedrijfsvoorheffing","Nettovergoedingen","Inhoudingen","Netto","Voorschotten","Te betalen","Loonkost werkgever","Opgespaarde overuren maand","Openstaande overuren","Overurenwaarde 150%"].join(";");
    const n = (v: number) => v.toFixed(2).replace(".", ",");
    const lines = rows.map((r) => [r.period_month, `"${r.employee_name.replace(/"/g, '""')}"`, r.status,
      n(r.worked_minutes / 60), n((r.breakdown?.regularMinutes ?? r.worked_minutes) / 60), n((r.breakdown?.paidHolidayMinutes ?? 0) / 60), n(r.breakdown?.paidHolidayGross ?? 0), n(r.gross), n(r.breakdown?.rszBasis ?? r.gross), n(r.rsz_employee), n(r.rsz_employer), n(r.taxable), n(r.bv), n(r.breakdown?.netAllowances ?? 0), n(r.breakdown?.deductions ?? 0), n(r.net), n(r.breakdown?.advances ?? 0), n(r.payable), n(r.employer_cost), n(r.banked_overtime_minutes / 60), n(r.overtime_open_minutes / 60), n(r.overtime_value)].join(";"));
    return { csv: [header, ...lines].join("\n"), filename: `loonexport-${data.period}.csv` };
  });

// Finance estimates: no payroll runs or journal entries are written.
const personnelInput = z.object({ companyId: z.string().uuid(), period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

async function personnelEstimate(client: AuthClient, userId: string, companyId: string, period: string) {
  await ensureAdmin(client, userId);
  const { data: company, error } = await client.from('companies').select('id').eq('id', companyId).eq('user_id', userId).eq('name', 'Riory BV').maybeSingle();
  if (error || !company) throw new Error('Geen toegang tot dit Riory-bedrijf');
  const settings = await loadSettings();
  const { from, to, firstDay, nextDay } = payrollWindow(period);
  const db = await (await import('@/lib/tenant.server')).adminDbForUser(userId);
  const [employees, profiles, hrProfiles, history, entries] = await Promise.all([
    fetchAll((a, b) => client.from('tk_employees').select('id,name,active').order('id').range(a, b)),
    fetchAll((a, b) => client.from('tk_payroll_profiles').select('*').order('id').range(a, b)),
    fetchAll((a, b) => client.from('tk_employee_profiles').select('employee_id,weekly_hours,daily_schedule,employment_start_date,is_contractor,overtime_calculation_mode').order('employee_id').range(a, b)),
    fetchAll((a, b) => client.from('tk_employee_hours_history').select('id,employee_id,effective_from,weekly_hours,daily_schedule,created_at').order('id').range(a, b)),
    fetchAll((a, b) => client.from('tk_time_entries').select('id,employee_id,clock_in,clock_out').lt('clock_in', to).or(`clock_out.gte.${from},clock_out.is.null`).order('id').range(a, b)),
  ]);
  const rows = [];
  for (const e of employees) {
    const employeeEntries = entries.filter(r => r.employee_id === e.id);
    if (!e.active && !employeeEntries.length) continue;
    const p = profiles.find(r => r.employee_id === e.id);
    const hr = hrProfiles.find(r => r.employee_id === e.id);
    if (hr?.is_contractor) continue;
    const contract = contractMonth(period, hr?.weekly_hours ?? p?.weekly_hours ?? null, hr?.daily_schedule, hr?.employment_start_date ?? null, history.filter(h => h.employee_id === e.id));
    const worked = periodHours(employeeEntries, firstDay, nextDay, Date.now());
    const minutes = worked.total;
    const warnings = [];
    let budget: number | null = null, estimated: number | null = null;
    if (!p) warnings.push('Loonprofiel ontbreekt');
    else {
      const input = { profile: { ...p, status: p.status as PayrollStatus, wage_mode: p.wage_mode as 'monthly' | 'hourly', bv_scale: p.bv_scale as 'I' | 'II' | 'III' }, settings, simulation: normalizeSimulation(p.simulation_parameters) };
      budget = !e.active ? null : contract.complete || p.wage_mode === 'monthly' || p.status === 'director'
        ? personnelCost({ ...input, workedMinutes: contract.minutes, workedDays: contract.workdays }, contract.employedFraction) : null;
      if (!contract.complete && p.status !== 'director') warnings.push('Contracturen ontbreken');
      let bankedMinutes = 0;
      if (p.status !== 'temp' && p.status !== 'director') {
        const { buildOvertime } = await import('@/lib/tikklok/hr.functions');
        const o = await buildOvertime(db, e.id, hr?.weekly_hours ?? null, hr?.employment_start_date, hr?.daily_schedule, hr?.overtime_calculation_mode === 'weekly' ? 'weekly' : 'daily', true);
        bankedMinutes = monthlyOvertimeMinutes(o.weeks, period);
        if (o.suspect.length) warnings.push('Overuren nog niet zeker: nakijken bij Overuren');
      }
      const studentYearHoursSoFar = p.status === 'student' ? Math.max(0, (await studentHoursThisYear(e.id, period)) - minutes / 60) : undefined;
      estimated = personnelCost({ ...input, workedMinutes: minutes, workedDays: worked.dates.length, bankedOvertimeMinutes: bankedMinutes, studentYearHoursSoFar }, contract.employedFraction);
      if (p.status === 'student') warnings.push('Contractbudget met studentbijdrage: jaarquotum afzonderlijk controleren');
      if (p.status === 'temp') warnings.push('Uitzendkost vereist het tarief van het uitzendkantoor');
      if (budget == null || estimated == null) warnings.push('Kostenraming onvolledig');
    }
    if (employeeEntries.some(r => !r.clock_out)) warnings.push('Open klokregistratie niet meegerekend');
    if (checkClock(employeeEntries, Date.now()).warnings.some(w => SUSPECT_CODES.has(w.code))) warnings.push('Overlappende of ongeldige klokregistratie: nakijken');
    rows.push({ id: e.id, name: e.name, contractHours: contract.minutes / 60, workedHours: minutes / 60, budget, estimated, warnings });
  }
  const { data: budgets, error: budgetError } = await client.from('fin_budgets').select('category').eq('company_id', companyId).eq('month', `${period}-01`);
  if (budgetError) throw new Error('Bestaande budgetposten controleren mislukt');
  return { rows, overlaps: overlappingPersonnelCategories((budgets ?? []).map(b => b.category)), budget: completePersonnelTotal(rows.map(r => r.budget)), estimated: completePersonnelTotal(rows.map(r => r.estimated)) };
}

export const getPersonnelBudget = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: unknown) => personnelInput.parse(data))
  .handler(({ data, context }) => personnelEstimate(context.supabase, context.userId, data.companyId, data.period));

export const savePersonnelBudget = createServerFn({ method: 'POST' }).middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: unknown) => personnelInput.parse(data))
  .handler(async ({ data, context }) => {
    const estimate = await personnelEstimate(context.supabase, context.userId, data.companyId, data.period);
    if (estimate.budget == null) throw new Error('Vul eerst de ontbrekende loon- en contractgegevens aan');
    if (estimate.overlaps.length) throw new Error('Bestaande personeelsbudgetten overlappen: pas deze eerst aan om dubbeltelling te voorkomen');
    const { error } = await context.supabase.from('fin_budgets').upsert({ company_id: data.companyId, month: `${data.period}-01`, category: personnelCategory, amount: estimate.budget }, { onConflict: 'company_id,month,category' });
    if (error) throw new Error('Personeelsbudget opslaan mislukt');
    return { amount: estimate.budget };
  });

// ---------- Employee-side (via PIN) ----------

const pinValidator = (data: { pin: string; deviceToken: string }) => {
  const pin = (data?.pin ?? "").trim();
  if (!/^\d{4,8}$/.test(pin)) throw new Error("Ongeldige PIN");
  const deviceToken = data.deviceToken?.trim();
  if (!/^[A-Za-z0-9_-]{40,100}$/.test(deviceToken)) throw new Error("Dit toestel is niet goedgekeurd");
  return { pin, deviceToken };
};

export const getMyPayslips = createServerFn({ method: "POST" })
  .inputValidator(pinValidator)
  .handler(async ({ data }) => {
    await requireApprovedDevice(data.deviceToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: employees, error } = await supabaseAdmin
      .from("tk_employees").select("id, name, active, pin").eq("active", true);
    if (error) throw new Error("Databasefout");
    let employee: (typeof employees)[number] | undefined;
    for (const c of employees ?? []) if (await compare(data.pin, c.pin)) { employee = c; break; }
    if (!employee) throw new Error("PIN niet herkend");

    const { data: runs, error: rErr } = await supabaseAdmin
      .from("tk_payroll_runs")
      .select("period_month, gross, rsz_employee, bv, net, worked_minutes, status, snapshot")
      .eq("employee_id", employee.id)
      .order("period_month", { ascending: false })
      .limit(12);
    if (rErr) throw new Error("Loonstroken ophalen mislukt");
    const settings = await loadSettings();
    return {
      name: employee.name,
      disclaimer: settings.disclaimer,
      payslips: (runs ?? []).map((r) => ({
        period_month: r.period_month,
        status: r.status,
        worked_minutes: r.worked_minutes,
        gross: Number(r.gross),
        rsz_employee: Number(r.rsz_employee),
        bv: Number(r.bv),
        net: Number(r.net),
        payable: (r.snapshot as any)?.breakdown?.payable ?? Number(r.net),
        advances: (r.snapshot as any)?.breakdown?.advances ?? 0,
        banked_overtime_minutes: (r.snapshot as any)?.bankedOvertimeMinutes ?? 0,
      })),
    };
  });
