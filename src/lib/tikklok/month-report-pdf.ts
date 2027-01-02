import { rgb, type PDFDocument, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { clockTime, dayShort, type ReportWarning } from "./clock-checks";
import { clockAndDecimal, contractorLegend, registeredNote, WORK_PARTS, type ContractorDay, type ContractorMonth, type WorkSplit } from "./contractor-month";
import { ABSENCE_LABEL, hoursBoth, hoursDecimal, hoursMinutes, monthTitle, reportLegend, warningLine, WEEK_STATUS_LABEL, type MonthReport, type ReportDay, type ReportWeek, type WeekStatus } from "./month-report";

type Fonts = { regular: PDFFont; bold: PDFFont };
const A4 = [841.89, 595.28] as const;
const M = 26;
const ink = rgb(0.1, 0.1, 0.12), muted = rgb(0.4, 0.4, 0.44), orange = rgb(0.95, 0.35, 0.08), line = rgb(0.72, 0.72, 0.75), soft = rgb(0.94, 0.94, 0.95);
const FILL: Record<WeekStatus, RGB> = { ok: rgb(0.87, 0.96, 0.89), short: rgb(0.99, 0.88, 0.87), check: rgb(1, 0.93, 0.78), running: soft, upcoming: soft, none: soft };
const TEXT: Record<WeekStatus, RGB> = { ok: rgb(0.05, 0.38, 0.16), short: rgb(0.65, 0.08, 0.08), check: rgb(0.52, 0.28, 0), running: ink, upcoming: muted, none: muted };
const ABSENCE = rgb(0.1, 0.3, 0.55);
const DAYS = ["Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag", "Zaterdag", "Zondag"];

/** Alleen tekens die het standaardlettertype kent. */
const clean = (font: PDFFont, value: string) => {
  const known = new Set(font.getCharacterSet());
  return [...value.normalize("NFC")].map((c) => (known.has(c.codePointAt(0) ?? 0) ? c : [...c.normalize("NFD")].filter((x) => known.has(x.codePointAt(0) ?? 0)).join("") || "?")).join("");
};
export function wrapPdf(font: PDFFont, value: string, size: number, width: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of clean(font, value).split(" ")) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) { current = next; continue; }
    if (current) lines.push(current);
    current = word;
    while (font.widthOfTextAtSize(current, size) > width && current.length > 1) {
      let n = current.length - 1;
      while (n > 1 && font.widthOfTextAtSize(current.slice(0, n), size) > width) n--;
      lines.push(current.slice(0, n));
      current = current.slice(n);
    }
  }
  if (current) lines.push(current);
  return lines;
}

type Cell = { text: string; value?: string; bold?: boolean; color?: RGB }[];
const pair = (text: string, minutes: number | null, color?: RGB): Cell[number] => ({ text, value: minutes == null ? "-" : hoursBoth(minutes), ...(color ? { color } : {}) });

const dayHead = (day: Pick<ReportDay, "date" | "inMonth" | "timing">) => `${Number(day.date.slice(8))}${day.inMonth ? "" : `/${day.date.slice(5, 7)}`}${day.timing === "today" ? " (vandaag)" : ""}`;
function dayCell(day: ReportDay, weekly: boolean): Cell {
  const head = { text: dayHead(day), bold: true };
  const rows: Cell = [head, pair("Te werken", day.scheduledMinutes), pair("Gewerkt", day.timing === "future" && !day.workedMinutes ? null : day.workedMinutes)];
  if (day.overMinutes) rows.push(pair(weekly ? "Dag meer" : "Overuren", day.overMinutes, weekly ? muted : TEXT.ok));
  if (day.shortMinutes) rows.push(pair(weekly ? "Dag minder" : "Te weinig", day.shortMinutes, weekly ? muted : TEXT.short));
  if (day.coveredMinutes) rows.push(pair("Gedekt", day.coveredMinutes));
  for (const label of day.labels) rows.push({ text: label.text, bold: label.tone !== "muted", color: label.tone === "absence" ? ABSENCE : label.tone === "muted" ? muted : TEXT.check });
  if (day.workingSince) rows.push({ text: `Nu aan het werk sinds ${clockTime(day.workingSince)}`, color: ink });
  return rows;
}
function weekCell(week: ReportWeek): Cell {
  const color = TEXT[week.status];
  const rows: Cell = [{ text: `Week ${week.isoWeek} (${week.isoYear})`, bold: true }, { text: WEEK_STATUS_LABEL[week.status], bold: true, color }];
  if (week.partial) rows.push({ text: "Volledige week ma-zo:", color: muted });
  rows.push(week.full.scheduledMinutes == null && week.contractMinutes != null ? pair("Contract per week", week.contractMinutes) : pair("Te werken", week.full.scheduledMinutes), pair("Gewerkt", week.full.workedMinutes));
  if (week.full.coveredMinutes) rows.push(pair("Gedekt", week.full.coveredMinutes));
  rows.push(pair(week.historical ? "Historische overuren" : "Overuren", week.overMinutes), pair(week.historical ? "Historisch te weinig" : "Te weinig", week.shortMinutes));
  if (week.partial) rows.push({ text: `Deze maand: ${hoursBoth(week.inMonth.workedMinutes)} gewerkt`, color: muted });
  if (week.extraMinutes) rows.push(pair("Toegevoegd", week.extraMinutes));
  if (week.recoveredMinutes) rows.push(pair("Teruggenomen", week.recoveredMinutes));
  if (week.paidMinutes) rows.push(pair("Uitbetaald", week.paidMinutes));
  if (week.explained) rows.push({ text: "Tekort verklaard", color: muted });
  return rows;
}

type Intro = { lines: string[]; size: number; lead: number; bold?: boolean; color?: RGB; after?: number };
type SheetCell = { rows: Cell; fill: RGB | null; dim: boolean };
/** Alles wat op het blad komt, al uitgerekend; `cells` zijn telkens zeven dagen en het weektotaal. */
type Sheet = {
  month: string; who: string; subtitle: string; boxes: [string, string][]; intro: Intro[]; weeks: SheetCell[][];
  warnings: Pick<ReportWarning, "level" | "days" | "text">[]; notes: string[];
};
const WIDTH = A4[0] - 2 * M;
const both = (minutes: number | null) => (minutes == null ? "-" : hoursBoth(minutes));
const provisionalIntro = (checks: number, text: string): Intro[] => (checks ? [{ lines: [`Let op: ${checks} ${checks === 1 ? "melding" : "meldingen"} na te kijken, zie onderaan. ${text}`], size: 8, lead: 12, bold: true, color: TEXT.short }] : []);

/** Het maandrooster van een werknemer. Cijfers komen ongewijzigd uit het rapport. */
export function addMonthPages(pdf: PDFDocument, fonts: Fonts, report: MonthReport, brand = "RIORY"): void {
  const weekly = report.mode === "weekly", t = report.month_totals;
  const needsCheck = (day: ReportDay) => day.warningIds.some((id) => report.warnings.find((v) => v.id === id)?.level === "check");
  drawSheet(pdf, fonts, {
    month: report.month, who: report.employee.name, warnings: report.warnings,
    subtitle: `${weekly ? "Overuren en tekort tellen per week, van maandag tot zondag" : report.sources.length ? "Uren volgens het ondertekende contract, overuren tellen per week" : report.personalSchedule ? "Persoonlijk dagrooster, overuren tellen per week" : "Weekuren gelijk verdeeld over maandag tot vrijdag"} | opgemaakt op ${dayShort(report.today)} om ${clockTime(report.generatedAt)}`,
    boxes: [
      ["Te werken", both(t.scheduledMinutes)], ["Gewerkt", hoursBoth(t.workedMinutes)],
      ["Gedekte afwezigheid", hoursBoth(t.coveredMinutes)], ["Overuren deze maand", both(t.overMinutes)],
      ["Te weinig deze maand", both(t.shortMinutes)], ["Openstaande overuren nu", both(report.balance?.balanceMinutes ?? null)],
    ],
    intro: [
      ...(t.coveredByKind.length ? [{ lines: [`Waarvan ${t.coveredByKind.map((k) => `${ABSENCE_LABEL[k.kind].toLowerCase()} ${hoursBoth(k.minutes)}`).join(", ")}`], size: 7, lead: 10, color: muted }] : []),
      ...(t.excludedWeeks.length ? [{ lines: [`Nog niet meegeteld in overuren en tekort: week ${t.excludedWeeks.join(", ")}, omdat daar nog iets open staat.`], size: 7, lead: 10, color: muted }] : []),
      ...report.sources.map((source) => ({ lines: wrapPdf(fonts.regular, source, 7.5, WIDTH), size: 7.5, lead: 9.5 })),
      ...(report.historicalNote ? [{ lines: wrapPdf(fonts.bold, report.historicalNote, 7.5, WIDTH), size: 7.5, lead: 9.5, bold: true, after: 2 }] : []),
      ...provisionalIntro(report.warnings.filter((w) => w.level === "check").length, "Totalen en saldo zijn voorlopig."),
    ],
    weeks: report.weeks.map((week) => [
      ...week.days.map((day) => ({ rows: dayCell(day, weekly), fill: needsCheck(day) ? FILL.check : day.inMonth ? null : soft, dim: !day.inMonth })),
      { rows: weekCell(week), fill: FILL[week.status], dim: false },
    ]),
    notes: [...report.weeks.flatMap((week) => week.notes.map((note) => `Week ${week.isoWeek}: ${note}`)), ...reportLegend(report)],
  }, brand);
}

const workRows = (w: WorkSplit): Cell => [
  { text: "Uren en minuten", value: hoursMinutes(w.worked) }, { text: "Decimale uren", value: hoursDecimal(w.worked) },
  ...(w.worked ? [{ text: "Tariefsoort:", color: muted }] : []),
  ...WORK_PARTS.filter(([, key]) => w[key]).map(([text, key]) => ({ text, value: clockAndDecimal(w[key]), color: key === "day" ? ink : ABSENCE })),
  ...(w.oldHoliday ? [{ text: "op feestdag", value: clockAndDecimal(w.oldHoliday), color: muted }] : []),
];
function contractorDayCell(day: ContractorDay): Cell {
  return [
    { text: dayHead(day), bold: true },
    ...(day.worked ? [{ text: "Effectief gewerkt", bold: true }, ...workRows(day)] : day.timing !== "future" && !day.workingSince ? [{ text: day.check ? "Nog geen getelde uren" : "Niet gewerkt", color: muted }] : []),
    ...day.holidays.map((text) => ({ text, bold: true, color: ABSENCE })),
    ...(day.workingSince ? [{ text: `Nu aan het werk sinds ${clockTime(day.workingSince)}`, color: ink }] : []),
    ...(day.check ? [{ text: "Na te kijken", bold: true, color: TEXT.check }] : []),
  ];
}

/** Het maandrooster van een onderaannemer: alleen effectief gewerkte uren, op hetzelfde blad. */
export function addContractorPages(pdf: PDFDocument, fonts: Fonts, report: ContractorMonth, brand = "RIORY"): void {
  const t = report.totals, note = registeredNote(report);
  drawSheet(pdf, fonts, {
    month: report.month, who: report.employee.name, warnings: report.warnings,
    subtitle: `Onderaannemer: effectief gewerkte uren per kalenderdag | opgemaakt op ${dayShort(report.today)} om ${clockTime(report.generatedAt)}`,
    boxes: [
      ["Effectief gewerkt: uren en minuten", hoursMinutes(t.worked)], ["Effectief gewerkt: decimale uren", hoursDecimal(t.worked)],
      ...WORK_PARTS.map(([label, key]): [string, string] => [`Tariefsoort ${label.toLowerCase()}`, clockAndDecimal(t[key])]),
      ...(t.oldHoliday ? [["Waarvan op een feestdag", clockAndDecimal(t.oldHoliday)] as [string, string]] : []),
    ],
    intro: [
      ...(note ? [{ lines: wrapPdf(fonts.regular, note, 7.5, WIDTH), size: 7.5, lead: 9.5, after: 2 }] : []),
      ...(report.provisional ? provisionalIntro(report.warnings.length, "Totalen zijn voorlopig.") : []),
    ],
    weeks: report.weeks.map((week) => [
      ...week.days.map((day) => ({ rows: contractorDayCell(day), fill: day.check ? FILL.check : day.inMonth ? null : soft, dim: !day.inMonth })),
      { rows: [
        { text: `Week ${week.isoWeek} (${week.isoYear})`, bold: true }, ...(week.check ? [{ text: "Na te kijken", bold: true, color: TEXT.check }] : []),
        { text: week.partial ? "Gewerkt, volledige week ma-zo" : "Effectief gewerkt", bold: true }, ...workRows(week.full),
        ...(week.full.worked !== week.inMonth.worked ? [{ text: "Waarvan in deze maand", bold: true }, ...workRows(week.inMonth)] : []),
      ], fill: week.check ? FILL.check : soft, dim: false },
    ]),
    notes: contractorLegend(report.month),
  }, brand);
}

/** Tekent een maandblad liggend op A4, op zoveel pagina's als nodig. */
function drawSheet(pdf: PDFDocument, { regular, bold }: Fonts, sheet: Sheet, brand: string): void {
  const dayW = (WIDTH - 128) / 7, weekW = 128;
  const SIZE = 6.6, LEAD = 8.4;
  let page: PDFPage = pdf.addPage([...A4]);
  let y = 0;
  const put = (text: string, x: number, at: number, size: number, font = regular, color: RGB = ink) => page.drawText(clean(font, text), { x, y: at, size, font, color });
  const header = (more: boolean) => {
    y = A4[1] - M - 14;
    put(brand, M, y, 16, bold, orange);
    put(`Uittreksel ${monthTitle(sheet.month)}${more ? " (vervolg)" : ""}`, M + 78, y, 14, bold);
    const who = clean(bold, sheet.who);
    put(who, A4[0] - M - bold.widthOfTextAtSize(who, 12), y, 12, bold);
    y -= 14;
    put(sheet.subtitle, M, y, 7.5, regular, muted);
    y -= 7;
    page.drawLine({ start: { x: M, y }, end: { x: A4[0] - M, y }, thickness: 1, color: orange });
    y -= 12;
  };
  const gridHead = () => {
    page.drawRectangle({ x: M, y: y - 4, width: WIDTH, height: 13, color: soft });
    DAYS.forEach((d, i) => put(d, M + i * dayW + 3, y, 7.5, bold));
    put("Weektotaal", M + 7 * dayW + 3, y, 7.5, bold);
    y -= 4;
  };
  header(false);

  const boxW = WIDTH / sheet.boxes.length;
  sheet.boxes.forEach(([label, value], i) => { put(label, M + i * boxW, y - 2, 7, regular, muted); put(value, M + i * boxW, y - 14, 10, bold); });
  y -= 24;
  for (const part of sheet.intro) {
    for (const text of part.lines) { put(text, M, y, part.size, part.bold ? bold : regular, part.color); y -= part.lead; }
    y -= part.after ?? 0;
  }
  y -= 4;
  gridHead();

  for (const week of sheet.weeks) {
    const cells = week.map(({ rows }, i) => {
      const w = (i === 7 ? weekW : dayW) - 6;
      return rows.flatMap((row) => {
        const font = row.bold ? bold : regular;
        if (row.value != null) return [{ ...row, lines: [clean(font, row.text)] }];
        return wrapPdf(font, row.text, SIZE, w).map((text) => ({ ...row, text, lines: [text] }));
      });
    });
    const height = Math.max(...cells.map((c) => c.length)) * LEAD + 5;
    if (y - height < M) { page = pdf.addPage([...A4]); header(true); gridHead(); }
    cells.forEach((cell, i) => {
      const x = M + i * dayW, w = i === 7 ? weekW : dayW, { fill = null, dim = false } = week[i] ?? {};
      page.drawRectangle({ x, y: y - height, width: w, height, borderColor: line, borderWidth: 0.5, ...(fill ? { color: fill } : {}) });
      cell.forEach((row, n) => {
        const at = y - 8 - n * LEAD, font = row.bold ? bold : regular, color = row.color ?? (dim ? muted : ink);
        put(row.text, x + 3, at, SIZE, font, color);
        if (row.value != null) { const v = clean(regular, row.value); put(v, x + w - 3 - regular.widthOfTextAtSize(v, SIZE), at, SIZE, regular, color); }
      });
    });
    y -= height;
  }

  const paragraph = (text: string, size: number, font: PDFFont, color: RGB) => {
    for (const part of wrapPdf(font, text, size, WIDTH)) {
      if (y < M + 12) { page = pdf.addPage([...A4]); header(true); }
      put(part, M, y, size, font, color);
      y -= size + 3;
    }
  };
  y -= 14;
  if (sheet.warnings.length) {
    if (y < M + 40) { page = pdf.addPage([...A4]); header(true); }
    paragraph("Meldingen", 10, bold, ink);
    for (const w of sheet.warnings) paragraph(`${w.level === "check" ? "NA TE KIJKEN" : "Ter info"}: ${warningLine(w)}`, 8, regular, w.level === "check" ? TEXT.short : ink);
    y -= 4;
  }
  for (const text of sheet.notes) paragraph(text, 7.5, regular, muted);
}
