import { PDFDocument, StandardFonts } from "pdf-lib";
import { getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import { brusselsInstant } from "@/lib/employee-portal";
import type { ClockEntry } from "./clock-checks";
import { buildContractorMonth, clockAndDecimal, contractorLegend, registeredNote, type ContractorMonth } from "./contractor-month";
import { addContractorPages } from "./month-report-pdf";
import { buildTimesheetPdf } from "./monthly-reports.server";
import { splitContractorMinutes, splitWorkedMinutes } from "./special-hours";

// Verzonnen onderaannemer; tijden zijn Belgische klokuren.
let n = 0;
const shift = (day: string, from: string, to: string | null, endDay = day): ClockEntry => ({ id: `c${++n}`, clock_in: brusselsInstant(day, from), clock_out: to ? brusselsInstant(endDay, to) : null });
const build = (month: string, entries: ClockEntry[], now = "2027-06-15T10:00:00Z") => buildContractorMonth({ now, month, employee: { id: "c", name: "Test Aannemer" }, entries });
const day = (r: ContractorMonth, date: string) => r.weeks.flatMap((w) => w.days).find((d) => d.date === date)!;
const closes = (r: ContractorMonth) => {
  for (const s of [r.totals, ...r.weeks.flatMap((w) => [w.full, w.inMonth, ...w.days])]) expect(s.day + s.evening + s.weekend + s.holiday).toBe(s.worked);
};

describe("maandrooster van een onderaannemer", () => {
  it("toont dezelfde tijd in uren en minuten en in decimale uren", () => {
    const r = build("2027-02", [shift("2027-02-02", "08:00", "15:30")]);
    expect(clockAndDecimal(day(r, "2027-02-02").worked)).toBe("7u30 · 7,50 u");
    // Drie keer 20 minuten is 1,00 uur, niet 3 × 0,33.
    expect(clockAndDecimal(build("2027-02", [2, 3, 4].map((d) => shift(`2027-02-0${d}`, "08:00", "08:20"))).totals.worked)).toBe("1u00 · 1,00 u");
  });
  it("splitst dag, nacht en weekend, zonder iets dubbel te tellen", () => {
    const r = build("2027-02", [shift("2027-02-02", "14:00", "22:00"), shift("2027-02-06", "08:00", "20:00"), shift("2027-02-04", "18:00", "19:00")]);
    expect(day(r, "2027-02-02")).toMatchObject({ worked: 480, day: 240, evening: 240, weekend: 0 });
    expect(day(r, "2027-02-06")).toMatchObject({ worked: 720, day: 0, evening: 0, weekend: 720 });
    expect(r.totals).toMatchObject({ worked: 1260, day: 240, evening: 300, weekend: 720, holiday: 0 });
    closes(r);
  });
  it("houdt een feestdag van vóór 2 januari 2027 in de indeling van toen", () => {
    const r = build("2026-12", [shift("2026-12-25", "16:00", "20:00")]);
    expect(day(r, "2026-12-25")).toMatchObject({ worked: 240, day: 120, evening: 120, holiday: 0, oldHoliday: 240, holidays: ["Feestdag: Kerstmis"] });
    expect(r.totals).toMatchObject({ worked: 240, holiday: 0, oldHoliday: 240 });
    expect(day(r, "2027-01-01")).toMatchObject({ worked: 0, holiday: 0, oldHoliday: 0, holidays: ["Feestdag: Nieuwjaar"] });
    closes(r);
  });
  it("verdeelt werk over middernacht, het weekend en de maandgrens over de juiste dagen", () => {
    // Vrijdag 29 op zaterdag 30 januari en zondag 31 januari op maandag 1 februari.
    const entries = [shift("2027-01-29", "22:00", "06:00", "2027-01-30"), shift("2027-01-31", "22:00", "02:00", "2027-02-01")];
    const jan = build("2027-01", entries), feb = build("2027-02", entries);
    expect(day(jan, "2027-01-29")).toMatchObject({ evening: 120, weekend: 0 });
    expect(day(jan, "2027-01-30")).toMatchObject({ evening: 0, weekend: 360 });
    expect(jan.totals).toMatchObject({ worked: 600, evening: 120, weekend: 480 });
    // Maandag na middernacht is geen weekend meer, wel nacht.
    expect(feb.totals).toMatchObject({ worked: 120, day: 0, evening: 120, weekend: 0 });
    expect(jan.weeks.at(-1)!.full.worked).toBe(600);
    expect(jan.registered).toMatchObject({ worked: 720, carriedOut: 120, carriedIn: 0 });
    expect(registeredNote(jan)).toContain("2u00 na het einde van de maand");
    expect(feb.registered).toMatchObject({ worked: 0, carriedIn: 120 });
    for (const r of [jan, feb]) { closes(r); expect(r.registered.worked).toBe(r.totals.worked - r.registered.carriedIn + r.registered.carriedOut + r.registered.double); }
    // Een gedeelde week toont de volledige week en apart het deel van de maand.
    expect(build("2026-12", [shift("2026-12-31", "08:00", "10:00"), shift("2027-01-02", "08:00", "09:00")]).weeks.at(-1)).toMatchObject({ partial: true, full: { worked: 180 }, inMonth: { worked: 120 } });
  });
  it("telt bij onderaannemers weekdagen van 0u tot 6u als nacht, vanaf 2 januari 2027", () => {
    const parts = (from: string, a: string, b: string, to = from) => { const e = shift(from, a, b, to), s = splitContractorMinutes(e.clock_in, e.clock_out), old = splitWorkedMinutes(e.clock_in, e.clock_out); return [s.dayMinutes, s.specialMinutes, old.dayMinutes, old.specialMinutes]; };
    // Ma 23u–di 7u: zes uur na middernacht erbij; de telling van werknemers blijft zoals ze was.
    expect(parts("2027-01-04", "23:00", "07:00", "2027-01-05")).toEqual([60, 420, 420, 60]);
    // Vrijdag op zaterdag en zondag op maandag: het weekend blijft weekend, maandag vanaf 0u is nacht.
    expect(parts("2027-01-08", "23:00", "07:00", "2027-01-09")).toEqual([0, 480, 0, 480]);
    expect(parts("2027-01-10", "23:00", "07:00", "2027-01-11")).toEqual([60, 420, 420, 60]);
    expect([parts("2027-01-05", "05:59", "06:01"), parts("2027-01-05", "17:59", "18:01")]).toEqual([[1, 1, 2, 0], [1, 1, 1, 1]]);
    // Vóór de beslissing: niets herrekend, ook niet op vrijdag 1 januari zelf.
    expect([parts("2026-12-31", "23:00", "07:00", "2027-01-01"), parts("2026-12-14", "00:00", "08:00")]).toEqual([[420, 60, 420, 60], [480, 0, 480, 0]]);
  });
  it("toont de nacht per kalenderdag en een feestdag nooit dubbel", () => {
    // Paasmaandag 29 maart 2027, daags na de overgang naar zomeruur: zondag 22u tot maandag 7u.
    const r = build("2027-03", [shift("2027-03-28", "22:00", "07:00", "2027-03-29"), shift("2027-03-30", "23:00", "07:00", "2027-03-31")]);
    expect(day(r, "2027-03-28")).toMatchObject({ worked: 120, weekend: 120, holiday: 0 });
    expect(day(r, "2027-03-29")).toMatchObject({ worked: 420, day: 0, evening: 0, holiday: 420, holidays: ["Feestdag: Paasmaandag"] });
    expect(day(r, "2027-03-31")).toMatchObject({ worked: 420, day: 60, evening: 360, holiday: 0 });
    expect(r.totals).toMatchObject({ worked: 1020, day: 60, evening: 420, weekend: 120, holiday: 420 });
    expect(r.registered).toMatchObject({ worked: 1020, special: 960 });
    expect(registeredNote(r)).toBeNull();
    closes(r);
  });
  it("telt op een wettelijke feestdag alleen gewerkte minuten, één keer, aan het hogere tarief", () => {
    const parts = (from: string, a: string, b: string, to = from) => { const e = shift(from, a, b, to), s = splitContractorMinutes(e.clock_in, e.clock_out), old = splitWorkedMinutes(e.clock_in, e.clock_out); return [s.dayMinutes, s.specialMinutes, s.holidayMinutes, old.dayMinutes, old.specialMinutes]; };
    // Woensdag 21 juli overdag: acht uur aan het hogere tarief; bij werknemers blijft het dagwerk.
    expect(parts("2027-07-21", "08:00", "16:00")).toEqual([0, 480, 480, 480, 0]);
    // Overlap met de nacht (donderdag 11 november) en met het weekend (zaterdag Kerstmis): geen stapeling.
    expect([parts("2027-11-11", "16:00", "20:00"), parts("2027-12-25", "20:00", "23:00")]).toEqual([[0, 240, 240, 120, 120], [0, 180, 180, 0, 180]]);
    // Over middernacht: 2u nacht, 8u feestdag; en na de feestdag 6u nacht en 1u dag.
    expect([parts("2027-07-20", "22:00", "08:00", "2027-07-21"), parts("2027-07-21", "22:00", "07:00", "2027-07-22")]).toEqual([[0, 600, 480, 480, 120], [60, 480, 120, 420, 120]]);
    // Vrijdag 1 januari 2027 ligt vóór de regel; een jaar later geldt ze wel.
    expect([parts("2027-01-01", "08:00", "12:00"), parts("2028-01-01", "08:00", "12:00")]).toEqual([[240, 0, 0, 240, 0], [0, 240, 240, 0, 240]]);
    // Een vrije feestdag is nul; een ingevulde vervangingsdag is enkel informatie en blijft een gewone dag.
    const r = buildContractorMonth({ now: "2027-12-15T10:00:00Z", month: "2027-07", employee: { id: "c", name: "Test Aannemer" }, entries: [shift("2027-07-22", "08:00", "12:00")], holidayParameters: [{ holidayDate: "2027-07-21", replacementDate: "2027-07-22" }] });
    expect(day(r, "2027-07-21")).toMatchObject({ worked: 0, holiday: 0 });
    expect(day(r, "2027-07-22")).toMatchObject({ worked: 240, day: 240, holiday: 0, holidays: ["Vervangingsdag voor Nationale feestdag (21/07/2027)"] });
    expect(r.totals).toMatchObject({ worked: 240, day: 240, holiday: 0 });
  });
  it("verdeelt feestdagwerk over de maandgrens en over het winteruur", () => {
    // Zondag 31 oktober 1u (winteruur, dag van 25 uur) tot maandag 1 november 1u.
    const entries = [shift("2027-10-31", "01:00", "01:00", "2027-11-01")], now = "2027-12-15T10:00:00Z";
    const oct = build("2027-10", entries, now), nov = build("2027-11", entries, now);
    expect(oct.totals).toMatchObject({ worked: 1440, weekend: 1440, holiday: 0 });
    expect(nov.totals).toMatchObject({ worked: 60, day: 0, evening: 0, holiday: 60 });
    for (const r of [oct, nov]) closes(r);
  });
  it("volgt zomer- en winteruur", () => {
    const spring = build("2027-03", [shift("2027-03-27", "22:00", "06:00", "2027-03-28")]), autumn = build("2027-10", [shift("2027-10-30", "22:00", "06:00", "2027-10-31")], "2027-12-01T00:00:00Z");
    expect([spring.totals.worked, autumn.totals.worked]).toEqual([7 * 60, 9 * 60]);
    expect([day(spring, "2027-03-28").weekend, day(autumn, "2027-10-31").weekend]).toEqual([300, 420]);
  });
  it("telt dubbele tijd één keer, waarschuwt en legt het verschil met de bestaande telling uit", () => {
    const r = build("2027-02", [shift("2027-02-02", "08:00", "16:00"), shift("2027-02-02", "14:00", "19:00")]);
    expect(day(r, "2027-02-02")).toMatchObject({ worked: 660, day: 600, evening: 60, check: true });
    expect(r.warnings.map((w) => w.code)).toEqual(["overlap"]);
    expect(r.registered).toMatchObject({ worked: 780, special: 60, double: 120 });
    expect(registeredNote(r)).toContain("2u00 dubbele tijd telt daar twee keer");
    expect(r.provisional).toBe(true);
  });
  it("verzint geen eindtijd bij een vergeten uittik en rekent opnieuw zodra die verbeterd is", () => {
    const open = shift("2027-02-02", "08:00", null);
    const before = build("2027-02", [open]);
    expect(day(before, "2027-02-02")).toMatchObject({ worked: 0, check: true });
    expect(before.warnings[0]?.text).toContain("Niet uitgetikt");
    const after = build("2027-02", [{ ...open, clock_out: brusselsInstant("2027-02-02", "16:15") }]);
    expect(after).toMatchObject({ provisional: false, totals: { worked: 495 } });
    expect(registeredNote(after)).toBeNull();
    // Wie nu aan het werk is, krijgt geen foutmelding en nog geen uren.
    expect(day(build("2027-02", [open], "2027-02-02T10:00:00Z"), "2027-02-02")).toMatchObject({ worked: 0, check: false, workingSince: open.clock_in });
  });
  it("geeft zonder fouten en maandgrens exact de dag- en nacht/weekenduren van het uittreksel, ook met seconden", () => {
    const entries = Array.from({ length: 28 }, (_, i): ClockEntry => {
      const start = Date.parse(brusselsInstant(`2027-02-${String(i + 1).padStart(2, "0")}`, "07:00")) + i * 345_678;
      return { id: `s${i}`, clock_in: new Date(start).toISOString(), clock_out: new Date(start + 11 * 3_600_000 + i * 98_765).toISOString() };
    });
    const r = build("2027-02", entries), old = entries.map((e) => splitContractorMinutes(e.clock_in, e.clock_out));
    expect(r.totals.worked).toBe(old.reduce((t, s) => t + s.totalMinutes!, 0));
    expect(r.totals.evening + r.totals.weekend).toBe(old.reduce((t, s) => t + s.specialMinutes!, 0));
    expect(registeredNote(r)).toBeNull();
  });
  it("de verzonden urenstaat telt feestdagwerk bij het hogere tarief en benoemt het apart", async () => {
    const entries = [shift("2027-07-20", "22:00", "08:00", "2027-07-21")];
    const { bytes } = await buildTimesheetPdf({ employeeName: "Test Aannemer", reportMonth: new Date("2027-07-01T00:00:00Z"), entries, splitSpecialHours: true, contractorReport: build("2027-07", entries, "2027-08-02T10:00:00Z") });
    const doc = await getDocumentProxy(bytes);
    const text = (await (await doc.getPage(doc.numPages)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ");
    expect(text).toMatch(/18u\): 0u 00m.*Hoger tarief: nacht \(18u tot 6u\), weekend of feestdag: 10u 00m.*Waarvan gewerkt op een feestdag: 8u 00m/);
  });
  it("de PDF toont dezelfde cijfers en geen te werken uren, overuren of tekort", async () => {
    const r = build("2026-12", [shift("2026-12-25", "16:00", "20:00"), shift("2026-12-05", "08:00", "15:30"), shift("2026-12-08", "08:00", null)]);
    const pdf = await PDFDocument.create();
    addContractorPages(pdf, { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) }, r);
    const doc = await getDocumentProxy(await pdf.save());
    let text = "";
    for (let p = 1; p <= doc.numPages; p++) text += (await (await doc.getPage(p)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ") + " ";
    for (const part of ["11u30", "11,50 u", "Uren en minuten", "Decimale uren", "7u30 · 7,50 u", "Nachturen", "Weekend", "Feestdag: Kerstmis", "Niet uitgetikt"]) expect(text).toContain(part);
    expect(text).toMatch(/op feestdag\s+4u00 · 4,00 u/);
    for (const source of [text, contractorLegend("2026-12").join(" "), contractorLegend("2027-01").join(" ")]) expect(source).not.toMatch(/te werken|overuren|te weinig|gedekt|verlof|contract/i);
  });
});
