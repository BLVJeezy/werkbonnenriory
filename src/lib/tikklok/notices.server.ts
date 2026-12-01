/* eslint-disable @typescript-eslint/no-explicit-any */
import type { CalendarEvent } from "./calendar-rules";
import { acknowledgeable, currentNotices, emptyReminder, publicKioskNotices, staffNotices, type NoticeInput, type NoticeRead, type ReminderConfig } from "./notice-rules";
import { loose, schemaMissing } from "./pending-schema.server";

export const REMINDERS_NOT_READY = "Herinneringen zijn nog niet geactiveerd in de database. Het agenda-item zelf is wel bewaard.";

const HISTORY_DAYS = 120;

/** Reminder settings per event; an empty list while the pending table is not installed. */
export async function loadReminders(service: unknown): Promise<{ ready: boolean; rows: ReminderConfig[] }> {
  const { data, error } = await loose(service).from("tk_calendar_event_reminders").select("event_id, lead_days, event_time, lead_minutes, skipped_dates, cancelled_at");
  if (error) {
    if (schemaMissing(error)) return { ready: false, rows: [] };
    throw new Error("Herinneringen ophalen mislukt");
  }
  return { ready: true, rows: ((data ?? []) as ReminderConfig[]).map((r) => ({ ...emptyReminder(r.event_id), ...r, lead_days: r.lead_days ?? [], lead_minutes: r.lead_minutes ?? [], skipped_dates: r.skipped_dates ?? [] })) };
}

/** Everything the notice rules need for one employee ('' = nobody, the shared terminal). */
export async function loadNoticeInput(service: unknown, employeeId: string, now = new Date()): Promise<NoticeInput> {
  const client = loose(service);
  const since = new Date(now.getTime() - HISTORY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const eventQuery = client.from("tk_calendar_events").select("*").eq("popup_enabled", true);
  const [events, profiles, employees, settings, reads, reminders] = await Promise.all([
    employeeId ? eventQuery.or(`notify_all.eq.true,employee_id.eq.${employeeId}`) : eventQuery.eq("notify_all", true),
    client.from("tk_employee_profiles").select("employee_id, birth_date").not("birth_date", "is", null),
    client.from("tk_employees").select("id, name").eq("active", true),
    client.from("tk_calendar_settings").select("birthday_notify_all").maybeSingle(),
    employeeId
      ? client.from("tk_calendar_notification_reads").select("notification_key, occurrence_date, read_at").eq("employee_id", employeeId).gte("occurrence_date", since)
      : Promise.resolve({ data: [], error: null }),
    loadReminders(service),
  ]);
  if (events.error || profiles.error || employees.error || settings.error || reads.error) throw new Error("Meldingen ophalen mislukt");
  const births = new Map(((profiles.data ?? []) as { employee_id: string; birth_date: string | null }[]).map((p) => [p.employee_id, p.birth_date]));
  return {
    events: (events.data ?? []) as CalendarEvent[],
    reminders: reminders.rows,
    people: ((employees.data ?? []) as { id: string; name: string }[]).filter((e) => births.has(e.id)).map((e) => ({ ...e, birth_date: births.get(e.id) ?? null })),
    employeeId,
    now,
    birthdayNotifyAll: Boolean((settings.data as { birthday_notify_all?: boolean } | null)?.birthday_notify_all),
    reads: (reads.data ?? []) as NoticeRead[],
  };
}

export async function noticesForEmployee(service: unknown, employeeId: string) {
  return staffNotices(await loadNoticeInput(service, employeeId));
}

export async function noticesForTerminal(service: unknown) {
  return publicKioskNotices(await loadNoticeInput(service, ""));
}

/**
 * Stores acknowledgements. Only notices that are current for this employee are accepted, and a
 * notice that another device already acknowledged is left as it is (one row, first time wins).
 */
export async function acknowledgeNotices(service: unknown, employeeId: string, requested: { key: string; date: string }[]) {
  const rows = acknowledgeable(currentNotices(await loadNoticeInput(service, employeeId)), requested);
  if (rows.length) {
    const { error } = await loose(service).from("tk_calendar_notification_reads")
      .upsert(rows.map((r) => ({ employee_id: employeeId, ...r })), { onConflict: "employee_id,notification_key,occurrence_date", ignoreDuplicates: true });
    if (error) throw new Error("Bevestigen mislukt");
  }
  return { acknowledged: rows.length };
}

/**
 * The active employee behind a verified session, read with the caller's own client: the
 * existing row-level rule only returns the caller's own record. Never an ID from the request.
 */
export async function employeeOfSession(client: unknown, userId: string): Promise<{ id: string; name: string } | null> {
  const { data, error } = await (client as any).from("tk_employees").select("id, name, active").eq("user_id", userId).eq("active", true).maybeSingle();
  if (error) throw new Error("Je gegevens konden niet geladen worden");
  return data ? { id: data.id, name: data.name } : null;
}

export type ReminderInput = Omit<ReminderConfig, "event_id" | "cancelled_at"> & { cancelled: boolean };

/** Saves the reminder settings of one event. Refuses instead of silently dropping them. */
export async function saveReminder(service: unknown, eventId: string, input: ReminderInput, userId: string) {
  const client = loose(service);
  const { data: existing, error: readError } = await client.from("tk_calendar_event_reminders").select("cancelled_at").eq("event_id", eventId).maybeSingle();
  if (readError) {
    const wanted = input.lead_days.length || input.event_time || input.lead_minutes.length || input.skipped_dates.length || input.cancelled;
    if (schemaMissing(readError) && !wanted) return;
    throw new Error(schemaMissing(readError) ? REMINDERS_NOT_READY : "Herinneringen opslaan mislukt");
  }
  const { error } = await client.from("tk_calendar_event_reminders").upsert({
    event_id: eventId, lead_days: input.lead_days, event_time: input.event_time, lead_minutes: input.event_time ? input.lead_minutes : [],
    skipped_dates: input.skipped_dates,
    // The first moment of cancelling is kept; un-cancelling clears it.
    cancelled_at: input.cancelled ? (existing?.cancelled_at ?? new Date().toISOString()) : null,
    updated_by: userId, updated_at: new Date().toISOString(),
  }, { onConflict: "event_id" });
  if (error) throw new Error("Herinneringen opslaan mislukt");
}
