/** Test-only adapters for clock access and staff notices. Imported ONLY by the standalone fixture Vite server. */
import { asLooseClient, assertPortalAdmin } from "../lib/employee-portal.server";
import { listClockAccess, listClockAccessEvents, setClockAccess, setClockWriter, setKioskEnforcement, type ClockAccessClient } from "../lib/clock-access.server";
import type { ClockAccessInput } from "../lib/clock-access";
import type { CalendarEvent } from "../lib/tikklok/calendar-rules";
import { acknowledgeable, currentNotices, staffNotices, type NoticeInput, type NoticeRead, type ReminderConfig } from "../lib/tikklok/notice-rules";
import { fixtureDb, fixtureUser } from "./employee-portal-browser.fixture";

const ALLOWED = ["has_role", "tk_list_clock_access", "tk_clock_settings_state", "tk_list_clock_access_events", "tk_set_clock_access", "tk_set_kiosk_clock_enforcement", "tk_set_clock_writer"];
const SCALAR = ["has_role", "tk_clock_settings_state", "tk_set_clock_access", "tk_set_kiosk_clock_enforcement", "tk_set_clock_writer"];
const literal = (value: unknown) => (value === null || value === undefined ? "NULL" : `'${String(value).replaceAll("'", "''")}'`);
// The in-memory database returns Date objects; the real API returns text (a day as YYYY-MM-DD).
const asText = (value: unknown): unknown =>
  value instanceof Date ? (value.toISOString().endsWith("T00:00:00.000Z") ? value.toISOString().slice(0, 10) : value.toISOString())
  : Array.isArray(value) ? value.map(asText) : value;
const plain = <T,>(rows: Record<string, unknown>[]) => JSON.parse(JSON.stringify(rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, asText(v)]))))) as T[];

// Each call runs as the fictional signed-in user (role authenticated, RLS on) against the in-memory database.
const client: ClockAccessClient = {
  async rpc(name, args = {}) {
    if (!ALLOWED.includes(name)) return { data: null, error: { message: "Fixture RPC denied" } };
    try {
      const rows = plain<Record<string, unknown>>(await (await fixtureDb).as(fixtureUser(), `SELECT * FROM public.${name}(${Object.values(args).map(literal).join(",")})`));
      return { data: SCALAR.includes(name) ? rows[0]?.[name] ?? null : rows, error: null };
    } catch (e) { return { data: null, error: { message: String(e) } }; }
  },
};
const admin = () => assertPortalAdmin(asLooseClient(client), fixtureUser());

export const getClockAccess = async () => { await admin(); return listClockAccess(client); };
export const getClockAccessHistory = async ({ data }: { data: { employeeId: string | null } }) => { await admin(); return listClockAccessEvents(client, data.employeeId); };
export const saveClockAccess = async ({ data }: { data: ClockAccessInput }) => { await admin(); return { ok: true as const, ...(await setClockAccess(client, data)) }; };
export const saveKioskEnforcement = async ({ data }: { data: { enabled: boolean; undecided: number } }) => { await admin(); return setKioskEnforcement(client, data); };
export const saveClockWriter = async ({ data }: { data: { writer: "standalone" | "integrated"; confirmation: string } }) => { await admin(); return setClockWriter(client, data); };

// Notices: the real rules and the real acknowledgement table; only the row loading is done with
// plain SQL here instead of the production query builder. The employee comes from the fixture identity.
async function noticeInput(): Promise<NoticeInput | null> {
  const p = await fixtureDb;
  const me = await p.as<{ id: string }>(fixtureUser(), "SELECT id FROM public.tk_employees WHERE user_id = auth.uid() AND active");
  const employeeId = me[0]?.id;
  if (!employeeId) return null;
  const events = plain<CalendarEvent>(await p.server(`SELECT * FROM public.tk_calendar_events WHERE popup_enabled AND (notify_all OR employee_id = '${employeeId}')`));
  const reminders = plain<ReminderConfig>(await p.server("SELECT event_id, lead_days, to_char(event_time, 'HH24:MI') AS event_time, lead_minutes, skipped_dates, cancelled_at FROM public.tk_calendar_event_reminders"));
  const reads = plain<NoticeRead>(await p.server(`SELECT notification_key, occurrence_date, read_at FROM public.tk_calendar_notification_reads WHERE employee_id = '${employeeId}'`));
  return { events, reminders, people: [], employeeId, now: new Date(), birthdayNotifyAll: false, reads };
}
export const getMyNotices = async () => {
  const input = await noticeInput();
  return input ? { employee: true as const, ...staffNotices(input) } : { employee: false as const, due: [], history: [] };
};
export const acknowledgeMyNotices = async ({ data }: { data: { items: { key: string; date: string }[] } }) => {
  const input = await noticeInput();
  if (!input) throw new Error("Geen actieve medewerker");
  const rows = acknowledgeable(currentNotices(input), data.items);
  for (const r of rows) await (await fixtureDb).server(`INSERT INTO public.tk_calendar_notification_reads (employee_id, notification_key, occurrence_date) VALUES ('${input.employeeId}', ${literal(r.notification_key)}, ${literal(r.occurrence_date)}) ON CONFLICT DO NOTHING`);
  return { acknowledged: rows.length };
};
/** Fixture-only: what the reads table holds, to prove one row per person and notice. */
export const fixtureReadCount = async () => Number((await (await fixtureDb).server<{ n: number }>("SELECT count(*)::int AS n FROM public.tk_calendar_notification_reads"))[0]?.n ?? 0);
