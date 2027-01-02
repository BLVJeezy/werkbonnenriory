import { rgb, type PDFDocument, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { clockTime, dayShort } from "./clock-checks";
import { ABSENCE_LABEL, hoursBoth, monthTitle, reportLegend, warningLine, WEEK_STATUS_LABEL, type MonthReport, type ReportDay, type ReportWeek, type WeekStatus } from "./month-report";

type Fonts = { regular: PDFFont; bold: PDFFont };
const A4 = [841.89, 595.28] as const;
const M = 26;
const ink = rgb(0.1, 0.1, 0.12), muted = rgb(0.4, 0.4, 0.44), orange = rgb(0.95, 0.35, 0.08), line = rgb(0.72, 0.72, 0.75), soft = rgb(0.94, 0.94, 0.95);
const FILL: Record<WeekStatus, RGB> = { ok: rgb(0.87, 0.96, 0.89), short: rgb(0.99, 0.88, 0.87), check: rgb(1, 0.93, 0.78), running: soft, upcoming: soft, none: soft };
const TEXT: Record<WeekStatus, RGB> = { ok: rgb(0.05, 0.38, 0.16), short: rgb(0.65, 0.08, 0.08), check: rgb(0.52, 0.28, 0), running: ink, upcoming: muted, none: muted };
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

function dayCell(day: ReportDay, weekly: boolean): Cell {
  const head = { text: `${Number(day.date.slice(8))}${day.inMonth ? "" : `/${day.date.slice(5, 7)}`}${day.timing === "today" ? " (vandaag)" : ""}`, bold: true };
  const rows: Cell = [head, pair("Te werken", day.scheduledMinutes), pair("Gewerkt", day.timing === "future" && !day.workedMinutes ? null : day.workedMinutes)];
  if (day.overMinutes) rows.push(pair(weekly ? "Dag meer" : "Overuren", day.overMinutes, weekly ? muted : TEXT.ok));
  if (day.shortMinutes) rows.push(pair(weekly ? "Dag minder" : "Te weinig", day.shortMinutes, weekly ? muted : TEXT.short));
  if (day.coveredMinutes) rows.push(pair("Gedekt", day.coveredMinutes));
  for (const label of day.labels) rows.push({ text: label.text, bold: label.tone !== "muted", color: label.tone === "absence" ? rgb(0.1, 0.3, 0.55) : label.tone === "muted" ? muted : TEXT.check });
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

/** Tekent het maandrooster liggend op A4, op zoveel pagina's als nodig. Cijfers komen ongewijzigd uit het rapport. */
export function addMonthPages(pdf: PDFDocument, fonts: Fonts, report: MonthReport, brand = "RIORY"): void {
  const { regular, bold } = fonts;
  const weekly = report.mode === "weekly";
  const width = A4[0] - 2 * M, dayW = (width - 128) / 7, weekW = 128;
  const SIZE = 6.6, LEAD = 8.4;
  let page: PDFPage = pdf.addPage([...A4]);
  let y = 0;
  const put = (text: string, x: number, at: number, size: number, font = regular, color: RGB = ink) => page.drawText(clean(font, text), { x, y: at, size, font, color });
  const header = (more: boolean) => {
    y = A4[1] - M - 14;
    put(brand, M, y, 16, bold, orange);
    put(`Uittreksel ${monthTitle(report.month)}${more ? " (vervolg)" : ""}`, M + 78, y, 14, bold);
    const who = clean(bold, report.employee.name);
    put(who, A4[0] - M - bold.widthOfTextAtSize(who, 12), y, 12, bold);
    y -= 14;
    put(`${weekly ? "Overuren en tekort tellen per week, van maandag tot zondag" : report.sources.length ? "Uren volgens het ondertekende contract, overuren tellen per week" : report.personalSchedule ? "Persoonlijk dagrooster, overuren tellen per week" : "Weekuren gelijk verdeeld over maandag tot vrijdag"} | opgemaakt op ${dayShort(report.today)} om ${clockTime(report.generatedAt)}`, M, y, 7.5, regular, muted);
    y -= 7;
    page.drawLine({ start: { x: M, y }, end: { x: A4[0] - M, y }, thickness: 1, color: orange });
    y -= 12;
  };
  const gridHead = () => {
    page.drawRectangle({ x: M, y: y - 4, width, height: 13, color: soft });
    DAYS.forEach((d, i) => put(d, M + i * dayW + 3, y, 7.5, bold));
    put("Weektotaal", M + 7 * dayW + 3, y, 7.5, bold);
    y -= 4;
  };
  header(false);

  const t = report.month_totals;
  const both = (minutes: number | null) => (minutes == null ? "-" : hoursBoth(minutes));
  const boxes: [string, string][] = [
    ["Te werken", both(t.scheduledMinutes)], ["Gewerkt", hoursBoth(t.workedMinutes)],
    ["Gedekte afwezigheid", hoursBoth(t.coveredMinutes)], ["Overuren deze maand", both(t.overMinutes)],
    ["Te weinig deze maand", both(t.shortMinutes)], ["Openstaande overuren nu", both(report.balance?.balanceMinutes ?? null)],
  ];
  const boxW = width / boxes.length;
  boxes.forEach(([label, value], i) => { put(label, M + i * boxW, y - 2, 7, regular, muted); put(value, M + i * boxW, y - 14, 10, bold); });
  y -= 24;
  if (t.coveredByKind.length) { put(`Waarvan ${t.coveredByKind.map((k) => `${ABSENCE_LABEL[k.kind].toLowerCase()} ${hoursBoth(k.minutes)}`).join(", ")}`, M, y, 7, regular, muted); y -= 10; }
  if (t.excludedWeeks.length) { put(`Nog niet meegeteld in overuren en tekort: week ${t.excludedWeeks.join(", ")}, omdat daar nog iets open staat.`, M, y, 7, regular, muted); y -= 10; }
  for (const source of report.sources) for (const text of wrapPdf(regular, source, 7.5, width)) { put(text, M, y, 7.5); y -= 9.5; }
  if (report.historicalNote) { for (const text of wrapPdf(bold, report.historicalNote, 7.5, width)) { put(text, M, y, 7.5, bold); y -= 9.5; } y -= 2; }
  const checks = report.warnings.filter((w) => w.level === "check").length;
  if (checks) { put(`Let op: ${checks} ${checks === 1 ? "melding" : "meldingen"} na te kijken, zie onderaan. Totalen en saldo zijn voorlopig.`, M, y, 8, bold, TEXT.short); y -= 12; }
  y -= 4;
  gridHead();

  for (const week of report.weeks) {
    const cells = [...week.days.map((d) => dayCell(d, weekly)), weekCell(week)].map((cell, i) => {
      const w = (i === 7 ? weekW : dayW) - 6;
      return cell.flatMap((row) => {
        const font = row.bold ? bold : regular;
        if (row.value != null) return [{ ...row, lines: [clean(font, row.text)] }];
        return wrapPdf(font, row.text, SIZE, w).map((text) => ({ ...row, text, lines: [text] }));
      });
    });
    const height = Math.max(...cells.map((c) => c.length)) * LEAD + 5;
    if (y - height < M) { page = pdf.addPage([...A4]); header(true); gridHead(); }
    cells.forEach((cell, i) => {
      const x = M + i * dayW, w = i === 7 ? weekW : dayW, day = week.days[i];
      const check = day?.warningIds.some((id) => report.warnings.find((v) => v.id === id)?.level === "check");
      const fill = i === 7 ? FILL[week.status] : check ? FILL.check : day && !day.inMonth ? soft : null;
      page.drawRectangle({ x, y: y - height, width: w, height, borderColor: line, borderWidth: 0.5, ...(fill ? { color: fill } : {}) });
      cell.forEach((row, n) => {
        const at = y - 8 - n * LEAD, font = row.bold ? bold : regular, color = row.color ?? (day && !day.inMonth ? muted : ink);
        put(row.text, x + 3, at, SIZE, font, color);
        if (row.value != null) { const v = clean(regular, row.value); put(v, x + w - 3 - regular.widthOfTextAtSize(v, SIZE), at, SIZE, regular, color); }
      });
    });
    y -= height;
  }

  const paragraph = (text: string, size: number, font: PDFFont, color: RGB) => {
    for (const part of wrapPdf(font, text, size, width)) {
      if (y < M + 12) { page = pdf.addPage([...A4]); header(true); }
      put(part, M, y, size, font, color);
      y -= size + 3;
    }
  };
  y -= 14;
  if (report.warnings.length) {
    if (y < M + 40) { page = pdf.addPage([...A4]); header(true); }
    paragraph("Meldingen", 10, bold, ink);
    for (const w of report.warnings) paragraph(`${w.level === "check" ? "NA TE KIJKEN" : "Ter info"}: ${warningLine(w)}`, 8, regular, w.level === "check" ? TEXT.short : ink);
    y -= 4;
  }
  for (const week of report.weeks) for (const note of week.notes) paragraph(`Week ${week.isoWeek}: ${note}`, 7.5, regular, muted);
  for (const text of reportLegend(report)) paragraph(text, 7.5, regular, muted);
}
