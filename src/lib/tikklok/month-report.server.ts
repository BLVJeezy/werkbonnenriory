/* eslint-disable @typescript-eslint/no-explicit-any */
import { brusselsMidnight } from "@/lib/employee-portal";
import { fetchAll } from "@/lib/fetch-all";
import { addDays, storedMode } from "./overtime-rules";
import { checkClock, type ClockEntry } from "./clock-checks";
import type { ClockWarningRow } from "./month-report.functions";
import { buildMonthReport, monthGrid, type MonthReport } from "./month-report";
import { loadClockEntries, loadHourRecords } from "./clock-entries.server";
import { buildContractorMonth, type ContractorMonth } from "./contractor-month";
import { loadHolidayParameters, schemaMissing } from "./pending-schema.server";

/** Leest alles wat het maandrooster nodig heeft. `adjust` rekent een voorbeeld met een nog niet bewaarde wijziging. Leest alleen; een mislukte vraag geeft een fout, nooit een half rooster. */
export async function loadMonthReport(db: any, employeeId: string, month: string, now = new Date(), adjust?: (entries: ClockEntry[]) => ClockEntry[]): Promise<{ kind: "contractor"; report: ContractorMonth } | { kind: "employee"; report: MonthReport }> {
  const { gridStart, gridEnd } = monthGrid(month);
  const from = brusselsMidnight(gridStart), to = brusselsMidnight(addDays(gridEnd, 1));
  const ok = <T,>({ data, error }: { data: T; error: unknown }, what: string): T => {
    if (error) throw new Error(`${what} konden niet worden geladen`);
    return data;
  };
  const employee = ok<any>(await db.from("tk_employees").select("id, name, active").eq("id", employeeId).maybeSingle(), "Medewerkergegevens");
  if (!employee) throw new Error("Medewerker niet gevonden");
  const profile = ok<any>(await db.from("tk_employee_profiles").select("weekly_hours, daily_schedule, employment_start_date, overtime_calculation_mode, employment_status, is_contractor").eq("employee_id", employeeId).maybeSingle(), "Dossiergegevens");
  const load = async () => { const stored = await loadClockEntries(db, employeeId, from, to); return adjust ? adjust(stored) : stored; };
  // Onderaannemers houden hun bestaande uittreksel; het rooster toont alleen gewerkte uren, nooit doeluren.
  if (profile?.is_contractor) return { kind: "contractor", report: buildContractorMonth({ now: now.toISOString(), month, employee, entries: await load(), holidayParameters: await loadHolidayParameters(db, employeeId) }) };

  const { buildOvertime } = await import("./hr.functions");
  const records = await loadHourRecords(db, employeeId);
  const [notes, entries, overtime] = await Promise.all([
    db.from("tk_overtime_week_notes").select("week_start").eq("employee_id", employeeId).gte("week_start", gridStart).lte("week_start", gridEnd),
    load(),
    // Het openstaande saldo is dat van het overurenscherm: één berekening op exact dezelfde dossiergegevens.
    buildOvertime(db, employeeId, profile?.weekly_hours == null ? null : Number(profile.weekly_hours), profile?.employment_start_date ?? null, profile?.daily_schedule ?? null, storedMode(profile?.overtime_calculation_mode), true, records, adjust),
  ]);
  if (notes.error && !schemaMissing(notes.error)) throw new Error("Weekverklaringen konden niet worden geladen");
  return {
    kind: "employee",
    report: buildMonthReport({
      now: now.toISOString(), month, employee, profile, entries, ...records,
      explainedWeeks: (notes.data ?? []).map((n: { week_start: string }) => n.week_start),
      // Zonder weekuren is er geen berekend saldo, tenzij er correcties geboekt zijn: die tonen we wel.
      balanceMode: overtime.calculationMode,
      balance: overtime.weeklyHours == null && !overtime.overtimeMinutes && !overtime.recoveredMinutes && !overtime.paidMinutes ? null : {
        balanceMinutes: overtime.balanceMinutes, overtimeMinutes: overtime.overtimeMinutes, recoveredMinutes: overtime.recoveredMinutes, paidMinutes: overtime.paidMinutes,
        suspect: overtime.suspect, windowStart: overtime.windowStart, missingMinutes: overtime.missingMinutes, olderMinutes: overtime.olderMinutes,
      },
    }),
  };
}

/** Fouten in de registraties die de periode raken, per medewerker of onderaannemer. Leest alleen. */
export async function loadClockWarnings(db: any, from: string, to: string, employeeId?: string, nowMs = Date.now()): Promise<ClockWarningRow[]> {
  const load = <T,>(table: string, build: (q: any) => any) => fetchAll<T>((a, b) => build(db.from(table)).range(a, b)).catch(() => { throw new Error("Controle van de registraties kon niet worden geladen"); });
  const only = (q: any, column: string) => (employeeId ? q.eq(column, employeeId) : q);
  const [people, profiles, entries] = await Promise.all([
    load<{ id: string; name: string }>("tk_employees", (t) => only(t.select("id, name"), "id").order("id")),
    load<{ employee_id: string; is_contractor: boolean }>("tk_employee_profiles", (t) => only(t.select("employee_id, is_contractor"), "employee_id").order("employee_id")),
    load<ClockEntry & { employee_id: string }>("tk_time_entries", (t) => only(t.select("id, employee_id, clock_in, clock_out"), "employee_id")
      .lte("clock_in", to).or(`clock_out.is.null,clock_out.gt."${from}",clock_in.gte."${from}"`).order("id")),
  ]);
  return people.flatMap((person) => {
    const mine = entries.filter((e) => e.employee_id === person.id).map(({ id, clock_in, clock_out }) => ({ id, clock_in, clock_out }));
    return checkClock(mine, nowMs).warnings.map((w) => ({
      ...w, employeeId: person.id, employeeName: person.name, isContractor: profiles.some((p) => p.employee_id === person.id && p.is_contractor),
      entries: mine.filter((e) => w.entryIds.includes(e.id)),
    }));
  }).sort((a, b) => (a.days[0] ?? "").localeCompare(b.days[0] ?? "") || a.employeeName.localeCompare(b.employeeName));
}
