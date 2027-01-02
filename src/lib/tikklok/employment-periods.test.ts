import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fakeDb } from "@/test/tikklok-fake-db";
import { buildOvertime } from "./hr.functions";
import { loadMonthReport } from "./month-report.server";
import { addMonthPages } from "./month-report-pdf";
import type { MonthReport } from "./month-report";

// Volledig verzonnen medewerker: vorig contract 19 oktober t/m 31 december 2026, nieuw vanaf 1 januari 2027, telkens 36,5 uur.
const SCHEDULE = { mon: 8, tue: 8, wed: 8, thu: 6.25, fri: 6.25, sat: 0, sun: 0 };
const ID = "p1", START = "2027-01-01";
type Row = Record<string, unknown>;
const own = (rows: Row[]) => rows.map((r, i) => ({ id: `r${String(i).padStart(3, "0")}`, employee_id: ID, ...r }));
const contract = (starts_on: string | null, ends_on: string | null, over: Row = {}) => ({ status: "archived", starts_on, ends_on, weekly_hours: 36.5, employer_signed_at: "2026-10-18T09:00:00Z", employee_signed_at: "2026-10-18T10:00:00Z", ...over });
const PRIOR = contract("2026-10-19", "2026-12-31"), NEXT = contract(START, null, { status: "signed" });
/** Winteruur: 08:00 in België is 07:00 UTC. */
const punch = (day: string, minutes: number, hour = 7) => ({ clock_in: `${day}T0${hour}:00:00.000Z`, clock_out: new Date(Date.parse(`${day}T0${hour}:00:00Z`) + minutes * 60_000).toISOString() });
const history = [{ weekly_hours: 24, daily_schedule: null, effective_from: "2026-08-31", created_at: "1" }, { weekly_hours: 36.5, daily_schedule: SCHEDULE, effective_from: "2026-10-19", created_at: "2" }];
const LAST_WEEK = [punch("2026-12-28", 530), punch("2026-12-29", 510), punch("2026-12-30", 545), punch("2026-12-31", 473)]; // 34u18
const ADJUST = [{ source_week: "2026-11-02", adjustment_type: "recovered", minutes: 480, leave_request_id: null }, { source_week: "2026-12-28", adjustment_type: "extra", minutes: 680, leave_request_id: null }];
const world = (over: Record<string, Row[]> = {}, profile: Row = {}) => fakeDb({
  tk_employees: [{ id: ID, name: "Test Persoon", active: true }],
  tk_employee_profiles: [{ employee_id: ID, weekly_hours: 36.5, daily_schedule: SCHEDULE, employment_start_date: START, overtime_calculation_mode: "weekly", employment_status: "active", is_contractor: false, ...profile }],
  tk_employment_contracts: own(over["contracts"] ?? [PRIOR, NEXT]),
  tk_employee_hours_history: own(over["history"] ?? history),
  tk_time_entries: own(over["entries"] ?? LAST_WEEK),
  tk_overtime_adjustments: own(over["adjustments"] ?? ADJUST),
});
const load = async (db: ReturnType<typeof world>, month: string): Promise<MonthReport> => {
  const result = await loadMonthReport(db, ID, month);
  if (result.kind !== "employee") throw new Error("geen werknemer");
  return result.report;
};
const saldo = (db: ReturnType<typeof world>, start: string | null = START) => buildOvertime(db, ID, 36.5, start, SCHEDULE, "weekly", true);
const day = (r: MonthReport, date: string) => r.weeks.flatMap((w) => w.days).find((d) => d.date === date)!;
const codes = (r: MonthReport) => r.warnings.map((w) => w.code);
beforeEach(() => vi.useFakeTimers({ now: new Date("2027-01-04T10:00:00Z"), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

describe("maandrooster over een vorig ondertekend contract", () => {
  it("week 53: vier dagen uit het oude contract, 1 januari als feestdag en hetzelfde weekverschil in beide maanden", async () => {
    const db = world();
    for (const month of ["2026-12", "2027-01"]) {
      const r = await load(db, month), week = r.weeks.find((w) => w.weekStart === "2026-12-28")!;
      expect(week).toMatchObject({ isoWeek: 53, isoYear: 2026, historical: true, full: { scheduledMinutes: 36.5 * 60, workedMinutes: 34 * 60 + 18, coveredMinutes: 375 } });
      // 36u30 rooster - 6u15 feestdag = 30u15 te presteren; 34u18 gewerkt is 4u03 meer.
      expect(week).toMatchObject({ overMinutes: 243, shortMinutes: 0, status: "ok", extraMinutes: 680 });
      expect(week.days.map((d) => [d.scheduledMinutes, d.workedMinutes])).toEqual([[480, 530], [480, 510], [480, 545], [375, 473], [375, 0], [0, 0], [0, 0]]);
      expect(week.days.flatMap((d) => d.labels.map((l) => l.text))).toEqual(["Feestdag: Nieuwjaar"]);
      expect(codes(r)).not.toContain("before-start");
    }
    expect(db.writes).toEqual([]);
  });
  it("verdeelt de maandtotalen: december krijgt zijn eigen dagen, januari alleen de feestdag", async () => {
    const db = world();
    const dec = await load(db, "2026-12"), jan = await load(db, "2027-01");
    // December 2026: 4 maandagen, 5 dinsdagen, 5 woensdagen, 5 donderdagen, 4 vrijdagen.
    expect(dec.month_totals).toMatchObject({ scheduledMinutes: (4 + 5 + 5) * 480 + (5 + 4) * 375, workedMinutes: 2058, coveredMinutes: 375, overMinutes: 243 });
    // Te weinig: alle werkdagen van 1 t/m 27 december (3 ma, 4 di, 4 wo, 4 do, 3 vr) zonder registraties; 25 december is een feestdag.
    expect(dec.month_totals.shortMinutes).toBe((3 + 4 + 4) * 480 + (4 + 3) * 375);
    expect(jan.month_totals).toMatchObject({ workedMinutes: 0, overMinutes: 0, shortMinutes: 0, coveredByKind: [{ kind: "holiday", minutes: 375 }] });
    expect(jan.weeks.slice(1).every((w) => !w.historical)).toBe(true);
  });
  it("toont het saldo apart: 11u20 is een correctie, geen werk, en telt één keer", async () => {
    const db = world();
    const r = await load(db, "2026-12");
    expect(r.balance).toMatchObject({ balanceMinutes: 680, overtimeMinutes: 680, recoveredMinutes: 0, paidMinutes: 0 });
    expect(r.historicalNote).toContain("19/10/2026 t/m 31/12/2026");
    expect(r.historicalNote).toContain("4u03 overuren");
    expect(r.historicalNote).toContain("telt vanaf 01/01/2027");
    expect(r.weeks.at(-1)!.notes.join()).toContain("geen gewerkte tijd");
    expect((await load(db, "2026-11")).weeks.find((w) => w.weekStart === "2026-11-02")).toMatchObject({ recoveredMinutes: 480 });
  });
  it("het saldo blijft exact gelijk, met of zonder het oude contract", async () => {
    const all = await saldo(world()), none = await saldo(world({ contracts: [NEXT] }));
    expect(JSON.stringify(all)).toBe(JSON.stringify(none));
    expect(all).toMatchObject({ balanceMinutes: 680, extraMinutes: 680, totalWorkedMinutes: 0, suspect: [] });
  });
  it("past een gedateerde dagverdeling met dezelfde weekuren toe; andere weekuren zijn geen contractwijziging", async () => {
    const other = { mon: 6.25, tue: 6.25, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 }, less = { mon: 4, tue: 4, wed: 4, thu: 4, fri: 4, sat: 0, sun: 0 };
    const moved = await load(world({ history: [...history, { weekly_hours: 36.5, daily_schedule: other, effective_from: "2026-12-09", created_at: "3" }, { weekly_hours: 36.5, daily_schedule: SCHEDULE, effective_from: START, created_at: "4" }] }), "2026-12");
    expect(["2026-12-07", "2026-12-08", "2026-12-10", "2026-12-31", "2027-01-01"].map((d) => day(moved, d).scheduledMinutes)).toEqual([480, 480, 480, 480, 375]);
    expect(codes(moved).filter((c) => c.startsWith("contract"))).toEqual([]);
    const r = await load(world({ history: [...history, { weekly_hours: 20, daily_schedule: less, effective_from: "2026-12-09", created_at: "3" }, { weekly_hours: 36.5, daily_schedule: SCHEDULE, effective_from: START, created_at: "4" }] }), "2026-12");
    expect(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-31", "2027-01-01"].map((d) => day(r, d).scheduledMinutes)).toEqual([480, 480, null, null, 375]);
    expect(codes(r)).toContain("contract-hours");
  });
  it("een nachtregistratie over de jaargrens telt per dag in de juiste maand en één keer in de week", async () => {
    const night = { clock_in: "2026-12-31T21:00:00Z", clock_out: "2027-01-01T01:00:00Z" };
    const db = world({ entries: [night] });
    const dec = await load(db, "2026-12"), jan = await load(db, "2027-01");
    expect([dec.month_totals.workedMinutes, jan.month_totals.workedMinutes, jan.weeks[0]!.full.workedMinutes]).toEqual([120, 120, 240]);
  });
});

describe("geen bewijs of tegenstrijdig bewijs", () => {
  it("een ontbrekende handtekening of een ontwerp is geen dienstperiode", async () => {
    for (const over of [{ status: "draft", employee_signed_at: null, employer_signed_at: null }, { status: "awaiting_signature", employee_signed_at: null }, { status: "signed", employer_signed_at: null }]) {
      const r = await load(world({ contracts: [{ ...PRIOR, ...over }, NEXT] }), "2026-12");
      expect(r.historicalNote).toBeNull();
      expect(day(r, "2026-12-28")).toMatchObject({ scheduledMinutes: 0, workedMinutes: 530, labels: [{ text: "Nog niet in dienst" }] });
      expect(codes(r)).toContain("before-start");
    }
  });
  it("een echte onderbreking blijft buiten dienst, met een melding bij registraties", async () => {
    const r = await load(world({ contracts: [contract("2026-10-19", "2026-12-11"), NEXT] }), "2026-12");
    expect(day(r, "2026-12-11").scheduledMinutes).toBe(375);
    expect(day(r, "2026-12-14")).toMatchObject({ scheduledMinutes: 0, shortMinutes: 0, labels: [{ text: "Niet in dienst" }] });
    expect(r.weeks.at(-1)!.status).toBe("check");
    expect(r.warnings.find((w) => w.code === "before-start")).toMatchObject({ level: "check", days: LAST_WEEK.map((e) => e.clock_in.slice(0, 10)) });
  });
  it("verzint geen dienst vóór de eerste bevestigde dag", async () => {
    const r = await load(world({ entries: [punch("2026-10-16", 480, 6), punch("2026-10-19", 480, 6)] }), "2026-10");
    expect(day(r, "2026-10-16")).toMatchObject({ scheduledMinutes: 0, workedMinutes: 480, labels: [{ text: "Nog niet in dienst" }] });
    expect(day(r, "2026-10-19").scheduledMinutes).toBe(480);
  });
  it.each([
    ["contract-open", [contract("2026-10-19", null), NEXT]],
    ["contract-dates", [contract(null, "2026-12-31"), NEXT]],
    ["contract-dates", [contract("2026-12-31", "2026-10-19"), NEXT]],
    ["contract-overlap", [PRIOR, contract("2026-12-21", "2026-12-31", { weekly_hours: 20 }), NEXT]],
    ["contract-hours", [contract("2026-10-19", "2026-12-31", { weekly_hours: 20 }), NEXT]],
  ])("%s: eigen melding en een streepje in plaats van een cijfer", async (code, contracts) => {
    const r = await load(world({ contracts }), "2026-12");
    expect(r.warnings.find((w) => w.code === code)).toMatchObject({ level: "check", target: "staff" });
    expect(day(r, "2026-12-28")).toMatchObject({ scheduledMinutes: null, workedMinutes: 530, overMinutes: null, shortMinutes: null });
    expect(r.weeks.at(-1)).toMatchObject({ overMinutes: null, shortMinutes: null, status: "check" });
    expect(r.month_totals.workedMinutes).toBe(2058);
    expect(codes(r)).not.toContain("before-start");
  });
  it("gelijke overlappende contracten tellen elke dag één keer", async () => {
    const one = await load(world(), "2026-12"), two = await load(world({ contracts: [PRIOR, contract("2026-12-01", "2026-12-31"), NEXT] }), "2026-12");
    expect(two.month_totals).toEqual(one.month_totals);
  });
  it("gebruikt het huidige rooster niet als gok voor een contract met andere uren", async () => {
    // Zonder historiek is het huidige rooster pas aantoonbaar vanaf de startdatum van het dossier.
    for (const hours of [20, 36.5]) {
      const r = await load(world({ history: [], contracts: [contract("2026-10-19", "2026-12-31", { weekly_hours: hours }), NEXT] }), "2026-12");
      expect(codes(r)).toContain("contract-days");
      expect(day(r, "2026-12-22").scheduledMinutes).toBeNull();
      expect(day(r, "2027-01-01").scheduledMinutes).toBe(375);
    }
    expect(codes(await load(world({ history: [{ ...history[1]!, effective_from: "2026-12-14" }] }), "2026-12"))).toContain("contract-days");
  });
  it("een onderaannemer houdt zijn eigen uittreksel", async () => {
    expect(await loadMonthReport(world({}, { is_contractor: true }), ID, "2026-12")).toMatchObject({ kind: "contractor", report: { employee: { id: ID } } });
  });
});

it("PDF bevat dezelfde cijfers en dezelfde aparte uitleg als het scherm", async () => {
  const r = await load(world(), "2026-12");
  const pdf = await PDFDocument.create();
  const fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  const drawn: string[] = [];
  const addPage = pdf.addPage.bind(pdf);
  vi.spyOn(pdf, "addPage").mockImplementation((size) => {
    const page = addPage(size), draw = page.drawText.bind(page);
    page.drawText = (text, options) => { drawn.push(text); draw(text, options); };
    return page;
  });
  addMonthPages(pdf, fonts, r);
  const text = drawn.join(" ");
  expect(text).toContain(r.historicalNote!);
  for (const part of ["34,30 u · 34u18", "4,05 u · 4u03", "Historische overuren", "11,33 u · 11u20"]) expect(text).toContain(part);
});
