/**
 * Eén set feiten per medewerker: gewerkte tijd, rooster per dag, afwezigheden en wat nog niet vaststaat.
 * Het maandrooster en het overurensaldo (`buildOvertime`) beoordelen een week allebei met `judgeWeek`,
 * zodat een tekort, een gedekte afwezigheid of een onbekend rooster nooit op het ene scherm anders is dan op het andere.
 */
import { addDays, brusselsDay, scheduleByDay, toRegime, weekStartOf, type HoursHistoryRow } from "./overtime-rules";
import { paidHolidayDates } from "./paid-holidays";
import { earlierEmployment, type ContractTerm, type EmploymentIssueCode } from "./employment-periods";
import { checkClock, clockTime, daysBetween, dayShort, type ClockEntry, type ReportWarning } from "./clock-checks";

export type AbsenceKind = "sick" | "holiday" | "recovery" | "vacation" | "unpaid" | "other";
export const ABSENCE_LABEL: Record<AbsenceKind, string> = {
  sick: "Ziekte", holiday: "Feestdag", recovery: "Recuperatie", vacation: "Verlof", unpaid: "Onbetaald verlof", other: "Gewettigd afwezig",
};
const REQUEST_LABEL: Record<string, string> = { vacation: "Vakantie", overtime_recovery: "Recuperatie", unpaid: "Onbetaald verlof", sick: "Ziekte" };

/** Alles uit het dossier dat uren bepaalt; één keer gelezen en door elk scherm gebruikt. */
export type HourRecords = {
  history: HoursHistoryRow[];
  absences: { id: string; absence_type: string; starts_on: string; ends_on: string; status: string }[];
  leaveRequests: { id: string; request_type: string; starts_on: string; ends_on: string; hours: number | string | null; status: string; absence_id: string | null }[];
  timeRequests: { id: string; clock_in: string; clock_out: string; status: string; approved_entry_id: string | null }[];
  incidents: { id: string; incident_type: string; occurred_on: string; ends_on: string }[];
  adjustments: { source_week: string; adjustment_type: string; minutes: number; leave_request_id: string | null }[];
  holidayParameters: { holidayDate?: string; replacementDate?: string | null }[];
  /** Alleen ondertekende contracten. */
  contracts: { ends_on: string | null }[];
  /** Alle contracten met datums en handtekeningen; alleen het maandrooster leest hieruit eerdere dienstperiodes. */
  terms?: ContractTerm[];
};
export type HourProfile = { weekly_hours: number | string | null; daily_schedule: unknown; employment_start_date: string | null; overtime_calculation_mode: string | null; employment_status: string | null };
export type FactsInput = HourRecords & { now: string; employee: { active: boolean }; profile: HourProfile | null; entries: ClockEntry[] };
/** `first`/`last` begrenzen de dagen waarvoor een ontbrekend rooster gemeld wordt. */
export type FactsRange = {
  gridStart: string; gridEnd: string; first: string; last: string;
  /** Alleen voor het maandrooster: ook dagen vóór de startdatum beoordelen waarvoor een ondertekend contract bestaat. Nooit voor het saldo. */
  earlierContracts?: boolean;
};

/** Zolang dit op een dag openstaat, is een verschil op die week misleidend. */
const UNDETERMINED = new Set(["open", "invalid", "pending", "correction", "sick-report", "leave-lost", "recovery-hours", "no-schedule", "no-end", "schedule-unknown", "schedule-split"]);
/** Zonder deze gegevens is ook niet bekend hoeveel overuren er zijn. */
const NO_TARGET = new Set<string>(["schedule-unknown", "schedule-split", ...["contract-open", "contract-dates", "contract-overlap", "contract-hours"] satisfies EmploymentIssueCode[]]);

type Spot = { kind: AbsenceKind; limit: number | null };
export type HourFacts = ReturnType<typeof hourFacts>;

export function hourFacts(input: FactsInput, { gridStart, gridEnd, first, last, earlierContracts = false }: FactsRange) {
  const nowMs = Date.parse(input.now);
  const today = brusselsDay(nowMs);
  const profile = input.profile;
  const mode = profile?.overtime_calculation_mode === "weekly" ? "weekly" as const : "daily" as const;
  const startDate = profile?.employment_start_date ?? null;
  const current = toRegime(profile?.weekly_hours == null ? null : Number(profile.weekly_hours), profile?.daily_schedule ?? null);
  const gridDays = daysBetween(gridStart, gridEnd);
  const inGrid = (day: string) => day >= gridStart && day <= gridEnd;
  const clock = checkClock(input.entries, nowMs);
  const warnings: ReportWarning[] = [...clock.warnings];
  const warn = (level: ReportWarning["level"], code: string, key: string, days: string[], text: string, target: ReportWarning["target"], entryIds: string[] = []) => {
    warnings.push({ id: `${code}:${key}`, level, code, days, text, entryIds, target });
  };

  // Einde van de tewerkstelling: alleen wanneer elk ondertekend contract een einddatum heeft en er daarna niet meer getikt is.
  const contractEnds = input.contracts.map((c) => c.ends_on);
  const contractEnd = contractEnds.length && contractEnds.every((d) => d != null) ? contractEnds.reduce((a, b) => (String(a) > String(b) ? a : b)) : null;
  const workedAfterEnd = contractEnd != null && input.entries.some((e) => brusselsDay(e.clock_in) > contractEnd);
  const endDate = workedAfterEnd ? null : contractEnd;
  if (workedAfterEnd && contractEnd && contractEnd < gridEnd) warn("note", "contract-end", contractEnd, [], `Het ondertekende contract liep af op ${dayShort(contractEnd)}, maar er zijn nadien uren geregistreerd. Het rooster uit het dossier loopt door.`, "staff");
  const earlier = earlierEmployment(earlierContracts ? input.terms ?? [] : [], startDate, input.history, current.weeklyHours);
  const counts = (day: string) => !startDate || day >= startDate || earlier.employed(day);
  const employed = (day: string) => (startDate && day < startDate ? earlier.employed(day) : !endDate || day <= endDate);

  // Gewerkte tijd: per kalenderdag voor de weergave, en per startdag voor de bestaande overurenregel.
  const worked = new Map<string, number>(), basis = new Map<string, number>();
  const add = (map: Map<string, number>, day: string, minutes: number) => map.set(day, (map.get(day) ?? 0) + minutes);
  const eligible = clock.counted.filter((e) => counts(e.day));
  for (const entry of clock.counted) for (const slice of entry.slices) add(worked, slice.day, slice.minutes);
  for (const entry of eligible) add(basis, entry.day, entry.minutes);
  const issueOn = (day: string) => earlier.issueOn(day, worked.has(day));
  const before = input.entries.filter((e) => !counts(brusselsDay(e.clock_in)) && inGrid(brusselsDay(e.clock_in)) && !issueOn(brusselsDay(e.clock_in)));
  if (before.length && startDate) warn(before.some((e) => { const week = weekStartOf(brusselsDay(e.clock_in)); return week === weekStartOf(startDate) || daysBetween(week, addDays(week, 6)).some(earlier.employed); }) ? "check" : "note", "before-start", startDate, [...new Set(before.map((e) => brusselsDay(e.clock_in)))].sort(), earlier.periods.length ? `Registratie buiten elke bevestigde dienstperiode: vóór de startdatum van het dossier (${dayShort(startDate)}) en niet gedekt door een contract dat beide partijen ondertekenden. Deze uren tellen niet voor overuren.` : `Registratie vóór de startdatum van het dossier (${dayShort(startDate)}). Deze uren tellen niet voor overuren.`, "entry", before.map((e) => e.id));

  const planned = scheduleByDay(input.history, current, mode, employed);
  const schedule = (day: string): { minutes: number | null; gap: "unknown" | "split" | "contract" | null } => (issueOn(day) ? { minutes: null, gap: "contract" } : planned(day));
  const scheduled = new Map(gridDays.map((day) => [day, schedule(day)]));
  const scheduledOn = (day: string) => (scheduled.get(day) ?? schedule(day)).minutes;
  const gaps = (gap: "unknown" | "split") => gridDays.filter((day) => scheduled.get(day)?.gap === gap);
  const missing = gridDays.filter((day) => { const s = scheduled.get(day)!; return s.minutes == null && !s.gap && day >= first && day <= last; });
  if (missing.length) warn("check", "no-schedule", first, missing, "Geen uurrooster of weekuren bekend in het dossier. Overuren en tekorten kunnen niet berekend worden.", "staff");
  const firstRegime = input.history.map((h) => String(h.effective_from)).sort()[0];
  const unknown = gaps("unknown");
  if (unknown.length && firstRegime) warn("check", "schedule-unknown", firstRegime, unknown, `Het rooster van vóór ${dayShort(firstRegime)} staat niet in de historiek. Overuren en tekort van die dagen zijn niet berekend. Bewaar in het dossier eerst de oude uren met hun ingangsdatum en daarna opnieuw de huidige.`, "staff");
  for (const week of new Set(gaps("split").map(weekStartOf))) {
    warn("check", "schedule-split", week, gridDays.filter((d) => weekStartOf(d) === week && employed(d)), "De weekuren wijzigen midden in deze week en er is geen dagrooster. De te werken uren zijn dan niet per dag te bepalen: vul het dagrooster in of laat de wijziging op maandag ingaan.", "staff");
  }
  for (const issue of earlier.issues) {
    const days = gridDays.filter((day) => issueOn(day) === issue);
    if (days.length) warn("check", issue.code, issue.key, days, issue.text, "staff");
  }
  if (!contractEnd && (profile?.employment_status === "ended" || !input.employee.active)) {
    const activeWeeks = new Set([...worked.keys()].map(weekStartOf));
    const quiet = gridDays.filter((day) => day <= today && (scheduledOn(day) ?? 0) > 0 && !activeWeeks.has(weekStartOf(day)));
    if (quiet.length) warn("check", "no-end", first, quiet, "De medewerker is niet meer actief, maar de einddatum is niet bekend. Dit is niet als tekort beoordeeld.", "staff");
  }

  // Afwezigheden per dag. Recuperatie dekt alleen de goedgekeurde uren, van voor naar achter verdeeld.
  const holiday = paidHolidayDates(input.holidayParameters);
  const spots = new Map<string, Spot[]>();
  for (const absence of input.absences.filter((a) => a.status === "approved")) {
    const request = input.leaveRequests.find((r) => r.absence_id === absence.id && r.status === "approved");
    const kind: AbsenceKind = request?.request_type === "overtime_recovery" ? "recovery"
      : absence.absence_type === "sick" || absence.absence_type === "vacation" || absence.absence_type === "unpaid" ? absence.absence_type : "other";
    const days = daysBetween(absence.starts_on, absence.ends_on);
    const hours = request?.hours == null ? NaN : Number(request.hours);
    const noBasis = kind === "recovery" && !(hours > 0);
    let left = kind === "recovery" ? (noBasis ? 0 : Math.round(hours * 60)) : null;
    for (const day of days) {
      let limit: number | null = null;
      if (left != null) {
        const room = holiday(day) ? 0 : scheduledOn(day) ?? 0;
        limit = Math.min(left, room);
        left -= limit;
      }
      if (inGrid(day)) spots.set(day, [...(spots.get(day) ?? []), { kind, limit }]);
    }
    const shown = days.filter(inGrid);
    if (!shown.length) continue;
    if (noBasis) warn("check", "recovery-hours", absence.id, shown, "Goedgekeurde recuperatie zonder aantal uren: het is niet bekend hoeveel tijd ze dekt.", "requests");
    if (kind === "recovery" && request && !input.adjustments.some((a) => a.leave_request_id === request.id)) {
      warn("note", "recovery-booking", absence.id, shown, "Goedgekeurde recuperatie zonder gekoppelde afboeking. Controleer bij Overuren of deze uren al van het saldo teruggenomen zijn.", "overtime");
    }
    if (kind === "other") warn("note", "pay-unclear", absence.id, shown, "Gewettigde afwezigheid: het dossier zegt niet of ze betaald is. Ze dekt alleen het tekort en telt niet als gewerkt of als overuren.", "staff");
  }
  const spotsOn = (day: string) => spots.get(day) ?? [];
  const workedSick = [...spots].filter(([day, list]) => list.some((x) => x.kind === "sick") && (basis.get(day) ?? 0) > 0).map(([day]) => day).sort();
  if (workedSick.length) warn("note", "sick-worked", workedSick[0]!, workedSick, "Gewerkt op een goedgekeurde ziektedag. Die dag vraagt geen uren, dus de gewerkte tijd telt volledig als overuren. Kijk na of de datums en de registratie kloppen.", "staff");

  const pending = new Map<string, string[]>();
  const addPending = (id: string, from: string, to: string, label: string, text: string, target: ReportWarning["target"]) => {
    const days = daysBetween(from, to).filter(inGrid);
    for (const day of days) pending.set(day, [...(pending.get(day) ?? []), label]);
    const due = days.filter((d) => d <= today);
    if (due.length) warn("check", "pending", id, due, text, target);
  };
  for (const a of input.absences.filter((x) => x.status === "planned")) addPending(a.id, a.starts_on, a.ends_on, "Afwezigheid niet goedgekeurd", "Geplande afwezigheid is nog niet goedgekeurd en dekt nog geen uren.", "staff");
  for (const r of input.leaveRequests.filter((x) => x.status === "pending")) {
    const label = REQUEST_LABEL[r.request_type] ?? "Afwezigheid";
    addPending(r.id, r.starts_on, r.ends_on, `${label} in aanvraag`, `${label} is aangevraagd maar nog niet beoordeeld en dekt nog geen uren.`, "requests");
  }
  for (const r of input.leaveRequests.filter((x) => x.status === "approved" && !x.absence_id)) {
    const days = daysBetween(r.starts_on, r.ends_on).filter(inGrid);
    if (days.length) warn("check", "leave-lost", r.id, days, `Goedgekeurde aanvraag (${REQUEST_LABEL[r.request_type] ?? "afwezigheid"}) staat niet als afwezigheid in het dossier.`, "staff");
  }
  for (const r of input.timeRequests) {
    const day = brusselsDay(r.clock_in);
    if (!inGrid(day)) continue;
    const span = `${clockTime(r.clock_in)}–${clockTime(r.clock_out)}`;
    if (r.status === "pending") warn("check", "correction", r.id, [day], `Urenaanvraag ${span} is nog niet beoordeeld en telt nog niet mee.`, "requests");
    else if (r.status === "approved" && !r.approved_entry_id) warn("note", "correction-lost", r.id, [day], `Goedgekeurde urenaanvraag ${span} heeft geen registratie meer.`, "requests");
  }
  for (const i of input.incidents.filter((x) => x.incident_type === "sick")) {
    const days = daysBetween(i.occurred_on, i.ends_on).filter((d) => inGrid(d) && !spotsOn(d).length && !holiday(d));
    if (days.length) {
      for (const day of days) pending.set(day, [...(pending.get(day) ?? []), "Ziek gemeld"]);
      warn("check", "sick-report", i.id, days, "Ziekmelding zonder goedgekeurde ziekteperiode in het dossier: de uren zijn nog niet gedekt.", "staff");
    }
  }

  const unknownDays = new Set(warnings.filter((w) => w.level === "check" && UNDETERMINED.has(w.code)).flatMap((w) => w.days));
  const noTargetDays = new Set(warnings.filter((w) => NO_TARGET.has(w.code)).flatMap((w) => w.days));
  const isSick = (day: string) => spotsOn(day).some((s) => s.kind === "sick");
  /** Te presteren minuten; ziekte en feestdagen vragen geen uren. */
  const expectedOn = (day: string) => (isSick(day) || holiday(day) ? 0 : scheduledOn(day) ?? 0);
  /** Ander goedgekeurd verlof dekt alleen wat die dag te weinig is; het levert nooit overuren op. */
  const coverOn = (day: string) => {
    const spot = spotsOn(day)[0];
    if (!spot || isSick(day) || holiday(day)) return 0;
    const room = Math.max(0, expectedOn(day) - (basis.get(day) ?? 0));
    return Math.min(room, spot.limit ?? room);
  };
  const workingOn = (day: string) => clock.working.find((e) => brusselsDay(e.clock_in) === day) ?? null;

  const byWeek = new Map<string, typeof eligible>();
  for (const e of eligible) byWeek.set(weekStartOf(e.day), [...(byWeek.get(weekStartOf(e.day)) ?? []), e]);

  /** Beoordeling van een volledige week; `null` = nog niet vast te stellen. */
  const judgeWeek = (weekStart: string) => {
    const weekEnd = addDays(weekStart, 6), dates = daysBetween(weekStart, weekEnd);
    const sum = (of: (day: string) => number) => dates.reduce((n, d) => n + of(d), 0);
    const basisMinutes = sum((d) => basis.get(d) ?? 0), expected = sum(expectedOn), cover = sum(coverOn);
    const noTarget = dates.some((d) => scheduledOn(d) == null);
    const undetermined = noTarget || dates.some((d) => (unknownDays.has(d) && d <= today) || workingOn(d));
    return {
      dates, basisMinutes, expected, cover, undetermined,
      /** Overuren die al zeker zijn, ook als er nog iets openstaat: wat ontbreekt kan ze alleen verhogen. */
      surplus: noTarget ? null : Math.max(0, basisMinutes - expected),
      short: undetermined || weekEnd >= today ? null : Math.max(0, expected - basisMinutes - cover),
      unknownTarget: dates.some((d) => noTargetDays.has(d)),
      /** De gewerkte tijd per echte kalenderdag, laatste eerst: zo komt een overuur na middernacht in de juiste maand. */
      slices: (byWeek.get(weekStart) ?? []).flatMap((e) => e.slices.map((s) => ({ date: s.day, workedMinutes: s.minutes, startedAt: e.from }))).reverse(),
    };
  };

  return {
    nowMs, today, mode, startDate, current, clock, warnings, warn, employed, earlier, issueOn, worked, basis, eligible, scheduledOn, holiday, spotsOn, pending,
    unknownDays, expectedOn, coverOn, workingOn, judgeWeek,
  };
}
