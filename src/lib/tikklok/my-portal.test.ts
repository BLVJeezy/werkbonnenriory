/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb } from "@/test/tikklok-fake-db";

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: new Proxy({}, { get: (_t, key) => (db as any)[key] }) }));

import { loadMonthReport } from "./month-report.server";
import { loadMyAgenda, loadMyBalance, loadMyContractorMonth, requireStaff, withdrawLeave } from "./my-portal.server";
import { submitLeave, submitSickNote } from "./leave.server";
import { leaveInputSchema, sickNoteSchema, conflictTexts } from "./leave";
import { unsafePdf } from "./document-type";

const HOME = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const [A, B, C, GONE] = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "dddddddd-dddd-4ddd-8ddd-dddddddddddd"];
const EIGHT = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
type Files = { stored: Map<string, unknown>; removeFails?: boolean };
let db: ReturnType<typeof fakeDb> & { storage?: unknown }, files: Files, calls: { fn: string; args: any }[], rpc: (fn: string, args: any) => any;
const me = (userId: string) => ({ userId, supabase: db });
const entry = (id: string, clock_in: string, clock_out: string | null, employee_id = A, tenant_id = HOME) => ({ id, tenant_id, employee_id, clock_in, clock_out });
const profile = (employee_id: string, over = {}) => ({ employee_id, tenant_id: HOME, weekly_hours: 40, daily_schedule: EIGHT, employment_start_date: "2026-11-30", overtime_calculation_mode: "weekly", employment_status: "active", is_contractor: false, birth_date: null, ...over });
/** Week van 7 december 2026: 41 uren, dus 1 uur overuren. */
const week = () => [7, 8, 9, 10, 11].map((d) => entry(`w${d}`, `2026-12-${String(d).padStart(2, "0")}T07:00:00Z`, `2026-12-${String(d).padStart(2, "0")}T${d === 11 ? 16 : 15}:00:00Z`));
const seed = (tables: Record<string, any[]> = {}) => {
  db = fakeDb({
    tenants: [{ id: HOME, status: "open", is_home: true }, { id: OTHER, status: "open", is_home: false }],
    user_roles: [{ user_id: "a", role: "technician", tenant_id: HOME }, { user_id: "b", role: "technician", tenant_id: OTHER }, { user_id: "c", role: "technician", tenant_id: HOME }, { user_id: "ploeg", role: "technician", tenant_id: HOME }, { user_id: "weg", role: "technician", tenant_id: HOME }],
    tk_employees: [{ id: A, tenant_id: HOME, name: "Test Een", active: true, user_id: "a" }, { id: B, tenant_id: OTHER, name: "Ander Bedrijf", active: true, user_id: "b" }, { id: C, tenant_id: HOME, name: "Test Aannemer", active: true, user_id: "c" }, { id: GONE, tenant_id: HOME, name: "Test Weg", active: false, user_id: "weg" }],
    tk_employee_profiles: [profile(A, { birth_date: "1990-12-18" }), profile(B, { tenant_id: OTHER, birth_date: "1985-12-19" }), profile(C, { is_contractor: true, birth_date: "1980-12-20" })],
    tk_time_entries: week(), ...tables,
  });
  files = { stored: new Map() }; calls = []; rpc = () => ({ data: { id: "r", status: "pending", stored: true }, error: null });
  db.rpc = (async (fn: string, args: any) => { calls.push({ fn, args }); return rpc(fn, args); }) as any;
  db.storage = { from: () => ({
    upload: async (path: string, bytes: unknown) => { files.stored.set(path, bytes); return { error: null }; },
    remove: async (paths: string[]) => { paths.forEach((p) => files.stored.delete(p)); return { error: null }; },
  }) };
};
beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-12-16T10:00:00Z"), toFake: ["Date"] }); seed(); });
afterEach(() => vi.useRealTimers());

const balanceOf = async (user = "a") => { const r = await loadMyBalance(me(user)); if (r.kind !== "employee" || !r.balance) throw new Error(`geen saldo: ${r.kind}`); return r.balance; };
const adj = (id: string, adjustment_type: string, minutes: number, source_week = "2026-12-07") => ({ id, tenant_id: HOME, employee_id: A, adjustment_type, minutes, source_week, effective_on: source_week, leave_request_id: null });

describe("eigen overurensaldo", () => {
  it("is exact het saldo van de beheerder, ook na beginsaldo, recuperatie en uitbetaling, en beweegt mee met een correctie", async () => {
    seed({ tk_overtime_adjustments: [adj("x", "extra", 680, "2026-11-30"), adj("r", "recovered", 30), adj("p", "paid", 20)] });
    const mine = await balanceOf();
    expect(mine).toMatchObject({ earnedMinutes: 60, correctedMinutes: 680, recoveredMinutes: 30, paidMinutes: 20, unmatchedMinutes: 0, balanceMinutes: 690, from: "2026-11-30", reasons: [] });
    const admin = await loadMonthReport(db, A, "2026-12");
    expect(admin.kind === "employee" && admin.report.balance?.balanceMinutes).toBe(690);
    db.tables["tk_time_entries"]!.find((e) => e["id"] === "w11")!["clock_out"] = "2026-12-11T17:00:00Z";
    expect((await balanceOf()).balanceMinutes).toBe(750);
    db.tables["tk_overtime_adjustments"] = [];
    expect((await balanceOf()).balanceMinutes).toBe(120);
  });
  it("is voorlopig bij overlapping of een vergeten uittik en telt dubbele tijd één keer", async () => {
    seed({ tk_time_entries: [...week(), entry("dubbel", "2026-12-08T14:00:00Z", "2026-12-08T15:00:00Z"), entry("open", "2026-12-14T07:00:00Z", null)] });
    const mine = await balanceOf();
    expect(mine.balanceMinutes).toBe(60);
    expect(mine.reasons.map((r) => [r.text.split(";")[0], r.days])).toEqual([["Registraties overlappen", ["2026-12-08"]], ["Er is niet uitgetikt", ["2026-12-14"]]]);
  });
});

describe("wie mag wat", () => {
  it("leidt medewerker en bedrijf uit de login af; ploeglogin en inactieve medewerker krijgen niets", async () => {
    for (const user of ["ploeg", "weg", "onbekend"]) {
      expect((await loadMyBalance(me(user)).catch(() => ({ kind: "none" }))).kind).toBe("none");
      await expect(requireStaff(me(user))).rejects.toThrow();
    }
    expect((await requireStaff(me("a"))).employee.id).toBe(A);
    seed({ tk_leave_requests: [{ id: "q", tenant_id: OTHER, employee_id: B, request_type: "vacation", starts_on: "2026-12-20", ends_on: "2026-12-20", status: "pending", created_at: "1" }] });
    const r = await loadMyBalance(me("a"));
    expect(r.kind === "employee" && r.requests).toEqual([]);
    await expect(withdrawLeave(db, A, "q")).rejects.toThrow("niet meer");
  });
  it("geeft een onderaannemer geen saldo, kalender of aanvraag", async () => {
    expect(await loadMyBalance(me("c"))).toEqual({ kind: "contractor" });
    expect(await loadMyAgenda(me("c"), "2026-12-01", "2026-12-31")).toEqual({ kind: "contractor" });
    // Het eigen maandrooster: alleen voor de onderaannemer zelf, hetzelfde als in het beheer, en zonder één schrijfactie.
    db.tables["tk_time_entries"]!.push(entry("van-c", "2026-12-08T07:00:00Z", "2026-12-08T09:30:00Z", C));
    const own = await loadMyContractorMonth(me("c"), "2026-12"), admin = await loadMonthReport(db, C, "2026-12");
    expect(own).toMatchObject({ employee: { id: C }, totals: { worked: 150 }, entries: [{ id: "van-c" }] });
    expect(admin.report).toEqual(own);
    for (const user of ["a", "b", "ploeg", "weg", "onbekend"]) expect(await loadMyContractorMonth(me(user), "2026-12").catch(() => null)).toBeNull();
    expect(db.writes).toEqual([]);
    await expect(requireStaff(me("c"))).rejects.toThrow("onderaanneming");
  });
  it("laat een ingediend ziektebriefje niet door de medewerker verwijderen", async () => {
    seed({ tk_leave_requests: [{ id: "s", tenant_id: HOME, employee_id: A, request_type: "sick", starts_on: "2026-12-10", ends_on: "2026-12-10", status: "pending", created_at: "1" }] });
    await expect(withdrawLeave(db, A, "s")).rejects.toThrow("niet meer");
    expect(db.tables["tk_leave_requests"]).toHaveLength(1);
  });
});

describe("ziektebriefje opladen", () => {
  const pdf = (body = "1 0 obj <</Type /Catalog>> endobj") => Buffer.from(`%PDF-1.4\n${body}\n%%EOF`).toString("base64");
  const note = (contentBase64: string) => sickNoteSchema.parse({ id: crypto.randomUUID(), startsOn: "2026-12-14", endsOn: "2026-12-16", fileName: "briefje.pdf", contentBase64 });
  it("bewaart onder de eigen map met het type uit de inhoud", async () => {
    await submitSickNote(db, A, note(pdf()));
    expect([...files.stored.keys()][0]).toMatch(new RegExp(`^${A}/ziektebriefje/[0-9a-f-]{36}\\.pdf$`));
    expect(calls[0]).toMatchObject({ fn: "tk_submit_leave_request", args: { p_employee: A, p_type: "sick", p_document: { mime: "application/pdf" } } });
  });
  it("weigert een programma, een script-pdf, een te groot bestand en onmogelijke datums vóór er iets bewaard is", async () => {
    await expect(submitSickNote(db, A, note(Buffer.from("MZ dit is geen foto of pdf").toString("base64")))).rejects.toThrow("Alleen een foto");
    await expect(submitSickNote(db, A, note(pdf("<</S /JavaScript /JS (x)>>")))).rejects.toThrow("actieve inhoud");
    await expect(submitSickNote(db, A, note(pdf("<</S /Java#53cript>>")))).rejects.toThrow("actieve inhoud");
    expect(() => note("A".repeat(11_184_820))).toThrow("8 MB");
    const dates = (startsOn: string, endsOn: string) => sickNoteSchema.safeParse({ id: crypto.randomUUID(), startsOn, endsOn, fileName: "x", contentBase64: pdf() }).success;
    expect([dates("2026-02-30", "2026-03-01"), dates("2026-12-16", "2026-12-14"), dates("2026-12-14", "2026-12-14")]).toEqual([false, false, true]);
    expect(files.stored.size).toBe(0);
    // Toevallige tekens in een samengeperste afbeelding zijn geen script.
    expect(unsafePdf(Buffer.from("%PDF-1.4\n1 0 obj <<>> stream\n/JS /Launch\nendstream endobj"))).toBe(false);
  });
  it("ruimt het bestand op als vastleggen mislukt of het al bekend was, maar niet als het toch vastligt", async () => {
    rpc = () => ({ data: null, error: { message: "TKL_BEFORE_START" } });
    await expect(submitSickNote(db, A, note(pdf()))).rejects.toThrow("startdatum");
    expect(files.stored.size).toBe(0);
    rpc = () => ({ data: { id: "r", status: "pending", stored: false }, error: null });
    await submitSickNote(db, A, note(pdf()));
    expect(files.stored.size).toBe(0);
    rpc = (_fn, args) => { (db.tables["tk_employee_documents"] ??= []).push({ id: "d", tenant_id: HOME, storage_path: args.p_document.path }); return { data: null, error: { message: "verbinding weg" } }; };
    await expect(submitSickNote(db, A, note(pdf()))).rejects.toThrow("Probeer opnieuw");
    expect(files.stored.size).toBe(1);
  });
});

describe("verlof aanvragen", () => {
  it("vraagt recuperatie nooit aan op een onzeker saldo en geeft anders het berekende saldo mee", async () => {
    const input = leaveInputSchema.parse({ id: crypto.randomUUID(), requestType: "overtime_recovery", startsOn: "2026-12-21", endsOn: "2026-12-21", hours: "0,5" });
    const staff = await requireStaff(me("a"));
    await submitLeave(staff.db, A, staff.profile, input);
    expect(calls.at(-1)?.args).toMatchObject({ p_hours: 0.5, p_available_minutes: 60 });
    db.tables["tk_time_entries"]!.push(entry("dubbel", "2026-12-08T14:00:00Z", "2026-12-08T15:00:00Z"));
    await expect(submitLeave(staff.db, A, staff.profile, input)).rejects.toThrow("overlapt");
    expect(leaveInputSchema.safeParse({ ...input, hours: "" }).success).toBe(false);
    expect(leaveInputSchema.safeParse({ ...input, requestType: "sick" }).success).toBe(false);
  });
});

describe("eigen kalender", () => {
  const event = (id: string, over = {}) => ({ id, tenant_id: HOME, title: id, body: "", event_date: "2026-12-17", employee_id: null, notify_all: true, popup_enabled: true, recurrence_unit: "none", recurrence_interval: 1, recurrence_until: null, ...over });
  const titles = async () => { const r = await loadMyAgenda(me("a"), "2026-12-01", "2026-12-31"); return r.kind === "employee" ? r.items : []; };
  beforeEach(() => {
    // De takenlijst van de databank zelf: alleen de eigen ploeg. De rest komt hier nooit in beeld.
    db.rpc = ((fn: string) => (fn === "crew_work_orders" ? db.from("mijn_taken") : { data: null, error: null })) as any;
    db.tables["mijn_taken"] = [{ id: "t1", status: "toegewezen", quote_pending: false, not_needed: false, customer_name: "Testklant", description: "Dakgoot", scheduled_date: "2026-12-17", scheduled_from: "08:00:00", scheduled_until: "10:00:00", street: "Teststraat", house_number: "1", postal_code: "3740", city: "Bilzen", phone: "geheim", email: "geheim@example.com", paid_amount: 999 }, { id: "t2", status: "offerte", scheduled_date: "2026-12-17", customer_name: "Nog offerte" }];
  });
  it("toont gedeelde activiteiten en eigen taken, nooit iets van een ander en geen telefoon of bedrag", async () => {
    db.tables["tk_calendar_events"] = [event("Teamlunch"), event("Gesprek collega", { notify_all: false, employee_id: C }), event("Gesprek met mij", { notify_all: false, employee_id: A }), event("Verborgen", { popup_enabled: false }), event("Ander bedrijf", { tenant_id: OTHER })];
    db.tables["tk_employee_absences"] = [{ id: "z", tenant_id: HOME, employee_id: C, absence_type: "sick", status: "approved", starts_on: "2026-12-17", ends_on: "2026-12-17" }];
    const items = await titles();
    expect(items.filter((i) => i.date === "2026-12-17").map((i) => i.title).sort()).toEqual(["Gesprek met mij", "Teamlunch", "Testklant"]);
    expect(items.find((i) => i.kind === "task")).toMatchObject({ time: "08:00–10:00", taskId: "t1", details: [{ label: "Adres", value: "Teststraat 1, 3740 Bilzen" }] });
    expect(JSON.stringify(items)).not.toMatch(/geheim|999|1990|1980/);
  });
  it("toont verjaardagen van collega's alleen als de beheerder dat deelt, zonder geboortejaar", async () => {
    const birthdays = async () => (await titles()).filter((i) => i.kind === "birthday").map((i) => [i.date, i.title]);
    expect(await birthdays()).toEqual([["2026-12-18", "Jouw verjaardag"]]);
    db.tables["tk_calendar_settings"] = [{ id: true, tenant_id: HOME, birthday_notify_all: true }];
    expect(await birthdays()).toEqual([["2026-12-18", "Jouw verjaardag"], ["2026-12-20", "Verjaardag van Test Aannemer"]]);
  });
});

it("zegt de beheerder wat hij voor een ziekteperiode moet nakijken", () => {
  expect(conflictTexts({ workedDays: [], paidMonths: [], absences: [] }, true)).toEqual([]);
  const [worked, paid, leave] = conflictTexts({ workedDays: ["2026-12-31"], paidMonths: ["2026-12"], absences: [{ type: "vacation", from: "2026-12-30", to: "2027-01-02" }] }, true);
  expect(worked).toContain("31/12/2026"); expect(paid).toContain("12/2026 is al betaald en wijzigt niet"); expect(leave).toContain("verlof van 30/12/2026 t/m 02/01/2027");
});
