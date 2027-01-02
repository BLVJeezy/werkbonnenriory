/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { fakeDb } from "@/test/tikklok-fake-db";
import { brusselsInstants, formOf, resolveChange, resolveSpan, timeChangeSchema } from "./clock-edit";
import { previewTimeChange } from "./clock-edit.server";

const T = "11111111-1111-4111-8111-111111111111", E = "00000001-aaaa-4aaa-8aaa-aaaaaaaaaaaa", X = "00000009-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("Belgische klokuren", () => {
  it("vindt geen, één of twee tijdstippen", () => {
    expect(brusselsInstants("2027-03-28", "02:30")).toEqual([]);
    expect(brusselsInstants("2027-07-01", "08:00")).toEqual(["2027-07-01T06:00:00.000Z"]);
    expect(brusselsInstants("2026-10-25", "02:30")).toEqual(["2026-10-25T00:30:00.000Z", "2026-10-25T01:30:00.000Z"]);
  });
  it("kan binnen het dubbele uur ook kort werken", () => {
    expect(resolveSpan({ day: "2026-10-25", start: "02:50", end: "02:10", nextDay: false, startFold: "summer", endFold: "winter" })).toEqual({ clockIn: "2026-10-25T00:50:00.000Z", clockOut: "2026-10-25T01:10:00.000Z" });
    expect(() => resolveSpan({ day: "2026-10-25", start: "02:50", end: "02:10", nextDay: false, startFold: "winter", endFold: "summer" })).toThrow("niet na");
  });
  it("een geopende registratie geeft ongewijzigd exact hetzelfde terug, ook met seconden en in de wintertijdnacht", () => {
    for (const [i, o] of [["2026-10-24T23:10:12.123456+00:00", "2026-10-25T01:20:59+00:00"], ["2027-01-04T22:00:01+00:00", "2027-01-05T05:30:02+00:00"]] as const) {
      const f = formOf({ clock_in: i, clock_out: o });
      expect(resolveChange(timeChangeSchema.parse({ action: "change", employeeId: E, entry: { id: X, clockIn: i, clockOut: o }, ...f }))).toEqual({ clockIn: i, clockOut: o });
    }
  });
});

describe("gevolgen vooraf", () => {
  const world = (contractor: boolean, entries: [string, string | null][] = []) => {
    const db: any = fakeDb({
      tk_employees: [{ id: E, tenant_id: T, name: "Test", active: true }],
      tk_employee_profiles: [{ employee_id: E, tenant_id: T, is_contractor: contractor, weekly_hours: 40, daily_schedule: null, employment_start_date: "2026-11-30", overtime_calculation_mode: "weekly" }],
      tk_time_entries: entries.map(([clock_in, clock_out], n) => ({ id: n ? `e${n}` : X, tenant_id: T, employee_id: E, clock_in, clock_out })),
    });
    db.rpc = async () => ({ data: { paidMonths: [], savedMonths: ["2026-12"], mailedMonths: [], settledWeeks: [] }, error: null });
    return db;
  };
  const now = new Date("2027-01-02T10:00:00Z");
  const week = (): [string, string][] => [7, 8, 9, 10, 11].map((d) => [`2026-12-${String(d).padStart(2, "0")}T07:00:00Z`, `2026-12-${String(d).padStart(2, "0")}T15:00:00Z`]);
  const row = (p: Awaited<ReturnType<typeof previewTimeChange>>, label: string) => { const f = p.figures.find((x) => x.label === label); return f && [f.before, f.after]; };
  it("rekent week, maand en saldo zoals het maandrooster en schrijft niets", async () => {
    const db = world(false, week());
    const p = await previewTimeChange(db, "admin", timeChangeSchema.parse({ action: "add", employeeId: E, day: "2026-12-12", start: "08:00", end: "09:30" }), now);
    expect(row(p, "Gewerkt op 12/12/2026")).toEqual(["0u00 · 0,00 u", "1u30 · 1,50 u"]);
    expect(row(p, "Week van 07/12/2026: overuren")).toEqual(["0u00 · 0,00 u", "1u30 · 1,50 u"]);
    expect(row(p, "Gewerkt in december 2026")).toEqual(["40u00 · 40,00 u", "41u30 · 41,50 u"]);
    expect(row(p, "Openstaande overuren")).toEqual(["0u00 · 0,00 u", "1u30 · 1,50 u"]);
    expect(p).toMatchObject({ blocker: null, confirm: [] });
    expect(p.notes.join()).toContain("al een loonberekening bewaard");
    expect(db.writes).toEqual([]);
  });
  it("toont bij een onderaannemer de tariefsoorten en nooit overuren", async () => {
    const p = await previewTimeChange(world(true, [["2026-12-14T15:00:00Z", null]]), "admin", timeChangeSchema.parse({ action: "change", employeeId: E, entry: { id: X, clockIn: "2026-12-14T15:00:00Z", clockOut: null }, day: "2026-12-14", start: "16:00", end: "20:00" }), now);
    expect(row(p, "Week van 14/12/2026: daguren")).toEqual(["0u00 · 0,00 u", "2u00 · 2,00 u"]);
    expect(row(p, "Week van 14/12/2026: avond/nacht")).toEqual(["0u00 · 0,00 u", "2u00 · 2,00 u"]);
    expect(JSON.stringify(p)).not.toMatch(/overuren|te weinig/i);
  });
  it("geeft de weigering van de databank door zonder cijfers", async () => {
    const db = world(false); db.rpc = async () => ({ data: null, error: { message: "TKE_OVERLAP" } });
    expect(await previewTimeChange(db, "admin", timeChangeSchema.parse({ action: "add", employeeId: E, day: "2026-12-12", start: "08:00", end: "09:30" }), now)).toMatchObject({ blocker: expect.stringContaining("overlapt"), figures: [] });
  });
});
