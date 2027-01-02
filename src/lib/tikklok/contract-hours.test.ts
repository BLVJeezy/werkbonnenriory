import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { fakeDb } from "@/test/tikklok-fake-db";
import { buildOvertime } from "./hr.functions";
import { loadMonthReport } from "./month-report.server";
import { addMonthPages } from "./month-report-pdf";
import { reportLegend, type MonthReport } from "./month-report";

// Volledig verzonnen medewerker. De te werken uren volgen het ondertekende contract, niet stilzwijgend het dossier.
type Row = Record<string, unknown>;
const ID = "p1", TEXT = "Ma-wo 8u-16u. Do-vr 8u-14u15";
const A = { mon: 8, tue: 8, wed: 8, thu: 6.25, fri: 6.25, sat: 0, sun: 0 };
const B = { mon: 6.25, tue: 6.25, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
const FULL = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
const SIGNED = { employer_signed_at: "2026-12-18T09:00:00Z", employee_signed_at: "2026-12-18T10:00:00Z" };
const contract = (starts_on: string | null, ends_on: string | null, weekly_hours: number | null, over: Row = {}): Row => ({ status: "signed", starts_on, ends_on, weekly_hours, schedule: null, ...SIGNED, ...over });
const row = (effective_from: string, weekly_hours: number, daily_schedule: unknown, created_at = effective_from) => ({ effective_from, weekly_hours, daily_schedule, created_at });
const punch = (day: string, minutes: number) => ({ clock_in: `${day}T07:00:00.000Z`, clock_out: new Date(Date.parse(`${day}T07:00:00Z`) + minutes * 60_000).toISOString() });
/** Week van maandag 8 februari 2027, minuten per dag. */
const worked = (minutes: number[], monday = 8) => minutes.flatMap((m, i) => (m ? [punch(`2027-02-${String(monday + i).padStart(2, "0")}`, m)] : []));
const PROFILE = { employee_id: ID, weekly_hours: 36.5, daily_schedule: A, employment_start_date: "2027-01-01", overtime_calculation_mode: "weekly", employment_status: "active", is_contractor: false };
const world = (contracts: Row[], over: { history?: Row[]; entries?: Row[]; adjustments?: Row[]; absences?: Row[]; runs?: Row[]; profile?: Row } = {}) => {
  const own = (rows: Row[] = []) => rows.map((r, i) => ({ id: `r${String(i).padStart(3, "0")}`, employee_id: ID, ...r }));
  const profile = { ...PROFILE, ...over.profile };
  const db = fakeDb({
    tk_employees: [{ id: ID, name: "Test Persoon", active: true }], tk_employee_profiles: [profile],
    tk_employment_contracts: own(contracts), tk_employee_hours_history: own(over.history ?? [row("2027-01-01", 36.5, A)]),
    tk_time_entries: own(over.entries), tk_overtime_adjustments: own(over.adjustments), tk_employee_absences: own(over.absences), tk_payroll_runs: own(over.runs),
  });
  return { db, profile };
};
type World = ReturnType<typeof world>;
const load = async ({ db }: World, month = "2027-02"): Promise<MonthReport> => {
  const result = await loadMonthReport(db, ID, month);
  if (result.kind !== "employee") throw new Error("geen werknemer");
  expect(db.writes).toEqual([]);
  return result.report;
};
const saldo = ({ db, profile }: World) => buildOvertime(db, ID, Number(profile.weekly_hours), String(profile.employment_start_date), profile.daily_schedule, "weekly", true);
const plan = (r: MonthReport, ...days: string[]) => days.map((d) => r.weeks.flatMap((w) => w.days).find((x) => x.date === d)!.scheduledMinutes);
const WEEK = ["08", "09", "10", "11", "12", "13", "14"].map((d) => `2027-02-${d}`);
const week = (r: MonthReport, start = "2027-02-08") => r.weeks.find((w) => w.weekStart === start)!;
const contractCodes = (r: MonthReport) => r.warnings.filter((w) => w.code.startsWith("contract")).map((w) => `${w.code}:${w.level}`);
const NULLS = WEEK.map(() => null);
beforeEach(() => vi.useFakeTimers({ now: new Date("2027-02-24T10:00:00Z"), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

describe("het ondertekende contract bepaalt de te werken uren", () => {
  it("gebruikt de ondertekende uurregeling, ook als het dossier andere uren heeft, en het saldo rekent hetzelfde", async () => {
    const w = world([contract("2027-01-01", null, 36.5, { schedule: TEXT })], { history: [row("2027-01-01", 40, FULL)], entries: worked([480, 480, 480, 480, 480]) });
    const r = await load(w), s = await saldo(w);
    expect(plan(r, ...WEEK)).toEqual([480, 480, 480, 375, 375, 0, 0]);
    expect(week(r)).toMatchObject({ overMinutes: 210, shortMinutes: 0, contractMinutes: 2190, status: "ok" });
    expect(contractCodes(r)).toEqual(["contract-hours:note"]);
    expect(s.weeks.find((x) => x.weekStart === "2027-02-08")).toMatchObject({ expectedMinutes: 2190, surplusMinutes: 210 });
    expect(s).toMatchObject({ balanceMinutes: 210, suspect: [] });
  });
  it("gebruikt zonder uurregeling het gedateerde dagrooster zodra dat precies op de weekuren uitkomt", async () => {
    const r = await load(world([contract("2027-01-01", null, 36.5)]));
    expect(plan(r, ...WEEK)).toEqual([480, 480, 480, 375, 375, 0, 0]);
    expect(contractCodes(r)).toEqual([]);
    expect(r.sources).toEqual(["Contract vanaf 01/01/2027: 36u30 per week, verdeeld volgens het dagrooster in het dossier."]);
  });
  it("volgt een latere dagverdeling binnen hetzelfde contract per dag", async () => {
    const r = await load(world([contract("2027-01-01", null, 36.5, { schedule: TEXT })], { history: [row("2027-01-01", 36.5, A), row("2027-02-11", 36.5, B)] }));
    expect(plan(r, "2027-02-08", "2027-02-11", "2027-02-15", "2027-02-18")).toEqual([480, 480, 375, 480]);
    expect(contractCodes(r)).toEqual([]);
    expect(week(r).notes.join()).toContain("Nieuw rooster vanaf 11/02/2027");
  });
  it("leest de ondertekende tekst zelf en meldt een tegenspraak met het bewaarde contract", async () => {
    const body = (hours: string, text: string) => `verbindt zich om ${hours} u/week te werken.\n        • Vaste uurregeling, overeenkomstig:\n        ${text}\n        • Variabele uurregeling:`;
    expect(plan(await load(world([contract("2027-01-01", null, 36.5, { body: body("36,5", TEXT) })], { history: [row("2027-01-01", 40, FULL)] })), ...WEEK)).toEqual([480, 480, 480, 375, 375, 0, 0]);
    const r = await load(world([contract("2027-01-01", null, 36.5, { schedule: TEXT, body: body("38", TEXT) })]));
    expect(plan(r, ...WEEK)).toEqual(NULLS);
    expect(contractCodes(r)).toEqual(["contract-hours:check"]);
    expect(JSON.stringify(r)).not.toContain("verbindt zich");
  });
  it("een klein contract van 3 uur op donderdag maakt alleen van donderdag een werkdag", async () => {
    const thursday = { mon: 0, tue: 0, wed: 0, thu: 3, fri: 0, sat: 0, sun: 0 };
    const r = await load(world([contract("2027-01-01", "2027-06-30", 3)], { profile: { weekly_hours: 3, daily_schedule: thursday }, history: [row("2027-01-01", 3, thursday)], entries: worked([0, 0, 0, 180]) }));
    expect(plan(r, ...WEEK)).toEqual([0, 0, 0, 180, 0, 0, 0]);
    expect(week(r)).toMatchObject({ overMinutes: 0, shortMinutes: 0, status: "ok", contractMinutes: 180 });
    expect(r.month_totals.scheduledMinutes).toBe(4 * 180);
  });
});

describe("alleen weekuren bekend", () => {
  const only = (over: Parameters<typeof world>[1] = {}) => world([contract("2027-01-01", null, 36.5)], { profile: { daily_schedule: null }, history: [row("2027-01-01", 36.5, null)], ...over });
  it("verzint geen werkdagen, toont het weektotaal en beoordeelt alleen de volledige week", async () => {
    const w = only({ entries: [...worked([480, 480, 480, 480, 480]), ...worked([480, 480, 480, 300], 15)] });
    const r = await load(w), s = await saldo(w);
    expect(plan(r, ...WEEK)).toEqual(NULLS);
    expect(week(r)).toMatchObject({ full: { scheduledMinutes: null }, contractMinutes: 2190, overMinutes: 210, shortMinutes: 0, status: "ok" });
    expect(week(r, "2027-02-15")).toMatchObject({ overMinutes: 0, shortMinutes: 450, status: "short" });
    expect(r.month_totals).toMatchObject({ scheduledMinutes: null, overMinutes: 210, shortMinutes: 2190 + 450 });
    expect(r.warnings.find((x) => x.code === "contract-days")?.text).toContain("36u30 per week, zonder uurregeling per dag");
    expect(s).toMatchObject({ balanceMinutes: 210, suspect: [] });
  });
  it("beoordeelt een week met ziekte niet: hoeveel uren wegvallen is niet bekend", async () => {
    const w = only({ entries: worked([480, 480, 480, 480]), absences: [{ absence_type: "sick", starts_on: "2027-02-12", ends_on: "2027-02-12", status: "approved" }] });
    const r = await load(w), s = await saldo(w);
    expect(week(r)).toMatchObject({ overMinutes: null, shortMinutes: null, status: "check", contractMinutes: 2190 });
    expect(contractCodes(r)).toContain("contract-days:check");
    // Het bestaande saldocijfer blijft staan, maar er kan niets op verwerkt worden.
    expect(s.balanceMinutes).toBe(1920 - 4 * 438);
    expect(s.suspect.map((x) => x.code)).toEqual(["contract-balance"]);
  });
  it("gebruikt een onleesbare of niet-kloppende uurregeling niet", async () => {
    for (const schedule of ["volgens arbeidsreglement", "ma-vr 8u-16u"]) expect(plan(await load(world([contract("2027-01-01", null, 36.5, { schedule })], { history: [row("2027-01-01", 36.5, null)] })), ...WEEK)).toEqual(NULLS);
    const fits = await load(world([contract("2027-01-01", null, 36.5, { schedule: "volgens arbeidsreglement" })]));
    expect([plan(fits, "2027-02-11"), contractCodes(fits)]).toEqual([[375], ["contract-schedule:note"]]);
    const clash = await load(world([contract("2027-01-01", null, 36.5, { schedule: "ma-di 8u-16u" })]));
    expect([plan(clash, "2027-02-11"), contractCodes(clash)]).toEqual([[null], ["contract-schedule:check"]]);
  });
});

describe("tegenspraak, onderbreking en handtekeningen", () => {
  it("andere weekuren in het dossier: geen dagcijfers, wel het contractcijfer en een geblokkeerd saldo", async () => {
    const w = world([contract("2027-01-01", null, 20)], { entries: worked([480, 480, 480, 480, 480]) });
    const r = await load(w), s = await saldo(w);
    expect(plan(r, ...WEEK)).toEqual(NULLS);
    expect(week(r)).toMatchObject({ contractMinutes: 1200, overMinutes: null, status: "check" });
    expect(r.warnings.find((x) => x.code === "contract-hours")?.text).toContain("(20u00) komen niet overeen met het rooster in het dossier (36u30)");
    expect(s.balanceMinutes).toBe(210);
    expect(s.suspect.map((x) => x.code)).toEqual(["contract-balance"]);
  });
  it("een latere rij met andere weekuren is geen contractwijziging: het contract geldt, het saldo blijft staan", async () => {
    const w = world([contract("2027-01-01", null, 36.5, { schedule: TEXT })], { history: [row("2027-01-01", 36.5, A), row("2027-02-08", 40, FULL)], entries: worked([480, 480, 480, 480, 480]) });
    expect(plan(await load(w), ...WEEK)).toEqual([480, 480, 480, 375, 375, 0, 0]);
    expect(contractCodes(await load(w))).toContain("contract-hours:check");
    const s = await saldo(w);
    expect([s.balanceMinutes, s.suspect.map((x) => x.code)]).toEqual([0, ["contract-balance"]]);
  });
  it("een niet door beide partijen ondertekend contract geeft alleen een voorlopig rooster", async () => {
    for (const over of [{ status: "draft", employer_signed_at: null, employee_signed_at: null }, { status: "awaiting_signature", employee_signed_at: null }, { status: "signed", employee_signed_at: null }]) {
      const r = await load(world([contract("2027-01-01", null, 20, over)]));
      expect(plan(r, ...WEEK)).toEqual([480, 480, 480, 375, 375, 0, 0]);
      expect(contractCodes(r)).toEqual(["contract-unsigned:check"]);
      expect(r.warnings.find((x) => x.code === "contract-unsigned")?.text).toContain("(20u00 per week) is nog niet door beide partijen ondertekend");
      expect(r.warnings.find((x) => x.code === "contract-unsigned")?.text).toContain("Het dossier rekent met 36u30");
      expect(r).toMatchObject({ provisional: true, sources: [] });
      expect(week(r)).toMatchObject({ contractMinutes: null, status: "check" });
      expect(r.weeks[1]!.days.map((d) => d.labels.some((l) => l.text === "Voorlopig rooster"))).toEqual([true, true, true, true, true, false, false]);
    }
  });
  it("zonder enig contract blijft het dossier zichtbaar, duidelijk als voorlopig", async () => {
    const r = await load(world([]));
    expect(plan(r, "2027-02-08")).toEqual([480]);
    expect([contractCodes(r), r.provisional]).toEqual([["contract-missing:check"], true]);
  });
  it("een onderbreking tussen twee contracten krijgt geen uren; een weekend ertussen vraagt niets", async () => {
    const gap = await load(world([contract("2027-01-01", "2027-02-09", 36.5, { status: "archived" }), contract("2027-02-15", null, 36.5)]));
    expect(plan(gap, ...WEEK)).toEqual([480, 480, null, null, null, 0, 0]);
    expect(gap.warnings.find((x) => x.code === "contract-gap")).toMatchObject({ level: "check", days: WEEK.slice(2, 5) });
    const weekend = world([contract("2027-01-01", "2027-02-12", 36.5, { status: "archived" }), contract("2027-02-15", null, 36.5)], { entries: worked([480, 480, 480, 375, 375]) });
    expect(contractCodes(await load(weekend))).toEqual([]);
    expect(week(await load(weekend))).toMatchObject({ overMinutes: 0, shortMinutes: 0, status: "ok" });
    expect((await saldo(weekend)).suspect).toEqual([]);
  });
  it("wisselt midden in de week van contract met elk zijn eigen uren en dagen", async () => {
    const r = await load(world([contract("2027-01-01", "2027-02-10", 36.5, { status: "archived", schedule: TEXT }), contract("2027-02-11", null, 20, { schedule: "do-vr 8u-18u" })],
      { entries: [...worked([480, 480, 480, 600, 600])], absences: [{ absence_type: "sick", starts_on: "2027-02-18", ends_on: "2027-02-18", status: "approved" }] }));
    expect(plan(r, ...WEEK)).toEqual([480, 480, 480, 600, 600, 0, 0]);
    expect(week(r)).toMatchObject({ overMinutes: 0, contractMinutes: null, status: "ok" });
    expect(week(r, "2027-02-15")).toMatchObject({ contractMinutes: 1200, full: { scheduledMinutes: 1200, coveredMinutes: 600 } });
    expect(r.sources).toHaveLength(2);
  });
  it("overlappende contracten met andere uren of onzekere datums blijven onbekend", async () => {
    const overlap = await load(world([contract("2027-01-01", "2027-02-28", 36.5), contract("2027-02-08", null, 20)]));
    expect([plan(overlap, "2027-02-05", "2027-02-08"), contractCodes(overlap)]).toEqual([[375, null], ["contract-overlap:check"]]);
    const dates = await load(world([contract(null, null, 36.5)]));
    expect([plan(dates, ...WEEK), contractCodes(dates)]).toEqual([[null, null, null, null, null, 0, 0], ["contract-dates:check"]]);
    const open = await load(world([contract("2027-01-01", null, 36.5, { status: "archived" })]));
    expect([plan(open, "2027-02-08"), contractCodes(open)]).toEqual([[null], ["contract-open:check"]]);
  });
  it("na het einde van het laatste contract is er geen rooster meer", async () => {
    const r = await load(world([contract("2027-01-01", "2027-02-12", 36.5)]));
    expect(plan(r, "2027-02-12", "2027-02-15")).toEqual([375, 0]);
    expect(week(r, "2027-02-15").status).toBe("none");
  });
});

describe("verrekende weken en betaalde maanden", () => {
  const holiday = [{ absence_type: "sick", starts_on: "2027-02-11", ends_on: "2027-02-11", status: "approved" }];
  const made = (over: Parameters<typeof world>[1]) => world([contract("2027-01-01", null, 36.5, { schedule: TEXT })], { history: [row("2027-01-01", 36.5, B)], entries: worked([480, 480, 480, 0, 480]), absences: holiday, ...over });
  it("past het saldo aan zolang er niets verrekend is", async () => {
    // Contract zonder donderdag: 2190 - 375 = 1815; gewerkt 1920.
    const s = await saldo(made({}));
    expect([s.balanceMinutes, s.suspect]).toEqual([105, []]);
  });
  it.each([
    ["een afboeking", { adjustments: [{ source_week: "2027-02-08", adjustment_type: "extra", minutes: 60, leave_request_id: null }] }, 210 + 60],
    ["een betaalde maand", { runs: [{ period_month: "2027-02-01", paid_at: "2027-02-23T10:00:00Z" }] }, 210],
  ])("laat na %s het cijfer staan en meldt het verschil", async (_, over, minutes) => {
    const w = made(over), s = await saldo(w);
    expect([s.balanceMinutes, s.suspect.map((x) => x.code)]).toEqual([minutes, ["contract-balance"]]);
    expect(w.db.writes).toEqual([]);
  });
  it("een onbetaalde loonberekening sluit niets af", async () => {
    expect((await saldo(made({ runs: [{ period_month: "2027-02-01", paid_at: null }] }))).suspect).toEqual([]);
  });
  it("een onderaannemer houdt zijn bestaande berekening zonder contractmelding", async () => {
    const w = world([contract("2027-01-01", null, 20, { schedule: TEXT })], { profile: { is_contractor: true }, entries: worked([480, 480, 480, 480, 480]) });
    expect(await loadMonthReport(w.db, ID, "2027-02")).toMatchObject({ kind: "contractor", report: { employee: { id: ID } } });
    expect((await saldo(w)).suspect).toEqual([]);
  });
});

it("PDF toont dezelfde contractbron, weekuren en meldingen als het scherm", async () => {
  const r = await load(world([contract("2027-01-01", null, 36.5)], { profile: { daily_schedule: null }, history: [row("2027-01-01", 36.5, null)] }));
  const pdf = await PDFDocument.create(), fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  const drawn: string[] = [], addPage = pdf.addPage.bind(pdf);
  vi.spyOn(pdf, "addPage").mockImplementation((size) => {
    const page = addPage(size), draw = page.drawText.bind(page);
    page.drawText = (text, options) => { drawn.push(text); draw(text, options); };
    return page;
  });
  addMonthPages(pdf, fonts, r);
  const text = drawn.join(" ");
  for (const part of [r.sources[0]!, "Contract per week", "36,50 u · 36u30", "Dagverdeling niet", "zonder uurregeling per dag", reportLegend(r).find((t) => t.startsWith("Te werken"))!]) expect(text).toContain(part);
});
