import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "./calendar-rules";
import { acknowledgeable, brusselsInstant, currentNotices, publicKioskNotices, staffNotices, type NoticeRead, type ReminderConfig } from "./notice-rules";

// Verzonnen personen en agenda-items.
const A = "00000000-0000-4000-8000-0000000000e1", B = "00000000-0000-4000-8000-0000000000e2";
const ev = (id: string, patch: Partial<CalendarEvent>): CalendarEvent => ({ id, title: `Item ${id}`, body: `Tekst ${id}`, event_date: "2030-01-10", employee_id: null, notify_all: true, popup_enabled: true, recurrence_unit: "none", recurrence_interval: 1, recurrence_until: null, ...patch });
const rem = (event_id: string, patch: Partial<ReminderConfig>): ReminderConfig => ({ event_id, lead_days: [], event_time: null, lead_minutes: [], skipped_dates: [], cancelled_at: null, ...patch });
const at = (iso: string) => new Date(iso);
const people = [{ id: A, name: "Testpersoon A", birth_date: "1990-01-10" }, { id: B, name: "Testpersoon B", birth_date: "1991-06-01" }];
const run = (employeeId: string, now: string, events: CalendarEvent[], reminders: ReminderConfig[] = [], reads: NoticeRead[] = [], birthdayNotifyAll = false) =>
  staffNotices({ events, reminders, people, employeeId, now: at(now), birthdayNotifyAll, reads });
const keys = (r: { due: { key: string; date: string }[] }) => r.due.map((n) => `${n.key}@${n.date}`);

describe("agendameldingen: bestaand gedrag", () => {
  it("toont op de dag zelf een item voor iedereen en een eigen item, niet dat van een collega", () => {
    const events = [ev("all", {}), ev("mine", { notify_all: false, employee_id: A }), ev("theirs", { notify_all: false, employee_id: B })];
    expect(keys(run(A, "2030-01-10T08:00:00+01:00", events))).toEqual(["event:all@2030-01-10", "event:mine@2030-01-10", `birthday:${A}@2030-01-10`]);
    expect(keys(run(B, "2030-01-10T08:00:00+01:00", events))).toEqual(["event:all@2030-01-10", "event:theirs@2030-01-10"]);
  });
  it("houdt de verjaardagsregel: alleen de jarige, tenzij de beheerder iedereen koos", () => {
    expect(keys(run(B, "2030-01-10T08:00:00+01:00", []))).toEqual([]);
    expect(keys(run(B, "2030-01-10T08:00:00+01:00", [], [], [], true))).toEqual([`birthday:${A}@2030-01-10`]);
  });
  it("toont niets zonder pop-up en niets van een dag die geen herhaaldag is", () => {
    expect(keys(run(B, "2030-01-10T08:00:00+01:00", [ev("off", { popup_enabled: false })]))).toEqual([]);
    expect(keys(run(B, "2030-01-11T08:00:00+01:00", [ev("weekly", { recurrence_unit: "weekly" })]))).toEqual([]);
    expect(keys(run(B, "2030-01-17T08:00:00+01:00", [ev("weekly", { recurrence_unit: "weekly" })]))).toEqual(["event:weekly@2030-01-17"]);
  });
});

describe("herinneringen vooraf", () => {
  const events = [ev("x", {})];
  const reminders = [rem("x", { lead_days: [7, 1] })];
  it("verschijnt vanaf N dagen vooraf, om middernacht Brusselse tijd, en niet vroeger", () => {
    expect(keys(run(B, "2030-01-02T22:59:00Z", events, reminders))).toEqual([]); // 2 jan 23:59 in Brussel
    expect(keys(run(B, "2030-01-02T23:00:00Z", events, reminders))).toEqual(["event:x:d7@2030-01-10"]); // 3 jan 00:00
  });
  it("toont van meerdere herinneringen alleen de dichtstbijzijnde", () => {
    expect(keys(run(B, "2030-01-08T12:00:00+01:00", events, reminders))).toEqual(["event:x:d7@2030-01-10"]);
    expect(keys(run(B, "2030-01-09T12:00:00+01:00", events, reminders))).toEqual(["event:x:d1@2030-01-10"]);
    expect(keys(run(B, "2030-01-10T12:00:00+01:00", events, reminders))).toEqual(["event:x@2030-01-10"]);
    expect(keys(run(B, "2030-01-11T00:00:00+01:00", events, reminders))).toEqual([]);
  });
  it("bevestigen geldt per herinnering en per herhaaldag, niet voor de volgende", () => {
    const weekly = [ev("w", { recurrence_unit: "weekly" })], cfg = [rem("w", { lead_days: [1] })];
    const read = [{ notification_key: "event:w:d1", occurrence_date: "2030-01-10", read_at: "2030-01-09T08:00:00Z" }];
    expect(keys(run(B, "2030-01-09T12:00:00+01:00", weekly, cfg, read))).toEqual([]);
    expect(keys(run(B, "2030-01-10T12:00:00+01:00", weekly, cfg, read))).toEqual(["event:w@2030-01-10"]);
    expect(keys(run(B, "2030-01-16T12:00:00+01:00", weekly, cfg, read))).toEqual(["event:w:d1@2030-01-17"]);
  });
  it("een persoonlijk item blijft privé, ook de herinnering vooraf", () => {
    const personal = [ev("p", { notify_all: false, employee_id: A })], cfg = [rem("p", { lead_days: [2] })];
    expect(keys(run(A, "2030-01-08T12:00:00+01:00", personal, cfg))).toEqual(["event:p:d2@2030-01-10"]);
    expect(keys(run(B, "2030-01-08T12:00:00+01:00", personal, cfg))).toEqual([]);
  });
  it("slaat een geannuleerde herhaaldag over en toont de volgende gewoon", () => {
    const weekly = [ev("w", { recurrence_unit: "weekly" })], cfg = [rem("w", { lead_days: [1], skipped_dates: ["2030-01-17"] })];
    expect(keys(run(B, "2030-01-16T12:00:00+01:00", weekly, cfg))).toEqual([]);
    expect(keys(run(B, "2030-01-17T12:00:00+01:00", weekly, cfg))).toEqual([]);
    expect(keys(run(B, "2030-01-23T12:00:00+01:00", weekly, cfg))).toEqual(["event:w:d1@2030-01-24"]);
  });
  it("een geannuleerd item toont niets meer; wat bevestigd was blijft in de historiek met vermelding", () => {
    const cfg = [rem("x", { lead_days: [1], cancelled_at: "2030-01-09T10:00:00Z" })];
    const read = [{ notification_key: "event:x:d1", occurrence_date: "2030-01-10", read_at: "2030-01-09T08:00:00Z" }];
    const r = run(B, "2030-01-10T12:00:00+01:00", events, cfg, read);
    expect(keys(r)).toEqual([]);
    expect(r.history[0]).toMatchObject({ title: "Item x", label: expect.stringContaining("geannuleerd") });
  });
  it("een verplaatst item meldt zich opnieuw voor de nieuwe dag; de oude bevestiging telt daar niet", () => {
    const read = [{ notification_key: "event:x:d1", occurrence_date: "2030-01-10", read_at: "2030-01-09T08:00:00Z" }];
    const moved = [ev("x", { event_date: "2030-01-15" })];
    expect(keys(run(B, "2030-01-09T12:00:00+01:00", moved, [rem("x", { lead_days: [1] })], read))).toEqual([]);
    expect(keys(run(B, "2030-01-14T12:00:00+01:00", moved, [rem("x", { lead_days: [1] })], read))).toEqual(["event:x:d1@2030-01-15"]);
  });
});

describe("items met een beginuur en zomer-/winteruur", () => {
  it("rekent het beginuur om volgens Brusselse tijd, ook rond de uurwissel", () => {
    expect(new Date(brusselsInstant("2030-01-10", "09:00")).toISOString()).toBe("2030-01-10T08:00:00.000Z");
    expect(new Date(brusselsInstant("2030-07-10", "09:00")).toISOString()).toBe("2030-07-10T07:00:00.000Z");
    expect(new Date(brusselsInstant("2030-03-31", "09:00")).toISOString()).toBe("2030-03-31T07:00:00.000Z"); // dag van 23 uur
    expect(new Date(brusselsInstant("2030-10-27", "09:00")).toISOString()).toBe("2030-10-27T08:00:00.000Z"); // dag van 25 uur
    expect(new Date(brusselsInstant("2030-03-31", "02:30")).toISOString()).toBe("2030-03-31T01:30:00.000Z"); // bestaat niet → 03:30
    expect(new Date(brusselsInstant("2030-10-27", "02:30")).toISOString()).toBe("2030-10-27T01:30:00.000Z"); // tweemaal → de tweede
  });
  it("toont 'N minuten vooraf' van dan tot het begin, de dichtstbijzijnde eerst", () => {
    const events = [ev("t", { event_date: "2030-03-31" })], cfg = [rem("t", { event_time: "09:00", lead_minutes: [60, 15] })];
    expect(keys(run(B, "2030-03-31T05:59:00Z", events, cfg))).toEqual(["event:t@2030-03-31"]);
    expect(keys(run(B, "2030-03-31T06:00:00Z", events, cfg))).toEqual(["event:t:m60@2030-03-31", "event:t@2030-03-31"]);
    expect(keys(run(B, "2030-03-31T06:45:00Z", events, cfg))).toEqual(["event:t:m15@2030-03-31", "event:t@2030-03-31"]);
    expect(keys(run(B, "2030-03-31T07:00:00Z", events, cfg))).toEqual(["event:t@2030-03-31"]);
    expect(run(B, "2030-03-31T06:50:00Z", events, cfg).due[0]?.label).toBe("Begint over 10 minuten · om 09:00");
  });
  it("laat de dag van een dagitem wisselen om middernacht Brusselse tijd, in zomer- en wintertijd", () => {
    const summer = [ev("s", { event_date: "2030-07-10" })];
    expect(keys(run(B, "2030-07-09T21:59:00Z", summer))).toEqual([]);
    expect(keys(run(B, "2030-07-09T22:00:00Z", summer))).toEqual(["event:s@2030-07-10"]);
    expect(keys(run(B, "2030-07-10T21:59:00Z", summer))).toEqual(["event:s@2030-07-10"]);
    expect(keys(run(B, "2030-07-10T22:00:00Z", summer))).toEqual([]);
  });
});

describe("bevestigen, historiek en de gedeelde tikklok", () => {
  it("aanvaardt alleen bevestigingen van meldingen die nu voor deze medewerker gelden", () => {
    const input = { events: [ev("all", {}), ev("theirs", { notify_all: false, employee_id: B })], reminders: [], people, employeeId: A, now: at("2030-01-10T08:00:00+01:00"), birthdayNotifyAll: false };
    const rows = acknowledgeable(currentNotices(input), [{ key: "event:all", date: "2030-01-10" }, { key: "event:theirs", date: "2030-01-10" }, { key: "event:all", date: "2030-01-11" }, { key: "x", date: "y" }]);
    expect(rows).toEqual([{ notification_key: "event:all", occurrence_date: "2030-01-10" }]);
  });
  it("een tweede toestel dat dezelfde melding bevestigt levert dezelfde ene rij op", () => {
    const input = { events: [ev("all", {})], reminders: [], people: [], employeeId: A, now: at("2030-01-10T08:00:00+01:00"), birthdayNotifyAll: false };
    const first = acknowledgeable(currentNotices(input), [{ key: "event:all", date: "2030-01-10" }]);
    const second = acknowledgeable(currentNotices(input), [{ key: "event:all", date: "2030-01-10" }, { key: "event:all", date: "2030-01-10" }]);
    expect(second).toEqual(first);
  });
  it("toont in de historiek geen tekst van een item dat niet meer voor deze persoon is", () => {
    const read = [{ notification_key: "event:p", occurrence_date: "2030-01-10", read_at: "2030-01-10T08:00:00Z" }, { notification_key: "event:weg", occurrence_date: "2030-01-09", read_at: "2030-01-09T08:00:00Z" }];
    const r = run(A, "2030-01-12T08:00:00+01:00", [ev("p", { notify_all: false, employee_id: B, title: "Gesprek met B" })], [], read);
    expect(r.history.map((h) => h.title)).toEqual(["Agenda-item (niet meer beschikbaar)", "Agenda-item (niet meer beschikbaar)"]);
  });
  it("toont op de tikklok zonder PIN alleen items voor iedereen van vandaag, zonder uur of herinnering vooraf", () => {
    const events = [ev("all", {}), ev("mine", { notify_all: false, employee_id: A }), ev("later", { event_date: "2030-01-11" })];
    const reminders = [rem("all", { event_time: "09:00", lead_minutes: [60] }), rem("later", { lead_days: [1] })];
    const base = { events, reminders, people, now: at("2030-01-10T08:30:00+01:00") };
    expect(publicKioskNotices({ ...base, birthdayNotifyAll: false }).map((n) => [n.key, n.time, n.label])).toEqual([["event:all", null, "Vandaag"]]);
    expect(publicKioskNotices({ ...base, birthdayNotifyAll: true }).map((n) => n.key)).toEqual(["event:all", `birthday:${A}`]);
  });
});
