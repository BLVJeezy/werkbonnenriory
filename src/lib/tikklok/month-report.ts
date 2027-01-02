/**
 * Maandrooster van één werknemer (maandag–zondag), als zuivere berekening op de actuele gegevens.
 * Scherm, afdruk, PDF en maandmail tonen allemaal ditzelfde resultaat; niets wordt bewaard of aangepast.
 *
 *  - Alles rekent in hele minuten; decimalen zijn alleen weergave.
 *  - Een dag toont de tijd die in die kalenderdag gewerkt is (gesplitst op middernacht, Belgische tijd).
 *  - Het weekverschil komt uit `judgeWeek` (hour-facts), dezelfde beoordeling als het overurensaldo: een registratie
 *    telt in de week waarin ze begint, overuren zijn het weekoverschot, ziekte en feestdagen vragen geen uren.
 *  - Het rooster geldt per dag vanaf zijn ingangsdatum; is dat niet bekend, dan is de week onvolledig.
 *  - Maandtotalen bevatten alleen dagen van de maand; een weektekort wordt net als overuren aan dagen toegewezen.
 *  - Ander goedgekeurd verlof dekt alleen een tekort; het maakt nooit overuren.
 */
import { addDays, weekStartOf, type OvertimeMode } from "./overtime-rules";
import { calendarHolidays } from "./paid-holidays";
import { daysBetween, dayShort, SUSPECT_CODES, type ClockEntry, type ReportWarning } from "./clock-checks";
import { ABSENCE_LABEL, hourFacts, type AbsenceKind, type HourProfile, type HourRecords } from "./hour-facts";
import { monthlyOvertimeMinutes } from "./payroll-simulation";
export { ABSENCE_LABEL, type AbsenceKind };

export type Balance = {
  balanceMinutes: number; overtimeMinutes: number; recoveredMinutes: number; paidMinutes: number;
  /** Te controleren registraties in de volledige saldoperiode, ook buiten deze maand. */
  suspect?: ReportWarning[];
  /** Afboekingen zonder aantoonbare opbouw; niet van het saldo afgetrokken. */
  missingMinutes?: number;
  /** Deel van het saldo uit weken vóór `windowStart`. */
  olderMinutes?: number;
  windowStart?: string;
};
export type MonthReportInput = HourRecords & {
  now: string;
  month: string;
  employee: { id: string; name: string; active: boolean };
  profile: HourProfile | null;
  entries: ClockEntry[];
  explainedWeeks: string[];
  balance: Balance | null;
  /** Hoe het saldo telt (`buildOvertime`); bepaalt alleen de weergave. Standaard de keuze in het dossier. */
  balanceMode?: OvertimeMode;
};

export type DayLabel = { text: string; tone: "absence" | "pending" | "alert" | "muted" };
export type ReportDay = {
  date: string;
  inMonth: boolean;
  timing: "past" | "today" | "future";
  /** Uren volgens het rooster; null = geen rooster bekend. */
  scheduledMinutes: number | null;
  workedMinutes: number;
  coveredMinutes: number;
  /** null = nog niet te bepalen (toekomst, open registratie, aanvraag in behandeling, geen rooster). */
  overMinutes: number | null;
  shortMinutes: number | null;
  labels: DayLabel[];
  workingSince: string | null;
  warningIds: string[];
};
export type WeekStatus = "ok" | "short" | "check" | "running" | "upcoming" | "none";
export const WEEK_STATUS_LABEL: Record<WeekStatus, string> = {
  ok: "Genoeg uren", short: "Te weinig uren", check: "Na te kijken", running: "Week loopt nog", upcoming: "Nog niet begonnen", none: "Niet in dienst",
};
/** `scheduledMinutes` is null zodra het rooster van een van de dagen onbekend is. */
export type Totals = { scheduledMinutes: number | null; workedMinutes: number; coveredMinutes: number };
export type ReportWeek = {
  weekStart: string;
  isoWeek: number;
  isoYear: number;
  partial: boolean;
  days: ReportDay[];
  /** De volledige week van maandag tot zondag. */
  full: Totals;
  /** Alleen de dagen die in de gekozen maand vallen. */
  inMonth: Totals;
  overMinutes: number | null;
  shortMinutes: number | null;
  status: WeekStatus;
  extraMinutes: number;
  recoveredMinutes: number;
  paidMinutes: number;
  explained: boolean;
  /** Weekuren van het ondertekende contract, als die de hele week dezelfde zijn; null = niet bekend of wisselend. */
  contractMinutes: number | null;
  /** Bevat dagen onder een eerder contract: deze cijfers zitten niet in het openstaande saldo. */
  historical: boolean;
  notes: string[];
};
export type MonthReport = {
  employee: { id: string; name: string };
  month: string;
  generatedAt: string;
  today: string;
  mode: OvertimeMode;
  personalSchedule: boolean;
  weeks: ReportWeek[];
  month_totals: Totals & { overMinutes: number | null; shortMinutes: number | null; excludedWeeks: number[]; coveredByKind: { kind: AbsenceKind; minutes: number }[] };
  balance: Balance | null;
  /** Uitleg bij dagen onder een eerder contract, apart van het saldo van vandaag; null = er zijn er geen. */
  historicalNote: string | null;
  /** True zolang er in deze maand nog iets na te kijken is. */
  provisional: boolean;
  /** Waar de te werken uren van deze maand vandaan komen, per contract. */
  sources: string[];
  warnings: ReportWarning[];
  entries: ClockEntry[];
};

/** "7,50 u" en "7u30", uit hele minuten. */
export function hoursDecimal(minutes: number): string {
  const hundredths = Math.round((Math.abs(minutes) * 100) / 60);
  return `${minutes < 0 ? "-" : ""}${Math.floor(hundredths / 100)},${String(hundredths % 100).padStart(2, "0")} u`;
}
export function hoursMinutes(minutes: number): string {
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : ""}${Math.floor(abs / 60)}u${String(abs % 60).padStart(2, "0")}`;
}
export const hoursBoth = (minutes: number) => `${hoursDecimal(minutes)} · ${hoursMinutes(minutes)}`;

export function isoWeekOf(day: string): { week: number; year: number } {
  const thursday = addDays(weekStartOf(day), 3);
  const year = Number(thursday.slice(0, 4));
  const first = weekStartOf(`${year}-01-04`);
  return { week: 1 + Math.round((Date.parse(weekStartOf(day)) - Date.parse(first)) / (7 * 86_400_000)), year };
}

/** Eerste maandag en laatste zondag van het rooster van een maand. */
export function monthGrid(month: string): { first: string; last: string; gridStart: string; gridEnd: string } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("Ongeldige maand");
  const first = `${month}-01`;
  const next = addDays(first, 31).slice(0, 7);
  const last = addDays(`${next}-01`, -1);
  return { first, last, gridStart: weekStartOf(first), gridEnd: addDays(weekStartOf(last), 6) };
}

export const monthTitle = (month: string) =>
  new Date(`${month}-15T12:00:00Z`).toLocaleDateString("nl-BE", { month: "long", year: "numeric", timeZone: "UTC" });

export function buildMonthReport(input: MonthReportInput): MonthReport {
  const { first, last, gridStart, gridEnd } = monthGrid(input.month);
  const facts = hourFacts(input, { gridStart, gridEnd, first, last, contracts: "calendar" });
  const mode = input.balanceMode ?? facts.mode;
  const { today, startDate, current, clock, warnings, warn, employed, worked, basis, scheduledOn, holiday, spotsOn, pending, unknownDays, expectedOn, coverOn } = facts;
  const gridDays = daysBetween(gridStart, gridEnd);
  const named = calendarHolidays(gridStart, gridEnd, input.holidayParameters);
  for (const day of gridDays) {
    const kinds = new Set(spotsOn(day).map((s) => s.kind));
    if (kinds.size > 1) warn("check", "absence-conflict", day, [day], `Verschillende afwezigheden op dezelfde dag: ${[...kinds].map((k) => ABSENCE_LABEL[k].toLowerCase()).join(" en ")}.`, "staff");
    const minutes = worked.get(day) ?? 0;
    if (minutes > 0 && [...kinds].some((k) => k !== "recovery")) warn("check", "worked-absent", day, [day], `Gewerkt (${hoursMinutes(minutes)}) op een dag met goedgekeurde afwezigheid: ${[...kinds].map((k) => ABSENCE_LABEL[k].toLowerCase()).join(", ")}.`, "staff");
    else if (minutes > 0 && holiday(day)) warn("note", "worked-holiday", day, [day], `Gewerkt (${hoursMinutes(minutes)}) op een feestdag.`, null);
  }

  const coveredByKind = new Map<AbsenceKind, number>();

  const buildDay = (date: string): ReportDay => {
    const timing = date < today ? "past" as const : date === today ? "today" as const : "future" as const;
    const plan = scheduledOn(date);
    const minutes = worked.get(date) ?? 0;
    const labels: DayLabel[] = [];
    const inMonth = date >= first && date <= last;
    const mine = spotsOn(date);
    const sick = mine.some((s) => s.kind === "sick"), off = holiday(date) && employed(date);
    let covered = 0, rest = 0, kind: AbsenceKind | null = null;
    const contractLabel = facts.findingsOn(date).find((f) => f.label && !(plan === 0 && !minutes))?.label;
    // Een voorlopig rooster blijft gewoon beoordeeld; een onbekende dag niet.
    if (contractLabel) labels.push({ text: contractLabel, tone: plan == null ? "pending" : "muted" });
    else if (!employed(date)) labels.push({ text: !startDate || date >= startDate ? "Niet meer in dienst" : facts.periods.some((p) => p.to < date) ? "Niet in dienst" : "Nog niet in dienst", tone: "muted" });
    if (sick) { kind = "sick"; covered = plan ?? 0; }
    else if (off) { kind = "holiday"; covered = plan ?? 0; }
    else if (mine[0] && plan != null) {
      kind = mine[0].kind;
      const room = Math.max(0, plan - minutes);
      covered = rest = Math.min(room, mine[0].limit ?? room);
    } else if (mine[0]) kind = mine[0].kind;
    // Elke feestdag staat op zijn echte datum, ook in het weekend; alleen `off` telt mee in de berekening.
    for (const h of named.filter((x) => x.date === date)) labels.push({ text: h.text, tone: off ? "absence" : "muted" });
    for (const k of new Set(mine.map((s) => s.kind))) labels.push({ text: ABSENCE_LABEL[k], tone: "absence" });
    for (const text of new Set(pending.get(date) ?? [])) labels.push({ text, tone: "pending" });
    if (input.incidents.some((i) => i.incident_type === "no_show" && i.occurred_on === date)) labels.push({ text: "Niet opgedaagd", tone: "alert" });
    const expected = plan == null ? 0 : sick || off ? 0 : plan;
    if (inMonth && kind && covered > 0) coveredByKind.set(kind, (coveredByKind.get(kind) ?? 0) + covered);
    const workingEntry = facts.workingOn(date);
    const unknown = plan == null || unknownDays.has(date) || !!workingEntry;
    const short = unknown || timing !== "past" ? null : Math.max(0, expected - minutes - rest);
    if (mode === "daily" && short != null && short > 0 && minutes === 0 && !labels.some((l) => l.tone !== "muted")) {
      labels.push({ text: "Geen registratie", tone: "alert" });
      if (inMonth) nothing.push(date);
    }
    return {
      date, inMonth, timing, scheduledMinutes: plan, workedMinutes: minutes, coveredMinutes: covered,
      overMinutes: unknown || timing === "future" ? null : Math.max(0, minutes - expected), shortMinutes: short,
      labels, workingSince: workingEntry?.clock_in ?? null, warningIds: [],
    };
  };
  const sum = (days: ReportDay[]): Totals => ({
    scheduledMinutes: days.some((d) => d.scheduledMinutes == null) ? null : days.reduce((n, d) => n + (d.scheduledMinutes ?? 0), 0),
    workedMinutes: days.reduce((n, d) => n + d.workedMinutes, 0),
    coveredMinutes: days.reduce((n, d) => n + d.coveredMinutes, 0),
  });

  const overtimeWeeks: { historical: boolean; surplusMinutes: number; slices: { date: string; workedMinutes: number }[] }[] = [];
  const weeks: ReportWeek[] = [];
  const nothing: string[] = [];
  const excludedWeeks: number[] = [];
  let shortInMonth = 0, historicalShort = 0, settled = false;
  for (let weekStart = gridStart; weekStart <= gridEnd; weekStart = addDays(weekStart, 7)) {
    const weekEnd = addDays(weekStart, 6);
    const judged = facts.judgeWeek(weekStart);
    const { dates, basisMinutes, expected, cover, undetermined, short } = judged;
    const days = dates.map(buildDay);
    const full = sum(days);
    const checks = warnings.filter((w) => w.level === "check" && w.days.some((d) => d >= weekStart && d <= weekEnd && d <= today));
    const over = undetermined || weekStart > today ? null : judged.surplus;
    const status: WeekStatus = dates.every((d) => !employed(d) && !facts.findingsOn(d).length) ? "none"
      : weekStart > today ? "upcoming"
      : checks.length ? "check"
      : undetermined && weekEnd < today ? (dates.some((d) => facts.workingOn(d)) ? "running" : "check")
      : weekEnd >= today ? (!undetermined && expected > 0 && basisMinutes + cover >= expected ? "ok" : "running")
      : (short ?? 0) > 0 ? "short" : "ok";
    const notes: string[] = [];
    const historical = dates.some(facts.earlier);
    const changes = input.history.map((h) => String(h.effective_from)).filter((d) => d > weekStart && d <= weekEnd && employed(addDays(d, -1)));
    if (changes.length && !judged.unknownTarget) notes.push(`Nieuw rooster vanaf ${[...new Set(changes)].sort().map(dayShort).join(" en ")}; per dag gerekend.`);
    const carried = clock.counted.flatMap((e) => e.slices.filter((s) => s.day >= weekStart && s.day <= weekEnd && weekStartOf(e.day) !== weekStart)).reduce((n, s) => n + s.minutes, 0);
    const carriedOut = clock.counted.filter((e) => weekStartOf(e.day) === weekStart).flatMap((e) => e.slices.filter((s) => s.day > weekEnd)).reduce((n, s) => n + s.minutes, 0);
    if (carried) notes.push(`${hoursMinutes(carried)} begon op zondag en telt voor overuren in de vorige week.`);
    if (carriedOut) notes.push(`${hoursMinutes(carriedOut)} na zondag middernacht telt voor overuren in deze week.`);
    if (over === 0 && cover > 0 && basisMinutes + cover > expected) notes.push("Verlof dekt een tekort, maar levert geen overuren op.");
    const adjusted = (type: string) => input.adjustments.filter((a) => a.source_week === weekStart && a.adjustment_type === type).reduce((n, a) => n + Number(a.minutes), 0);
    if (historical && adjusted("extra")) notes.push("Toegevoegd is een geboekte correctie op het saldo, geen gewerkte tijd van deze week.");
    if (over) overtimeWeeks.push({ historical, surplusMinutes: over, slices: judged.slices });
    const iso = isoWeekOf(weekStart);
    if (undetermined && weekStart <= today && status !== "none") excludedWeeks.push(iso.week);
    if (judged.weekOnly && short) {
      // Zonder dagverdeling is een tekort alleen aan een maand toe te wijzen als de hele week erin valt.
      if (weekStart >= first && weekEnd <= last) { settled = true; shortInMonth += short; if (historical) historicalShort += short; } else excludedWeeks.push(iso.week);
    } else if (short != null && status !== "none") {
      settled = true;
      // Zelfde toewijzing als overuren: van de laatste dag terug, telkens tot wat die dag tekort was.
      let left = short;
      for (const d of [...dates].reverse()) {
        const part = Math.min(left, Math.max(0, expectedOn(d) - (basis.get(d) ?? 0) - coverOn(d)));
        if (d >= first && d <= last) { shortInMonth += part; if (historical) historicalShort += part; }
        left -= part;
      }
    }
    weeks.push({
      weekStart, isoWeek: iso.week, isoYear: iso.year, partial: days.some((d) => !d.inMonth), days, full, inMonth: sum(days.filter((d) => d.inMonth)),
      overMinutes: over, shortMinutes: short, status, extraMinutes: adjusted("extra"), recoveredMinutes: adjusted("recovered"), paidMinutes: adjusted("paid"),
      explained: input.explainedWeeks.includes(weekStart), historical, contractMinutes: facts.contractWeek(weekStart), notes,
    });
  }
  if (nothing.length) warn("note", "nothing", input.month, nothing, `Geen registratie en geen afwezigheid op ${nothing.length === 1 ? "deze werkdag" : `${nothing.length} werkdagen`}: ${nothing.map((d) => dayShort(d).slice(0, 5)).join(", ")}.`, "staff");
  // Het saldo loopt over meer dan deze maand: ook iets elders maakt het onzeker.
  for (const w of input.balance?.suspect ?? []) {
    if (!warnings.some((have) => have.id === w.id)) warnings.push({ ...w, id: `balance:${w.id}`, text: SUSPECT_CODES.has(w.code) ? `${w.text} Dit ligt buiten deze maand, maar telt mee in het openstaande saldo.` : w.text });
  }
  if (input.balance?.olderMinutes) warn("note", "older-open", input.balance.windowStart ?? "", [], `${hoursMinutes(input.balance.olderMinutes)} van het openstaande saldo komt uit weken vóór ${dayShort(input.balance.windowStart ?? "")}. Die overuren vielen vroeger na 26 weken stil weg, terwijl afboekingen bleven tellen. Nu telt alles over dezelfde periode.`, "overtime");
  warnings.sort((a, b) => (a.level === b.level ? 0 : a.level === "check" ? -1 : 1) || (a.days[0] ?? "").localeCompare(b.days[0] ?? "") || a.id.localeCompare(b.id));
  const byDay = new Map<string, string[]>();
  for (const w of warnings) for (const day of w.days) byDay.set(day, [...(byDay.get(day) ?? []), w.id]);
  for (const week of weeks) for (const day of week.days) day.warningIds = byDay.get(day.date) ?? [];
  const periods = facts.periods.filter((p) => p.from <= gridEnd && p.to >= gridStart);
  const historicalOver = monthlyOvertimeMinutes(overtimeWeeks.filter((w) => w.historical), input.month);
  const historicalNote = !periods.length || !startDate ? null
    : `Historische berekening voor ${periods.map((p) => `${dayShort(p.from)} t/m ${dayShort(p.to)}`).join(" en ")}, volgens het eerdere ondertekende contract en het rooster van toen. In deze maand: ${hoursMinutes(historicalOver)} overuren en ${hoursMinutes(historicalShort)} te weinig uit die weken. Dit staat los van het openstaande saldo van vandaag en wordt er niet bij opgeteld of van afgetrokken: dat saldo telt vanaf ${dayShort(startDate)}, samen met de geboekte correcties.`;
  const totals = sum(weeks.flatMap((w) => w.days).filter((d) => d.inMonth));
  return {
    employee: { id: input.employee.id, name: input.employee.name },
    month: input.month, generatedAt: input.now, today, mode, personalSchedule: current.personal, weeks,
    month_totals: {
      ...totals,
      // Is geen enkele week te beoordelen, dan is er geen cijfer; nooit een nul die op "in orde" lijkt.
      overMinutes: weeks.some((w) => w.overMinutes != null) ? monthlyOvertimeMinutes(overtimeWeeks, input.month) : null,
      shortMinutes: settled ? shortInMonth : null,
      excludedWeeks,
      coveredByKind: [...coveredByKind].map(([kind, minutes]) => ({ kind, minutes })),
    },
    balance: input.balance,
    historicalNote,
    provisional: warnings.some((w) => w.level === "check" && (!w.days.length || w.days.some((d) => d <= today))),
    sources: [...new Map(gridDays.filter((d) => d >= first && d <= last).flatMap((d) => { const source = facts.contractOn(d)?.source; return source ? [[source.key, source.text] as const] : []; })).values()],
    warnings,
    entries: input.entries,
  };
}

/** Eén regel tekst voor een melding in PDF, CSV en urenstaat. */
export const warningLine = (w: Pick<ReportWarning, "days" | "text">, name?: string) => {
  const from = w.days[0], to = w.days.at(-1);
  const when = !from || !to ? "" : from === to ? dayShort(from) : `${dayShort(from)} t/m ${dayShort(to)}`;
  return [name, when, w.text].filter(Boolean).join(" - ");
};

/** Uitleg bij de cijfers; dezelfde tekst op scherm, afdruk en PDF. */
export function reportLegend(report: MonthReport): string[] {
  return [
    "Groen: genoeg uren. Rood: te weinig uren in een afgesloten week. Oranje: eerst na te kijken. Grijs: week loopt nog of moet nog beginnen.",
    report.mode === "weekly"
      ? "Overuren en tekort tellen per week, van maandag tot zondag. Een dag met te veel uren compenseert een dag met te weinig uren in dezelfde week; een dagverschil is ter informatie."
      : "Overuren worden per week berekend. Een dag met meer uren en een dag met minder uren in dezelfde week heffen elkaar op.",
    ...(report.sources.length ? ["Te werken: volgens het contract dat beide partijen ondertekenden. Een dag zonder bekende uren krijgt een streepje, geen schatting."] : []),
    "Gedekt: uren van goedgekeurde afwezigheid of een feestdag. Dit is geen gewerkte tijd. De maandtotalen bevatten alleen dagen van deze maand.",
    "Feestdagen zijn de tien wettelijke Belgische feestdagen op hun echte datum. Een vervangingsdag staat er alleen als ze in het dossier ingevuld is.",
    `Te weinig in de maandtotalen: alleen van afgelopen weken, en alleen het deel op dagen van ${monthTitle(report.month)}. Overuren en tekort worden per week bepaald en van de laatste dag terug aan dagen toegewezen.`,
    "Overlappende registraties tellen één keer, ook in het saldo. Een registratie over middernacht staat per kalenderdag in het rooster. Voor het weektotaal telt ze volgens de bestaande regel in de week waarin ze begint.",
    report.balance ? `Openstaande overuren (vandaag): ${hoursMinutes(report.balance.overtimeMinutes)} opgebouwd - ${hoursMinutes(report.balance.recoveredMinutes)} teruggenomen - ${hoursMinutes(report.balance.paidMinutes)} uitbetaald. Alles telt over dezelfde periode, vanaf de startdatum in het dossier.${report.balance.missingMinutes ? ` ${hoursMinutes(report.balance.missingMinutes)} afgeboekt zonder aantoonbare opbouw is niet van het saldo afgetrokken: daarvoor is een beginsaldo nodig.` : ""}` : "",
  ].filter(Boolean);
}
