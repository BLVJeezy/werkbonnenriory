import { SUSPECT_CODES } from "./clock-checks";

/**
 * Weekly overtime rules taken over from Time Keeper Pro (commit 59da15ae): a closed week with too
 * few hours never lowers the balance by itself; the owner either explains it or explicitly books
 * the deficit as taken back. Taking back is spread over the oldest open weeks and can never
 * exceed the open balance, so the balance cannot become negative.
 */
export const WEEK_NOTES_NOT_READY = "Het weeklogboek is nog niet geactiveerd in de database. Er is niets gewijzigd.";

/** Stopt elke verwerking van overuren of loon zolang registraties, rooster of beginsaldo niet vaststaan. */
export function assertReliable(suspect: { code: string; days: string[]; text: string }[], what: string) {
  if (!suspect.length) return;
  const days = [...new Set(suspect.filter((s) => SUSPECT_CODES.has(s.code)).map((s) => s.days[0]).filter((d): d is string => !!d))].sort().map((d) => d.split("-").reverse().join("/"));
  if (!days.length) throw new Error(`${what} kan nog niet. ${suspect[0]!.text}`);
  throw new Error(`${what} kan nog niet: de registratie van ${days.slice(0, 3).join(", ")}${days.length > 3 ? ` en ${days.length - 3} andere` : ""} overlapt of klopt niet. Verbeter die eerst bij Rapporten.`);
}

export type LedgerWeek = { weekStart: string; earnedMinutes: number; handledMinutes: number; proven: boolean };

/**
 * Het saldo als grootboek, week na week: opgebouwd erbij, teruggenomen en uitbetaald eraf, alles over dezelfde periode.
 * `proven` = de week bewijst zelf wat er gebeurde (registraties, of een vaststelling "niet opgedaagd").
 * Een afboeking op een week zonder dat bewijs, die ook niet door eerdere opbouw gedekt is, hoort bij overuren die niet
 * meer te reconstrueren zijn. Ze verlaagt latere overuren niet, maar wordt `missing` tot er een beginsaldo geboekt is.
 */
export function overtimeLedger(weeks: LedgerWeek[]) {
  let balance = 0;
  const missing: { weekStart: string; minutes: number }[] = [];
  for (const week of [...weeks].sort((a, b) => a.weekStart.localeCompare(b.weekStart))) {
    balance += week.earnedMinutes;
    const gap = week.proven ? 0 : Math.max(0, week.handledMinutes - Math.max(0, balance));
    if (gap > 0) missing.push({ weekStart: week.weekStart, minutes: gap });
    balance -= week.handledMinutes - gap;
  }
  return { balanceMinutes: Math.max(0, balance), missing, missingMinutes: missing.reduce((n, m) => n + m.minutes, 0) };
}

export type WeekFigures = { weekStart: string; isCurrentWeek: boolean; workedMinutes: number; expectedMinutes: number; deficitMinutes: number; openMinutes: number };
export type ShortfallRow = { employeeId: string; employeeName: string; weekStart: string; workedMinutes: number; expectedMinutes: number; deficitMinutes: number; note: string | null };

/** Closed weeks with a deficit, newest first, with the stored explanation when there is one. */
export function shortfallRows(
  people: { employee: { id: string; name: string }; weeks: Pick<WeekFigures, "weekStart" | "isCurrentWeek" | "workedMinutes" | "expectedMinutes" | "deficitMinutes">[]; from?: string }[],
  notes: { employee_id: string; week_start: string; note: string }[],
): ShortfallRow[] {
  const noteMap = new Map(notes.map((n) => [`${n.employee_id}|${n.week_start}`, String(n.note)]));
  const rows: ShortfallRow[] = [];
  for (const { employee, weeks, from } of people) {
    for (const week of weeks) {
      if (week.isCurrentWeek || week.deficitMinutes <= 0 || (from && week.weekStart < from)) continue;
      rows.push({ employeeId: employee.id, employeeName: employee.name, weekStart: week.weekStart, workedMinutes: week.workedMinutes, expectedMinutes: week.expectedMinutes, deficitMinutes: week.deficitMinutes, note: noteMap.get(`${employee.id}|${week.weekStart}`) ?? null });
    }
  }
  return rows.sort((a, b) => (a.weekStart < b.weekStart ? 1 : a.weekStart > b.weekStart ? -1 : a.employeeName.localeCompare(b.employeeName)));
}

/** Which weeks a take-back is booked against. `wantedMinutes` null = the whole open balance. */
export function planRecovery(weeks: Pick<WeekFigures, "weekStart" | "openMinutes">[], balanceMinutes: number, wantedMinutes: number | null) {
  if (balanceMinutes <= 0) return { rows: [] as { weekStart: string; minutes: number }[], taken: 0 };
  const wanted = Math.min(wantedMinutes ?? balanceMinutes, balanceMinutes);
  let remaining = wanted;
  const rows: { weekStart: string; minutes: number }[] = [];
  for (const week of weeks.filter((w) => w.openMinutes > 0).sort((a, b) => (a.weekStart > b.weekStart ? 1 : -1))) {
    if (remaining <= 0) break;
    const take = Math.min(week.openMinutes, remaining);
    remaining -= take;
    rows.push({ weekStart: week.weekStart, minutes: take });
  }
  return { rows, taken: wanted - remaining };
}

export function recoveryNote(note: string | null, takenMinutes: number) {
  return `${note ?? "Tekort"} · ${Math.floor(takenMinutes / 60)}u ${String(takenMinutes % 60).padStart(2, "0")}m van saldo afgetrokken`;
}

/**
 * Per-week table of the admin screen: everything already handled (taken back + paid out) is
 * written off against the oldest weeks first, so the "open" column always adds up to the balance.
 */
export function weekLedger<W extends { weekStart: string; isCurrentWeek: boolean; diffMinutes: number; surplusMinutes: number; extraMinutes: number }>(
  weeks: W[], calculationMode: string, recoveredMinutes: number, paidMinutes: number,
) {
  let pool = recoveredMinutes + paidMinutes;
  return weeks
    .filter((week) => !week.isCurrentWeek || week.extraMinutes > 0 || (calculationMode === "weekly" && week.diffMinutes > 0))
    .sort((a, b) => (a.weekStart > b.weekStart ? 1 : -1))
    .map((week) => {
      // Het overschot van een lopende week telt alleen mee bij weekberekening; een toegevoegde correctie meteen.
      const earned = (week.isCurrentWeek && calculationMode !== "weekly" ? 0 : week.surplusMinutes) + week.extraMinutes;
      const handled = Math.min(earned, pool);
      pool -= handled;
      return { week, earned, handled, open: earned - handled };
    });
}
