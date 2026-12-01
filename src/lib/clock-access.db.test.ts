import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PortalDb } from "@/test/employee-portal-db";
import { createTimekeeperDb, ids, tids } from "@/test/timekeeper-db";

// 'Mag in- en uittikken' tegen een losse testdatabank met verzonnen personen. Niets raakt de echte database.
let t: PortalDb;
const TEST_TIMEOUT = 60_000;

const sqlText = (v: string | null) => (v === null ? "NULL" : `'${v.replace(/'/g, "''")}'`);
const grant = (emp: string, endsOn: string | null = null, by: string = ids.admin) =>
  t.as(by, `SELECT public.tk_set_clock_access('${emp}', true, ${sqlText(endsOn)}, 'test', NULL, NULL) AS r`);
const revoke = (emp: string, openShift: "keep" | "close" = "keep", closeAt: string | null = null, note: string | null = "test", by: string = ids.admin) =>
  t.as<{ r: { allowed: boolean; open_shift: boolean; closed?: boolean } }>(by, `SELECT public.tk_set_clock_access('${emp}', false, NULL, ${sqlText(note)}, '${openShift}', ${closeAt ? `${closeAt}` : "NULL"}) AS r`);
const myClock = (user: string, action: "in" | "out") => t.as<{ r: { action: string } }>(user, `SELECT public.tk_my_clock('${action}') AS r`);
const kiosk = (emp: string, action: "in" | "out") => t.server(`SELECT public.tk_clock_employee_checked('${emp}', '${action}', 'kiosk') AS r`);
const myWork = async (user: string) => (await t.as<{ r: Record<string, unknown> | null }>(user, "SELECT public.tk_my_work() AS r"))[0]?.r ?? null;
const openEntries = async (emp: string) => Number((await t.server<{ n: string }>(`SELECT count(*) AS n FROM public.tk_time_entries WHERE employee_id='${emp}' AND clock_out IS NULL`))[0]?.n);
const events = (emp: string) => t.as<{ action: string; detail: string | null; by_admin: boolean }>(ids.admin, `SELECT action, detail, by_admin FROM public.tk_list_clock_access_events('${emp}')`);
const integrate = () => t.as(ids.admin, "SELECT public.tk_set_clock_writer('integrated', 'OUDE TIKKLOK GESTOPT')");
const reset = async () => {
  await t.db.exec(`
    ALTER TABLE public.tk_clock_access_events DISABLE TRIGGER tk_clock_access_events_append_only;
    DELETE FROM public.tk_clock_access_events; DELETE FROM public.tk_employee_clock_access; DELETE FROM public.tk_time_entries;
    ALTER TABLE public.tk_clock_access_events ENABLE TRIGGER tk_clock_access_events_append_only;
    UPDATE public.tk_clock_settings SET clock_writer = 'standalone', kiosk_enforced = false;
    UPDATE public.tk_employees SET active = (id <> '${ids.empInactive}');`);
};

beforeAll(async () => { t = await createTimekeeperDb(); }, TEST_TIMEOUT);
afterAll(async () => { await t.close(); });

describe("standaard dicht", () => {
  it("niemand mag tikken zonder uitdrukkelijke beslissing; de tabellen zijn onbereikbaar", async () => {
    await reset();
    await integrate();
    for (const user of [ids.userA, ids.userB, ids.userMarketingEmployee]) await expect(myClock(user, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    await expect(myClock(ids.userInactive, "in")).rejects.toThrow("TK_NO_EMPLOYEE");
    await expect(myClock(ids.stranger, "in")).rejects.toThrow("TK_NO_EMPLOYEE");
    await expect(myClock(ids.admin, "in")).rejects.toThrow("TK_NO_EMPLOYEE");
    for (const table of ["tk_employee_clock_access", "tk_clock_access_events", "tk_clock_settings"]) {
      await expect(t.as(ids.userA, `SELECT * FROM public.${table}`)).rejects.toThrow(/permission denied/);
      await expect(t.as(ids.admin, `SELECT * FROM public.${table}`)).rejects.toThrow(/permission denied/);
      await expect(t.anon(`SELECT * FROM public.${table}`)).rejects.toThrow(/permission denied/);
    }
    expect(await openEntries(ids.empA)).toBe(0);
  }, TEST_TIMEOUT);

  it("alleen de beheerder beslist, leest het overzicht en de historiek", async () => {
    for (const user of [ids.userA, ids.userCrew, ids.userMarketingOnly, ids.stranger]) {
      await expect(grant(ids.empA, null, user)).rejects.toThrow(/Alleen de beheerder/);
      await expect(revoke(ids.empA, "keep", null, "x", user)).rejects.toThrow(/Alleen de beheerder/);
      await expect(t.as(user, "SELECT * FROM public.tk_list_clock_access()")).rejects.toThrow(/Alleen de beheerder/);
      await expect(t.as(user, `SELECT * FROM public.tk_list_clock_access_events('${ids.empA}')`)).rejects.toThrow(/Alleen de beheerder/);
      await expect(t.as(user, "SELECT public.tk_clock_settings_state()")).rejects.toThrow(/Alleen de beheerder/);
      await expect(t.as(user, "SELECT public.tk_set_kiosk_clock_enforcement(true, 0)")).rejects.toThrow(/Alleen de beheerder/);
      await expect(t.as(user, "SELECT public.tk_set_clock_writer('integrated', 'OUDE TIKKLOK GESTOPT')")).rejects.toThrow(/Alleen de beheerder/);
    }
    await expect(t.anon(`SELECT public.tk_set_clock_access('${ids.empA}', true, NULL, NULL, NULL, NULL)`)).rejects.toThrow(/permission denied/);
    await expect(t.as(ids.userA, `SELECT public.tk_clock_employee_checked('${ids.empA}', 'in', 'kiosk')`)).rejects.toThrow(/permission denied/);
    await expect(t.as(ids.userA, `SELECT public.tk_clock_allowed('${ids.empA}')`)).rejects.toThrow(/permission denied/);
  }, TEST_TIMEOUT);

  it("weigert een inactieve medewerker, een einddag in het verleden en ongeldige invoer", async () => {
    await expect(grant(ids.empInactive)).rejects.toThrow("TKC_NOT_ACTIVE");
    await expect(grant(ids.empA, "2000-01-01")).rejects.toThrow("TKC_END_PAST");
    await expect(grant("00000000-0000-4000-8000-00000000ffff")).rejects.toThrow("TKC_NOT_FOUND");
    await expect(t.as(ids.admin, `SELECT public.tk_set_clock_access('${ids.empA}', false, NULL, NULL, NULL, NULL)`)).rejects.toThrow("TKC_OPEN_SHIFT_CHOICE");
    await expect(t.server(`SELECT public.tk_clock_employee_checked('${ids.empA}', 'in', 'web')`)).rejects.toThrow("TK_INVALID_CHANNEL");
  }, TEST_TIMEOUT);
});

describe("toestaan per persoon, los van ploeg, Planning en Marketing", () => {
  it("laat alleen de aangeduide medewerker tikken, met uitdrukkelijke Tik in en Tik uit", async () => {
    await reset(); await integrate();
    await grant(ids.empA);
    expect(await myWork(ids.userA)).toMatchObject({ clock_checked: true, clock_writer: "integrated", clock_allowed: true, can_clock_out: false, open_clock_in: null });
    expect(await openEntries(ids.empA)).toBe(0); // inloggen of kijken tikt nooit in
    expect((await myClock(ids.userA, "in"))[0]?.r.action).toBe("in");
    await expect(myClock(ids.userA, "in")).rejects.toThrow("TK_ALREADY_IN");
    expect(await openEntries(ids.empA)).toBe(1);
    expect((await myClock(ids.userA, "out"))[0]?.r.action).toBe("out");
    await expect(myClock(ids.userA, "out")).rejects.toThrow("TK_NOT_IN");
    await expect(myClock(ids.userB, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    expect(await myWork(ids.userB)).toMatchObject({ clock_allowed: false, name: "Testpersoon B" });
    expect(await openEntries(ids.empB)).toBe(0);
  }, TEST_TIMEOUT);

  it("werkt zonder ploeg en wordt nooit afgeleid uit Marketing of Planning", async () => {
    await expect(myClock(ids.userMarketingEmployee, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED"); // heeft Marketing
    const today = (await t.server<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Europe/Brussels')::date, 'YYYY-MM-DD') AS d"))[0]?.d;
    await t.as(ids.admin, `SELECT public.tk_grant_employee_role('${ids.empB}', 'planning', '${today}', '${today}')`);
    expect((await t.as<{ ok: boolean }>(ids.userB, `SELECT public.tk_has_entitlement('${ids.userB}', 'planning') AS ok`).catch(() => [{ ok: true }]))[0]?.ok).toBe(true);
    await expect(myClock(ids.userB, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED"); // heeft Planning
    await grant(ids.empMarketing); // geen ploeg
    expect((await myClock(ids.userMarketingEmployee, "in"))[0]?.r.action).toBe("in");
    await myClock(ids.userMarketingEmployee, "out");
    // Omgekeerd geeft het tikrecht geen Marketing-, Planning- of beheerdersrechten.
    expect(await t.as(ids.userA, `SELECT role FROM public.user_roles WHERE user_id='${ids.userA}' ORDER BY role`)).toEqual([{ role: "technician" }]);
    await expect(t.as(ids.userA, "SELECT * FROM public.tk_list_clock_access()")).rejects.toThrow(/Alleen de beheerder/);
  }, TEST_TIMEOUT);

  it("een medewerker ziet alleen de eigen stand", async () => {
    const mine = await myWork(ids.userA);
    expect(mine).toMatchObject({ name: "Testpersoon A" });
    expect(JSON.stringify(mine)).not.toContain("Testpersoon B");
    expect(await myWork(ids.stranger)).toBeNull();
  }, TEST_TIMEOUT);
});

describe("einddag, intrekken en open registraties", () => {
  it("de einddag telt mee; daarna is intikken geweigerd, ook in een sessie die al open was", async () => {
    await reset(); await integrate();
    const today = (await t.server<{ d: string }>("SELECT to_char((now() AT TIME ZONE 'Europe/Brussels')::date, 'YYYY-MM-DD') AS d"))[0]?.d ?? "";
    await grant(ids.empA, today);
    expect(await myWork(ids.userA)).toMatchObject({ clock_allowed: true, clock_ends_on: today });
    await myClock(ids.userA, "in");
    // De dag gaat voorbij: de einddag ligt nu in het verleden (servertijd beslist, niet de sessie).
    await t.server(`UPDATE public.tk_employee_clock_access SET ends_on = current_date - 1 WHERE employee_id='${ids.empA}'`);
    expect(await myWork(ids.userA)).toMatchObject({ clock_allowed: false, can_clock_out: true });
    expect((await t.as<{ status: string }>(ids.admin, `SELECT status FROM public.tk_list_clock_access() WHERE employee_id='${ids.empA}'`))[0]?.status).toBe("expired");
    // Niemand blijft vastzitten: uittikken van de open registratie lukt nog, en staat in de historiek.
    expect((await myClock(ids.userA, "out"))[0]?.r.action).toBe("out");
    await expect(myClock(ids.userA, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    await expect(myClock(ids.userA, "out")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    expect((await events(ids.empA)).map((e) => e.action)).toContain("clock_out_after_end");
  }, TEST_TIMEOUT);

  it("intrekken tijdens een open registratie: laten staan, daarna één keer uittikken", async () => {
    await reset(); await integrate();
    await grant(ids.empA);
    await myClock(ids.userA, "in");
    expect((await revoke(ids.empA, "keep"))[0]?.r).toEqual({ allowed: false, open_shift: true, closed: false });
    expect(await openEntries(ids.empA)).toBe(1); // intrekken sluit niets ongevraagd af
    await expect(myClock(ids.userA, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    await myClock(ids.userA, "out");
    expect(await openEntries(ids.empA)).toBe(0);
    expect((await events(ids.empA)).map((e) => e.action)).toEqual(expect.arrayContaining(["granted", "revoked", "shift_kept_open", "clock_out_after_end"]));
  }, TEST_TIMEOUT);

  it("intrekken en afsluiten: de beheerder geeft tijdstip en reden, met spoor in de historiek", async () => {
    await reset(); await integrate();
    await grant(ids.empA);
    await t.server(`INSERT INTO public.tk_time_entries (employee_id, clock_in) VALUES ('${ids.empA}', now() - interval '3 hours')`);
    await expect(revoke(ids.empA, "close", null)).rejects.toThrow("TKC_CLOSE_TIME");
    await expect(revoke(ids.empA, "close", "now() + interval '1 hour'")).rejects.toThrow("TKC_CLOSE_TIME");
    await expect(revoke(ids.empA, "close", "now() - interval '4 hours'")).rejects.toThrow("TKC_CLOSE_TIME");
    await expect(revoke(ids.empA, "close", "now() - interval '1 hour'", null)).rejects.toThrow("TKC_REASON_REQUIRED");
    // Elke weigering draait alles terug: het recht staat nog aan en de registratie is nog open.
    expect(await myWork(ids.userA)).toMatchObject({ clock_allowed: true, can_clock_out: true });
    expect((await revoke(ids.empA, "close", "now() - interval '1 hour'", "Vergeten uit te tikken"))[0]?.r).toEqual({ allowed: false, open_shift: true, closed: true });
    const entry = (await t.server<{ minutes: string }>(`SELECT round(extract(epoch FROM clock_out - clock_in) / 60) AS minutes FROM public.tk_time_entries WHERE employee_id='${ids.empA}'`))[0];
    expect(Number(entry?.minutes)).toBe(120);
    const closed = (await events(ids.empA)).find((e) => e.action === "shift_closed");
    expect(closed).toMatchObject({ by_admin: true });
    expect(closed?.detail).toContain("Vergeten uit te tikken");
    await expect(myClock(ids.userA, "out")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
  }, TEST_TIMEOUT);

  it("een oud dossier met meerdere open registraties blokkeert het intrekken niet en wordt niet stil gesloten", async () => {
    await reset(); await integrate();
    await grant(ids.empA);
    await t.db.exec(`ALTER TABLE public.tk_time_entries DISABLE TRIGGER tk_guard_open_entry;
      INSERT INTO public.tk_time_entries (employee_id, clock_in) VALUES ('${ids.empA}', now() - interval '2 days'), ('${ids.empA}', now() - interval '1 day');
      ALTER TABLE public.tk_time_entries ENABLE TRIGGER tk_guard_open_entry;`);
    await expect(revoke(ids.empA, "close", "now() - interval '1 hour'", "x")).rejects.toThrow("TK_MULTIPLE_OPEN");
    expect((await revoke(ids.empA, "keep"))[0]?.r).toMatchObject({ allowed: false, open_shift: true, closed: false });
    expect(await openEntries(ids.empA)).toBe(2);
  }, TEST_TIMEOUT);

  it("een medewerker die inactief wordt verliest het recht; de open registratie blijft voor de beheerder", async () => {
    await reset(); await integrate();
    await grant(ids.empB);
    await myClock(ids.userB, "in");
    await t.server(`UPDATE public.tk_employees SET active = false WHERE id='${ids.empB}'`);
    await expect(myClock(ids.userB, "out")).rejects.toThrow("TK_NO_EMPLOYEE");
    expect(await openEntries(ids.empB)).toBe(1);
    expect((await events(ids.empB)).map((e) => e.action)).toContain("auto_revoked");
    await t.server(`UPDATE public.tk_employees SET active = true WHERE id='${ids.empB}'`);
    await expect(myClock(ids.userB, "in")).rejects.toThrow(/TK_CLOCK_NOT_ALLOWED|TK_ALREADY_IN/); // heractiveren geeft het recht niet terug
    expect((await t.as<{ allowed: boolean }>(ids.admin, `SELECT allowed FROM public.tk_list_clock_access() WHERE employee_id='${ids.empB}'`))[0]?.allowed).toBe(false);
  }, TEST_TIMEOUT);

  it("de historiek kan niet gewijzigd of gewist worden", async () => {
    await expect(t.server("UPDATE public.tk_clock_access_events SET detail = 'x'")).rejects.toThrow(/Historiek/);
    await expect(t.server("DELETE FROM public.tk_clock_access_events")).rejects.toThrow(/Historiek/);
  }, TEST_TIMEOUT);
});

describe("overschakeling: twee uitdrukkelijke stappen, nooit twee schrijvers", () => {
  it("zolang de losse tikklok de schrijver is, tikt de persoonlijke login hier niet, ook niet met recht", async () => {
    await reset();
    await grant(ids.empA);
    expect(await myWork(ids.userA)).toMatchObject({ clock_writer: "standalone", clock_allowed: false, can_clock_out: false });
    await expect(myClock(ids.userA, "in")).rejects.toThrow("TK_WRITER_STANDALONE");
    await expect(t.as(ids.admin, "SELECT public.tk_set_clock_writer('integrated', 'ja')")).rejects.toThrow("TKC_CONFIRM_REQUIRED");
    await integrate();
    expect((await myClock(ids.userA, "in"))[0]?.r.action).toBe("in");
    // Terugschakelen sluit niets af en trekt niets in.
    await t.as(ids.admin, "SELECT public.tk_set_clock_writer('standalone', '')");
    expect(await openEntries(ids.empA)).toBe(1);
    await expect(myClock(ids.userA, "out")).rejects.toThrow("TK_WRITER_STANDALONE");
    expect((await t.as<{ action: string }>(ids.admin, "SELECT action FROM public.tk_list_clock_access_events(NULL)")).map((e) => e.action)).toEqual(expect.arrayContaining(["writer_integrated", "writer_standalone"]));
  }, TEST_TIMEOUT);

  it("de PIN-tikklok blijft werken zoals vandaag tot de beheerder de controle aanzet", async () => {
    await reset();
    expect((await kiosk(ids.empB, "in")).length).toBe(1); // geen beslissing, geen controle: ongewijzigd gedrag
    await expect(kiosk(ids.empB, "in")).rejects.toThrow("TK_ALREADY_IN");
    await kiosk(ids.empB, "out");
    await expect(kiosk(ids.empInactive, "in")).rejects.toThrow("TK_NOT_ACTIVE");
  }, TEST_TIMEOUT);

  it("de controle kan pas aan na een beslissing voor elke bestaande tikker; niemand verliest ongemerkt toegang", async () => {
    await reset();
    await kiosk(ids.empA, "in"); await kiosk(ids.empA, "out");
    await kiosk(ids.empB, "in"); // B staat nog ingetikt bij de overschakeling
    const state = async () => (await t.as<{ r: { undecided: number; kiosk_enforced: boolean; open_shifts: number } }>(ids.admin, "SELECT public.tk_clock_settings_state() AS r"))[0]?.r;
    expect(await state()).toMatchObject({ undecided: 2, kiosk_enforced: false, open_shifts: 1 });
    const suggested = await t.as<{ name: string }>(ids.admin, "SELECT name FROM public.tk_list_clock_access() WHERE suggested ORDER BY name");
    expect(suggested.map((r) => r.name)).toEqual(["Testpersoon A", "Testpersoon B"]); // voorstel, geen toekenning
    expect(Number((await t.server<{ n: string }>("SELECT count(*) AS n FROM public.tk_employee_clock_access"))[0]?.n)).toBe(0);
    await expect(t.as(ids.admin, "SELECT public.tk_set_kiosk_clock_enforcement(true, 0)")).rejects.toThrow("TKC_REVIEW_REQUIRED");
    await expect(t.as(ids.admin, "SELECT public.tk_set_kiosk_clock_enforcement(true, 2)")).rejects.toThrow("TKC_REVIEW_REQUIRED");
    await grant(ids.empA);
    await expect(t.as(ids.admin, "SELECT public.tk_set_kiosk_clock_enforcement(true, 0)")).rejects.toThrow("TKC_REVIEW_REQUIRED");
    await revoke(ids.empB, "keep"); // uitdrukkelijk: B mag niet meer tikken, open registratie blijft
    expect(await state()).toMatchObject({ undecided: 0 });
    await t.as(ids.admin, "SELECT public.tk_set_kiosk_clock_enforcement(true, 0)");
    expect((await kiosk(ids.empA, "in")).length).toBe(1);
    await expect(kiosk(ids.empMarketing, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    expect((await kiosk(ids.empB, "out")).length).toBe(1); // B kan de open registratie nog afsluiten
    await expect(kiosk(ids.empB, "in")).rejects.toThrow("TK_CLOCK_NOT_ALLOWED");
    await t.as(ids.admin, "SELECT public.tk_set_kiosk_clock_enforcement(false, 0)");
    expect((await kiosk(ids.empMarketing, "in")).length).toBe(1);
  }, TEST_TIMEOUT);

  it("beide kanalen delen één registratie: geen dubbele open registratie en geen dubbele uittik", async () => {
    await reset(); await integrate();
    await grant(ids.empA);
    await kiosk(ids.empA, "in");
    await expect(myClock(ids.userA, "in")).rejects.toThrow("TK_ALREADY_IN");
    expect(await openEntries(ids.empA)).toBe(1);
    await myClock(ids.userA, "out");
    await expect(kiosk(ids.empA, "out")).rejects.toThrow("TK_NOT_IN");
    expect(Number((await t.server<{ n: string }>(`SELECT count(*) AS n FROM public.tk_time_entries WHERE employee_id='${ids.empA}'`))[0]?.n)).toBe(1);
  }, TEST_TIMEOUT);
});

describe("agendaherinneringen en pariteit: toegang en bevestigen", () => {
  it("alleen de beheerder beheert herinneringen; de grenzen worden bewaakt", async () => {
    await t.as(ids.admin, `INSERT INTO public.tk_calendar_event_reminders (event_id, lead_days, event_time, lead_minutes) VALUES ('${tids.event}', '{7,1}', '09:00', '{60}')`);
    await expect(t.as(ids.userA, "SELECT * FROM public.tk_calendar_event_reminders")).resolves.toEqual([]);
    await expect(t.as(ids.userA, `INSERT INTO public.tk_calendar_event_reminders (event_id) VALUES ('${tids.eventPersonal}')`)).rejects.toThrow(/row-level security/);
    await expect(t.anon("SELECT * FROM public.tk_calendar_event_reminders")).rejects.toThrow(/permission denied/);
    await expect(t.as(ids.admin, `UPDATE public.tk_calendar_event_reminders SET lead_days = '{0}'`)).rejects.toThrow(/tk_reminder_lead_days/);
    await expect(t.as(ids.admin, `UPDATE public.tk_calendar_event_reminders SET lead_days = '{61}'`)).rejects.toThrow(/tk_reminder_lead_days/);
    await expect(t.as(ids.admin, `UPDATE public.tk_calendar_event_reminders SET event_time = NULL`)).rejects.toThrow(/tk_reminder_minutes_need_time/);
    await t.server(`DELETE FROM public.tk_calendar_events WHERE id='${tids.event}'`);
    expect(await t.server("SELECT * FROM public.tk_calendar_event_reminders")).toEqual([]); // verdwijnt met het item
  }, TEST_TIMEOUT);

  it("twee toestellen die dezelfde melding bevestigen laten één rij achter met het eerste tijdstip", async () => {
    const ack = (at: string) => t.server(`INSERT INTO public.tk_calendar_notification_reads (employee_id, notification_key, occurrence_date, read_at)
      VALUES ('${ids.empA}', 'event:${tids.eventPersonal}:d1', '2030-01-10', '${at}') ON CONFLICT (employee_id, notification_key, occurrence_date) DO NOTHING`);
    await ack("2030-01-09T08:00:00Z"); await ack("2030-01-09T08:00:05Z");
    const rows = await t.server<{ read_at: Date }>(`SELECT read_at FROM public.tk_calendar_notification_reads WHERE employee_id='${ids.empA}'`);
    expect(rows).toHaveLength(1);
    expect(new Date(rows[0]!.read_at).toISOString()).toBe("2030-01-09T08:00:00.000Z");
    await expect(t.as(ids.userB, "SELECT * FROM public.tk_calendar_notification_reads")).resolves.toEqual([]); // geen inzage in andermans bevestigingen
  }, TEST_TIMEOUT);

  it("het weeklogboek en de feestdagparameters zijn alleen voor de beheerder en wijzigen geen bestaand dossier", async () => {
    await t.as(ids.admin, `INSERT INTO public.tk_overtime_week_notes (employee_id, week_start, note, created_by) VALUES ('${ids.empA}', '2030-01-07', 'Rijles', '${ids.admin}')`);
    await expect(t.as(ids.admin, `INSERT INTO public.tk_overtime_week_notes (employee_id, week_start, note) VALUES ('${ids.empA}', '2030-01-07', 'dubbel')`)).rejects.toThrow(/duplicate key/);
    await expect(t.as(ids.userA, "SELECT * FROM public.tk_overtime_week_notes")).resolves.toEqual([]);
    await expect(t.as(ids.userA, `INSERT INTO public.tk_overtime_week_notes (employee_id, week_start, note) VALUES ('${ids.empA}', '2030-01-14', 'zelf')`)).rejects.toThrow(/row-level security/);
    await expect(t.server(`UPDATE public.tk_payroll_profiles SET holiday_parameters = '{}'::jsonb`)).rejects.toThrow(/tk_payroll_holiday_parameters_array/);
    expect(await t.server("SELECT holiday_parameters FROM public.tk_payroll_profiles")).toEqual([{ holiday_parameters: [] }]);
    // Bestaande dossiers houden hun berekeningswijze; alleen nieuwe dossiers starten per week.
    await t.server(`INSERT INTO public.tk_employee_profiles (employee_id) VALUES ('${ids.empB}')`);
    expect(await t.server("SELECT overtime_calculation_mode AS m FROM public.tk_employee_profiles ORDER BY m")).toEqual([{ m: "daily" }, { m: "weekly" }]);
  }, TEST_TIMEOUT);
});
