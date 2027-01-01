/**
 * Dagrapport en weekbasis van de tikklok, in Belgische tijd (Europe/Brussels).
 *
 *  - Het DAGRAPPORT splitst een registratie op middernacht, zodat elke kalenderdag toont wat er die
 *    dag echt gewerkt is. De som van de stukken is altijd exact het aantal minuten van de registratie.
 *  - De LOONBASIS blijft de regel van Time Keeper Pro: een registratie telt volledig mee in de week
 *    (maandag-zondag) waarin ze begint, en overuren worden per week vergeleken, nooit per dag.
 *  - Een open registratie krijgt nooit een verzonnen einde: ze staat apart, zonder minuten.
 *  - Een correctieverzoek telt pas mee wanneer het goedgekeurd is; dan zit het in de registraties zelf.
 */
import { brusselsMidnight } from "@/lib/employee-portal";

export type RawEntry = { id: string; employee_id: string; clock_in: string; clock_out: string | null };
export type DaySlice = { entryId: string; employeeId: string; day: string; minutes: number; carriedIn: boolean };
export type DayRow = { employeeId: string; day: string; minutes: number; carriedInMinutes: number; entryIds: string[] };
export type OpenEntry = { entryId: string; employeeId: string; day: string; clockIn: string };
export type CorrectionRequest = { id: string; employee_id: string; clock_in: string; clock_out: string; status: string; approved_entry_id: string | null };

const DAY = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels" });
export const brusselsDay = (instant: string | number) => DAY.format(new Date(instant));
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** Maandag van de week waarin de dag valt. */
export function weekStartOf(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  return addDays(day, -((d.getUTCDay() + 6) % 7));
}
/** Minuten van een gesloten registratie: dezelfde afronding als de loonberekening. */
export function entryMinutes(entry: RawEntry): number {
  if (!entry.clock_out) return 0;
  const start = Date.parse(entry.clock_in), end = Date.parse(entry.clock_out);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? Math.round((end - start) / 60_000) : 0;
}

/** Een gesloten registratie per kalenderdag; de stukken tellen samen exact op tot entryMinutes. */
export function sliceEntry(entry: RawEntry): DaySlice[] {
  const total = entryMinutes(entry);
  if (!entry.clock_out || total === 0) return [];
  const start = Date.parse(entry.clock_in), end = Date.parse(entry.clock_out);
  const firstDay = brusselsDay(start);
  const parts: { day: string; ms: number }[] = [];
  for (let day = firstDay, from = start; from < end; day = addDays(day, 1)) {
    const until = Math.min(end, Date.parse(brusselsMidnight(addDays(day, 1))));
    if (until > from) parts.push({ day, ms: until - from });
    from = until;
  }
  // Grootste rest eerst: de afgeronde minuten per dag tellen altijd op tot het totaal van de registratie.
  const floors = parts.map((p) => Math.floor(p.ms / 60_000));
  let rest = total - floors.reduce((a, b) => a + b, 0);
  const order = parts.map((p, i) => ({ i, frac: p.ms % 60_000 })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (const { i } of order) { if (rest <= 0) break; floors[i] = (floors[i] ?? 0) + 1; rest--; }
  return parts.map((p, i) => ({ entryId: entry.id, employeeId: entry.employee_id, day: p.day, minutes: floors[i] ?? 0, carriedIn: p.day !== firstDay }));
}

/** Dagrapport voor [from, to] (beide dagen inbegrepen). Minuten uit een registratie die op een eerdere dag begon staan apart. */
export function dayReport(entries: RawEntry[], window: { from: string; to: string }): { rows: DayRow[]; open: OpenEntry[]; slices: DaySlice[] } {
  const rows = new Map<string, DayRow>();
  const slices: DaySlice[] = [];
  const open: OpenEntry[] = [];
  for (const entry of entries) {
    if (!entry.clock_out) {
      const day = brusselsDay(entry.clock_in);
      if (day <= window.to) open.push({ entryId: entry.id, employeeId: entry.employee_id, day, clockIn: entry.clock_in });
      continue;
    }
    for (const slice of sliceEntry(entry)) {
      if (slice.day < window.from || slice.day > window.to) continue;
      slices.push(slice);
      const key = `${slice.employeeId}|${slice.day}`;
      const row = rows.get(key) ?? { employeeId: slice.employeeId, day: slice.day, minutes: 0, carriedInMinutes: 0, entryIds: [] };
      row.minutes += slice.minutes;
      if (slice.carriedIn) row.carriedInMinutes += slice.minutes;
      if (!row.entryIds.includes(slice.entryId)) row.entryIds.push(slice.entryId);
      rows.set(key, row);
    }
  }
  const sorted = [...rows.values()].sort((a, b) => a.day.localeCompare(b.day) || a.employeeId.localeCompare(b.employeeId));
  return { rows: sorted, open: open.sort((a, b) => a.clockIn.localeCompare(b.clockIn)), slices };
}

export type WeekBasis = { employeeId: string; weekStart: string; minutes: number; entryIds: string[] };
/** Loonbasis per week: de hele registratie telt in de week van het intikken (regel van de bron). */
export function weekBasis(entries: RawEntry[]): WeekBasis[] {
  const weeks = new Map<string, WeekBasis>();
  for (const entry of entries) {
    if (!entry.clock_out) continue;
    const weekStart = weekStartOf(brusselsDay(entry.clock_in));
    const key = `${entry.employee_id}|${weekStart}`;
    const week = weeks.get(key) ?? { employeeId: entry.employee_id, weekStart, minutes: 0, entryIds: [] };
    week.minutes += entryMinutes(entry);
    week.entryIds.push(entry.id);
    weeks.set(key, week);
  }
  return [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart) || a.employeeId.localeCompare(b.employeeId));
}

/** Verschil met de verwachte uren: uitsluitend per week. Een dag met te weinig uren verlaagt niets zolang de week klopt. */
export function weekDifference(workedMinutes: number, expectedMinutes: number | null) {
  if (expectedMinutes == null) return { surplusMinutes: 0, deficitMinutes: 0 };
  const diff = workedMinutes - expectedMinutes;
  return { surplusMinutes: Math.max(0, diff), deficitMinutes: Math.max(0, -diff) };
}

/** Correctieverzoeken: in behandeling telt niet mee; goedgekeurd telt één keer, via de registratie zelf. */
export function correctionSummary(requests: CorrectionRequest[], entries: RawEntry[]) {
  const ids = new Set(entries.map((e) => e.id));
  const minutes = (r: CorrectionRequest) => entryMinutes({ id: r.id, employee_id: r.employee_id, clock_in: r.clock_in, clock_out: r.clock_out });
  const pending = requests.filter((r) => r.status === "pending").map((r) => ({ id: r.id, employeeId: r.employee_id, day: brusselsDay(r.clock_in), minutes: minutes(r) }));
  const approved = requests.filter((r) => r.status === "approved");
  return {
    pending,
    pendingMinutes: pending.reduce((n, r) => n + r.minutes, 0),
    approvedCounted: approved.filter((r) => r.approved_entry_id != null && ids.has(r.approved_entry_id)).length,
    approvedWithoutEntry: approved.filter((r) => r.approved_entry_id == null || !ids.has(r.approved_entry_id)).map((r) => r.id),
  };
}

const csvCell = (v: string | number) => { const s = String(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Per dag en per registratie, met de exacte nummers: elk bedrag is terug te vinden tot op de registratie. */
export function dayTraceCsv(entries: RawEntry[], window: { from: string; to: string }): string {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const { slices, open } = dayReport(entries, window);
  const lines = [["employee_id", "day", "entry_id", "clock_in", "clock_out", "minutes_on_day", "entry_minutes", "carried_in", "payroll_day", "payroll_week"].join(";")];
  for (const s of [...slices].sort((a, b) => a.day.localeCompare(b.day) || a.employeeId.localeCompare(b.employeeId) || a.entryId.localeCompare(b.entryId))) {
    const e = byId.get(s.entryId);
    if (!e) continue;
    const payrollDay = brusselsDay(e.clock_in);
    lines.push([s.employeeId, s.day, s.entryId, e.clock_in, e.clock_out ?? "", s.minutes, entryMinutes(e), s.carriedIn ? "ja" : "nee", payrollDay, weekStartOf(payrollDay)].map(csvCell).join(";"));
  }
  for (const o of open) lines.push([o.employeeId, o.day, o.entryId, o.clockIn, "", "", "", "nee", o.day, weekStartOf(o.day)].map(csvCell).join(";"));
  return lines.join("\r\n") + "\r\n";
}
