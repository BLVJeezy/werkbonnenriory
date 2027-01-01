import { addDays, format, parseISO } from "date-fns";
import { birthdayOn, brusselsDate, eventOccursOn, type BirthdayPerson, type CalendarEvent } from "./calendar-rules";

/**
 * Reminder rules for the internal staff agenda (in-app only). Everything is decided on the
 * server from the server clock in Europe/Brussels; the browser only displays the result.
 *
 * - An all-day item has no clock time: its notices become visible at 00:00 Brussels of the
 *   reminder day and are shown the first time the app is opened that day.
 * - "N dagen vooraf" stays visible from N days before until the day before the item; of several
 *   advance reminders only the most imminent one is shown, so nobody acknowledges twice in a row.
 * - "N minuten vooraf" needs a start time and is shown from then until the start.
 * - One acknowledgement per employee, per occurrence and per reminder; it holds on every device.
 */
export type ReminderConfig = { event_id: string; lead_days: number[]; event_time: string | null; lead_minutes: number[]; skipped_dates: string[]; cancelled_at: string | null };
export type NoticeKind = "soon" | "day" | "ahead" | "birthday";
export type StaffNotice = { key: string; date: string; title: string; body: string; birthday: boolean; forAll: boolean; kind: NoticeKind; lead: number; time: string | null; label: string };
export type NoticeRead = { notification_key: string; occurrence_date: string; read_at: string };
export type NoticeHistoryItem = { key: string; date: string; title: string; label: string; readAt: string };

export const LEAD_DAY_CHOICES = [1, 2, 7, 14] as const;
export const LEAD_MINUTE_CHOICES = [15, 30, 60, 120] as const;
export const emptyReminder = (eventId: string): ReminderConfig => ({ event_id: eventId, lead_days: [], event_time: null, lead_minutes: [], skipped_dates: [], cancelled_at: null });
export const hasReminderSettings = (r: Omit<ReminderConfig, "event_id">) => r.lead_days.length > 0 || r.event_time !== null || r.lead_minutes.length > 0 || r.skipped_dates.length > 0 || r.cancelled_at !== null;

const plusDays = (day: string, n: number) => format(addDays(parseISO(day), n), "yyyy-MM-dd");
const hhmm = (time: string | null) => (time ? time.slice(0, 5) : null);

function brusselsOffsetMs(at: number) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - Math.floor(at / 1000) * 1000;
}

/**
 * The instant of a Brussels wall-clock time. A time that does not exist on the night summer time
 * starts moves one hour later; a time that occurs twice when winter time starts means the second one.
 */
export function brusselsInstant(day: string, time: string): number {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  const [hh = 0, mm = 0] = time.split(":").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  return wall - brusselsOffsetMs(wall - brusselsOffsetMs(wall));
}

const dayLabel = (day: string) => parseISO(day).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long" });

function aheadLabel(daysLeft: number, occurrence: string, time: string | null) {
  const when = daysLeft === 1 ? "Morgen" : `Over ${daysLeft} dagen`;
  return `${when} · ${dayLabel(occurrence)}${time ? ` om ${time}` : ""}`;
}

/** Events this employee may see: for everyone, or addressed to them. Never someone else's item. */
const targeted = (event: CalendarEvent, employeeId: string) => event.notify_all || (employeeId !== "" && event.employee_id === employeeId);

function eventNotices(event: CalendarEvent, config: ReminderConfig | undefined, employeeId: string, now: Date): StaffNotice[] {
  if (!event.popup_enabled || !targeted(event, employeeId) || config?.cancelled_at) return [];
  const today = brusselsDate(now);
  const skipped = new Set(config?.skipped_dates ?? []);
  const occurs = (day: string) => eventOccursOn(event, day) && !skipped.has(day);
  const time = hhmm(config?.event_time ?? null);
  const base = { title: event.title, body: event.body, birthday: false, forAll: event.notify_all, time };
  const out: StaffNotice[] = [];
  if (occurs(today)) {
    out.push({ ...base, key: `event:${event.id}`, date: today, kind: "day", lead: 0, label: time ? `Vandaag om ${time}` : "Vandaag" });
    if (time) {
      const start = brusselsInstant(today, time);
      const open = (config?.lead_minutes ?? []).filter((n) => now.getTime() >= start - n * 60_000 && now.getTime() < start).sort((a, b) => a - b)[0];
      if (open !== undefined) {
        const left = Math.max(1, Math.ceil((start - now.getTime()) / 60_000));
        out.push({ ...base, key: `event:${event.id}:m${open}`, date: today, kind: "soon", lead: open, label: `Begint over ${left} ${left === 1 ? "minuut" : "minuten"} · om ${time}` });
      }
    }
  }
  const leads = [...new Set(config?.lead_days ?? [])].sort((a, b) => a - b);
  const furthest = leads.at(-1) ?? 0;
  for (let ahead = 1; ahead <= furthest; ahead++) {
    const occurrence = plusDays(today, ahead);
    if (!occurs(occurrence)) continue;
    const lead = leads.find((n) => n >= ahead);
    if (lead === undefined) continue;
    out.push({ ...base, key: `event:${event.id}:d${lead}`, date: occurrence, kind: "ahead", lead, label: aheadLabel(ahead, occurrence, time) });
  }
  return out;
}

function birthdayNotices(people: BirthdayPerson[], employeeId: string, today: string, birthdayNotifyAll: boolean): StaffNotice[] {
  const out: StaffNotice[] = [];
  for (const p of people) {
    if (birthdayOn(p.birth_date, Number(today.slice(0, 4))) !== today || (!birthdayNotifyAll && p.id !== employeeId)) continue;
    const own = p.id === employeeId;
    out.push({ key: `birthday:${p.id}`, date: today, title: own ? `Gelukkige verjaardag, ${p.name}!` : `${p.name} is jarig!`, body: own ? "Het hele Riory-team wenst je een fantastische verjaardag!" : `Een feestelijke dag voor ${p.name}. Gelukkige verjaardag namens het Riory-team!`, birthday: true, forAll: birthdayNotifyAll, kind: "birthday", lead: 0, time: null, label: "Vandaag" });
  }
  return out;
}

const order: Record<NoticeKind, number> = { soon: 0, day: 1, birthday: 2, ahead: 3 };

export type NoticeInput = { events: CalendarEvent[]; reminders: ReminderConfig[]; people: BirthdayPerson[]; employeeId: string; now: Date; birthdayNotifyAll: boolean; reads: NoticeRead[] };

/** Everything this employee could acknowledge right now, read or not. */
export function currentNotices(input: Omit<NoticeInput, "reads">): StaffNotice[] {
  const configs = new Map(input.reminders.map((r) => [r.event_id, r]));
  return [
    ...input.events.flatMap((e) => eventNotices(e, configs.get(e.id), input.employeeId, input.now)),
    ...birthdayNotices(input.people, input.employeeId, brusselsDate(input.now), input.birthdayNotifyAll),
  ].sort((a, b) => order[a.kind] - order[b.kind] || a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

/** Signed-in staff (personal login or PIN): what is due and unread, plus what was already acknowledged. */
export function staffNotices(input: NoticeInput): { due: StaffNotice[]; history: NoticeHistoryItem[] } {
  const read = new Set(input.reads.map((r) => `${r.notification_key}|${r.occurrence_date}`));
  const due = currentNotices(input).filter((n) => !read.has(`${n.key}|${n.date}`));
  const events = new Map(input.events.map((e) => [e.id, e]));
  const configs = new Map(input.reminders.map((r) => [r.event_id, r]));
  const people = new Map(input.people.map((p) => [p.id, p]));
  const history = [...input.reads].sort((a, b) => b.read_at.localeCompare(a.read_at)).slice(0, 100).map((r): NoticeHistoryItem => {
    const [type = "", id = "", lead = ""] = r.notification_key.split(":");
    const base = { key: r.notification_key, date: r.occurrence_date, readAt: r.read_at };
    if (type === "birthday") {
      const person = people.get(id);
      return { ...base, title: person && (input.birthdayNotifyAll || id === input.employeeId) ? `Verjaardag van ${person.name}` : "Verjaardag", label: dayLabel(r.occurrence_date) };
    }
    const event = events.get(id);
    // Text of an item that was removed or is no longer addressed to this person is not shown again.
    if (!event || !targeted(event, input.employeeId)) return { ...base, title: "Agenda-item (niet meer beschikbaar)", label: dayLabel(r.occurrence_date) };
    const what = lead.startsWith("d") ? `herinnering ${lead.slice(1)} ${lead === "d1" ? "dag" : "dagen"} vooraf` : lead.startsWith("m") ? `herinnering ${lead.slice(1)} minuten vooraf` : "op de dag zelf";
    const state = configs.get(id)?.cancelled_at ? " · geannuleerd" : (configs.get(id)?.skipped_dates ?? []).includes(r.occurrence_date) ? " · deze dag geannuleerd" : "";
    return { ...base, title: event.title, label: `${dayLabel(r.occurrence_date)} · ${what}${state}` };
  });
  return { due, history };
}

/**
 * Shared terminal before a PIN is entered: only items for everyone on the day itself, and
 * birthdays only when the owner chose to announce them to everyone. Never a personal item,
 * an advance reminder or a start time.
 */
export function publicKioskNotices(input: Pick<NoticeInput, "events" | "reminders" | "people" | "now" | "birthdayNotifyAll">): StaffNotice[] {
  return currentNotices({ ...input, employeeId: "" }).filter((n) => n.forAll && (n.kind === "day" || n.kind === "birthday")).map((n) => ({ ...n, time: null, label: "Vandaag" }));
}

/** Which of the requested acknowledgements are real, current notices for this employee. */
export function acknowledgeable(current: StaffNotice[], requested: { key: string; date: string }[]) {
  const wanted = new Set(requested.map((r) => `${r.key}|${r.date}`));
  return current.filter((n) => wanted.has(`${n.key}|${n.date}`)).map((n) => ({ notification_key: n.key, occurrence_date: n.date }));
}

/**
 * Agenda of the signed-in employee: what the notices would show on those days. Only items for
 * everyone or addressed to this person, and birthdays only when the owner announces them to
 * everyone (or their own). Never a birth year.
 */
export function staffAgenda(input: Omit<NoticeInput, "reads" | "now">, days: string[]): { id: string; date: string; kind: "event" | "birthday"; title: string; time: string | null; body: string }[] {
  const configs = new Map(input.reminders.map((r) => [r.event_id, r]));
  const events = input.events.filter((e) => e.popup_enabled && targeted(e, input.employeeId) && !configs.get(e.id)?.cancelled_at);
  const people = input.people.filter((p) => input.birthdayNotifyAll || p.id === input.employeeId);
  return days.flatMap((day) => [
    ...events.filter((e) => eventOccursOn(e, day) && !configs.get(e.id)?.skipped_dates.includes(day))
      .map((e) => ({ id: `event:${e.id}:${day}`, date: day, kind: "event" as const, title: e.title, time: hhmm(configs.get(e.id)?.event_time ?? null), body: e.body })),
    ...people.filter((p) => birthdayOn(p.birth_date, Number(day.slice(0, 4))) === day)
      .map((p) => ({ id: `birthday:${p.id}:${day}`, date: day, kind: "birthday" as const, title: p.id === input.employeeId ? "Jouw verjaardag" : `Verjaardag van ${p.name}`, time: null, body: "" })),
  ]);
}
