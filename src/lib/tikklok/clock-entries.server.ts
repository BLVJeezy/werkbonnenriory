/* eslint-disable @typescript-eslint/no-explicit-any */
import { fetchAll } from "@/lib/fetch-all";
import type { ClockEntry } from "./clock-checks";
import { toContractTerm } from "./employment-periods";
import type { HourRecords } from "./hour-facts";
import { loadHolidayParameters } from "./pending-schema.server";

/** Alle registraties van één medewerker die de periode raken, ook wat ervoor begon en erin doorloopt. */
export function loadClockEntries(db: any, employeeId: string, from: string, before?: string): Promise<ClockEntry[]> {
  return fetchAll<ClockEntry>((a, b) => {
    const query = db.from("tk_time_entries").select("id, clock_in, clock_out").eq("employee_id", employeeId)
      .or(`clock_out.is.null,clock_out.gt."${from}",clock_in.gte."${from}"`);
    return (before ? query.lt("clock_in", before) : query).order("id").range(a, b);
  }).catch(() => { throw new Error("Registraties konden niet worden geladen"); });
}

/** Rooster, afwezigheden, aanvragen en correcties van één medewerker, volledig: een lange historiek wordt nooit afgekapt. */
export async function loadHourRecords(db: any, employeeId: string): Promise<HourRecords> {
  const rows = (table: string, columns: string) => fetchAll<any>((a, b) => db.from(table).select(columns).eq("employee_id", employeeId).order("id").range(a, b))
    .catch(() => { throw new Error("Uren- en afwezigheidsgegevens konden niet worden geladen"); });
  const [history, absences, leaveRequests, timeRequests, incidents, adjustments, contracts, holidayParameters, paid] = await Promise.all([
    rows("tk_employee_hours_history", "weekly_hours, daily_schedule, effective_from, created_at"),
    rows("tk_employee_absences", "id, absence_type, starts_on, ends_on, status"),
    rows("tk_leave_requests", "id, request_type, starts_on, ends_on, hours, status, absence_id"),
    rows("tk_time_entry_requests", "id, clock_in, clock_out, status, approved_entry_id"),
    rows("tk_employee_incidents", "id, incident_type, occurred_on, ends_on"),
    rows("tk_overtime_adjustments", "source_week, adjustment_type, minutes, leave_request_id"),
    rows("tk_employment_contracts", "id, status, starts_on, ends_on, weekly_hours, schedule, body, employer_signed_at, employee_signed_at"),
    loadHolidayParameters(db, employeeId),
    rows("tk_payroll_runs", "period_month, paid_at"),
  ]);
  return { history, absences, leaveRequests, timeRequests, incidents, adjustments, contracts: contracts.filter((c) => c.status === "signed"), terms: contracts.map(({ id, status, starts_on, ends_on, weekly_hours, schedule, body, employer_signed_at, employee_signed_at }) => toContractTerm({ id, status, starts_on, ends_on, weekly_hours, schedule, body, employer_signed_at, employee_signed_at })), holidayParameters,
    paidMonths: paid.filter((r) => r.paid_at != null).map((r) => String(r.period_month)) };
}
