/* eslint-disable @typescript-eslint/no-explicit-any */
import { fetchAll } from "@/lib/fetch-all";
import { taskListRows } from "@/lib/task-list";
import { daysBetween } from "./clock-checks";
import { LEAVE_LABEL, leaveError, provisionalReasons } from "./leave";
import { overtimeFor, staffOfSession } from "./leave.server";
import { staffAgenda } from "./notice-rules";
import { calendarHolidays } from "./paid-holidays";
import { loadHolidayParameters } from "./pending-schema.server";
import { loadNoticeInput } from "./notices.server";

type Session = { supabase: unknown; userId: string };

export async function requireStaff(context: Session) {
  const me = await staffOfSession(context);
  if (!me) throw new Error("Geen actieve medewerker gevonden voor deze login");
  if (me.contractor) throw leaveError({ message: "TKL_CONTRACTOR" }, "");
  return me;
}

export type MyRequest = { id: string; type: string; startsOn: string; endsOn: string; hours: number | null; note: string | null; status: string; reply: string | null; createdAt: string; files: number };

const requestsOf = async (db: any, employeeId: string): Promise<MyRequest[]> => {
  const [rows, files] = await Promise.all([
    fetchAll<any>((a, b) => db.from("tk_leave_requests").select("id, request_type, starts_on, ends_on, hours, note, status, review_note, created_at").eq("employee_id", employeeId).order("created_at", { ascending: false }).order("id").range(a, b)),
    fetchAll<{ request_id: string }>((a, b) => db.from("tk_leave_request_documents").select("request_id, document_id").eq("employee_id", employeeId).order("document_id").range(a, b)),
  ]).catch(() => { throw new Error("Je aanvragen konden niet geladen worden"); });
  return rows.map((r): MyRequest => ({
    id: r.id, type: r.request_type, startsOn: r.starts_on, endsOn: r.ends_on, hours: r.hours == null ? null : Number(r.hours), note: r.note, status: r.status, reply: r.review_note, createdAt: r.created_at,
    files: files.filter((f) => f.request_id === r.id).length,
  }));
};

export type MyBalance = {
  balanceMinutes: number; earnedMinutes: number; correctedMinutes: number; recoveredMinutes: number; paidMinutes: number;
  /** Afboekingen zonder terug te vinden opbouw; ze verlagen het saldo niet. */
  unmatchedMinutes: number;
  from: string | null; until: string | null; reasons: { text: string; days: string[] }[];
  weeks: { weekStart: string; worked: number; expected: number; over: number; extra: number; recovered: number; paid: number; current: boolean }[];
} | null;

export async function loadMyBalance(context: Session): Promise<{ kind: "none" } | { kind: "contractor" } | { kind: "employee"; requests: MyRequest[]; balance: MyBalance }> {
  const me = await staffOfSession(context);
  if (!me) return { kind: "none" as const };
  if (me.contractor) return { kind: "contractor" as const };
  const [o, requests] = await Promise.all([overtimeFor(me.db, me.employee.id, me.profile, true), requestsOf(me.db, me.employee.id)]);
  const reasons = provisionalReasons([...o.suspect, ...o.unsettled]);
  return {
    kind: "employee" as const, requests,
    balance: o.weeklyHours == null && !o.overtimeMinutes && !o.recoveredMinutes && !o.paidMinutes ? null : {
      balanceMinutes: o.balanceMinutes, earnedMinutes: o.overtimeMinutes - o.extraMinutes, correctedMinutes: o.extraMinutes, recoveredMinutes: o.recoveredMinutes,
      paidMinutes: o.paidMinutes, unmatchedMinutes: o.missingMinutes, from: o.startDate ?? o.measurementStart, until: o.measurementEnd, reasons,
      weeks: o.weeks.slice(0, 8).map((w) => ({ weekStart: w.weekStart, worked: w.workedMinutes, expected: w.expectedMinutes, over: w.surplusMinutes, extra: w.extraMinutes, recovered: w.recoveredMinutes, paid: w.paidMinutes, current: w.isCurrentWeek })),
    },
  };
}

export async function loadMyContractorMonth(context: Session, month: string) {
  const me = await staffOfSession(context);
  if (!me?.contractor) return null;
  const { loadMonthReport } = await import("./month-report.server");
  const result = await loadMonthReport(me.db, me.employee.id, month);
  return result.kind === "contractor" ? result.report : null;
}

export async function withdrawLeave(db: any, employeeId: string, id: string) {
  // Een ingediend ziektebriefje blijft als bewijs staan; alleen een verlofaanvraag in behandeling kan weg.
  const { data, error } = await db.from("tk_leave_requests").delete().eq("id", id).eq("employee_id", employeeId).eq("status", "pending").neq("request_type", "sick").select("id");
  if (error) throw new Error("Intrekken mislukt");
  if (!data?.length) throw new Error("Deze aanvraag kan niet meer ingetrokken worden");
  return { ok: true as const };
}

export type AgendaItem = { id: string; date: string; kind: "holiday" | "task" | "event" | "birthday" | "absence"; title: string; time: string | null; body: string; status: string | null; taskId: string | null; details: { label: string; value: string }[] };

/** Alleen wat een medewerker op een taak nodig heeft; geen prijzen, telefoon, mail of btw-gegevens. */
const TASK_FIELDS = "id, number, customer_name, description, status, quote_pending, not_needed, scheduled_date, scheduled_from, scheduled_until, use_site_address, street, house_number, postal_code, city, site_street, site_house_number, site_postal_code, site_city, urgent, first_customer";

export async function loadMyAgenda(context: Session, from: string, to: string): Promise<{ kind: "none" } | { kind: "contractor" } | { kind: "employee"; items: AgendaItem[] }> {
  const me = await staffOfSession(context);
  if (!me) return { kind: "none" as const };
  if (me.contractor) return { kind: "contractor" as const };
  const { db, employee } = me;
  const [tasks, input, absences, requests, parameters] = await Promise.all([
    // De taken lopen over de eigen rechten van de aangemelde medewerker: dezelfde lijst als Mijn taken.
    fetchAll<any>((a, b) => (context.supabase as any).rpc("crew_work_orders").select(TASK_FIELDS).gte("scheduled_date", from).lte("scheduled_date", to).order("scheduled_date").order("id").range(a, b)).catch(() => { throw new Error("Je taken konden niet geladen worden"); }),
    loadNoticeInput(db, employee.id),
    db.from("tk_employee_absences").select("id, absence_type, starts_on, ends_on").eq("employee_id", employee.id).eq("status", "approved").lte("starts_on", to).gte("ends_on", from).order("starts_on").order("id"),
    requestsOf(db, employee.id),
    loadHolidayParameters(db, employee.id),
  ]);
  if (absences.error) throw new Error("Je afwezigheden konden niet geladen worden");
  const days = daysBetween(from, to), within = (a: string, b: string) => days.filter((d) => d >= a && d <= b);
  const items: AgendaItem[] = [
    ...calendarHolidays(from, to, parameters).map((h): AgendaItem => ({ id: `holiday:${h.kind}:${h.date}`, date: h.date, kind: "holiday", title: h.kind === "holiday" ? h.name : `Vervangingsdag ${h.name}`, time: null, body: h.text, status: h.kind === "holiday" ? null : "Vervangingsdag", taskId: null, details: [] })),
    ...(absences.data as any[]).flatMap((a) => within(a.starts_on, a.ends_on).map((date): AgendaItem => ({ id: `absence:${a.id}:${date}`, date, kind: "absence", title: LEAVE_LABEL[a.absence_type] ?? "Afwezig", time: null, body: "", status: "Goedgekeurd", taskId: null, details: [] }))),
    ...requests.filter((r) => r.status === "pending").flatMap((r) => within(r.startsOn, r.endsOn).map((date): AgendaItem => ({ id: `request:${r.id}:${date}`, date, kind: "absence", title: r.type === "sick" ? "Ziek gemeld" : `${LEAVE_LABEL[r.type] ?? "Afwezigheid"} aangevraagd`, time: null, body: "", status: "In behandeling", taskId: null, details: [] }))),
    ...taskListRows(tasks).map((t): AgendaItem => {
      const site = t.use_site_address && t.site_street;
      const street = [site ? t.site_street : t.street, site ? t.site_house_number : t.house_number].filter(Boolean).join(" ");
      const place = [site ? t.site_postal_code : t.postal_code, site ? t.site_city : t.city].filter(Boolean).join(" ");
      const hours = [t.scheduled_from, t.scheduled_until].filter(Boolean).map((v: string) => v.slice(0, 5)).join("–");
      return {
        id: `task:${t.id}`, date: t.scheduled_date, kind: "task", title: t.customer_name || "Taak", time: hours || null, body: t.description ?? "", taskId: t.id,
        status: t.status === "afgetekend" ? "Afgewerkt" : t.urgent ? "Dringend" : t.first_customer ? "Eerste klant" : null,
        details: [street, place].some(Boolean) ? [{ label: "Adres", value: [street, place].filter(Boolean).join(", ") }] : [],
      };
    }),
    ...staffAgenda(input, days).map((e): AgendaItem => ({ ...e, status: null, taskId: null, details: [] })),
  ];
  return { kind: "employee" as const, items };
}
