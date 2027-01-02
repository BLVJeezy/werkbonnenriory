/**
 * Gedeelde basisregels van de overurenberekening (Belgische tijd): het rooster per weekdag en het urenregime
 * dat in een week geldt. `buildOvertime` (saldo, loon) en het maandrooster gebruiken exact dezelfde regels.
 */
export type DailySchedule = Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", number>;
export const SCHEDULE_KEYS: (keyof DailySchedule)[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

const BRUSSELS_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" });
/** Kalenderdag (jjjj-mm-dd) in Belgische tijd. */
export const brusselsDay = (instant: string | number | Date) => BRUSSELS_DATE.format(new Date(instant));

export function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/**
 * Hoe het dossier overuren wil tellen. `daily` geldt alleen als het uitdrukkelijk bewaard is; zonder keuze is het per week.
 */
export type OvertimeMode = "daily" | "weekly";
export const storedMode = (value: unknown): OvertimeMode => (value === "daily" ? "daily" : "weekly");
/**
 * Regel van Riory (het eerste bedrijf): het interne saldo van een werknemer telt altijd per week, ook als er nog "per dag" bewaard staat.
 * Andere bedrijven en onderaannemers houden hun eigen keuze. Loon en feestdagloon gebruiken deze regel niet.
 */
export const balanceMode = (stored: OvertimeMode, { home, contractor }: { home: boolean; contractor: boolean }): OvertimeMode => (home && !contractor ? "weekly" : stored);

/** Maandag van de week waarin de kalenderdag valt. */
export function weekStartOf(day: string) {
  return addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

export function normalizeSchedule(value: unknown, weeklyHours: number | null): { schedule: DailySchedule; personal: boolean } {
  const raw = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const valid = raw && SCHEDULE_KEYS.every((key) => Number.isFinite(Number(raw[key])) && Number(raw[key]) >= 0);
  if (valid) {
    return {
      schedule: Object.fromEntries(SCHEDULE_KEYS.map((key) => [key, Number(raw[key])])) as DailySchedule,
      personal: true,
    };
  }
  const weekdayHours = (weeklyHours ?? 0) / 5;
  return { schedule: { mon: weekdayHours, tue: weekdayHours, wed: weekdayHours, thu: weekdayHours, fri: weekdayHours, sat: 0, sun: 0 }, personal: false };
}

export type HoursRegime = { weeklyHours: number | null; expectedMinutes: number | null; schedule: DailySchedule; personal: boolean };
export type HoursHistoryRow = { weekly_hours: number | string | null; daily_schedule: unknown; effective_from: string; created_at?: string | null };

export function toRegime(weeklyHours: number | null, dailySchedule: unknown): HoursRegime {
  const { schedule, personal } = normalizeSchedule(dailySchedule, weeklyHours);
  return { weeklyHours, expectedMinutes: weeklyHours != null ? Math.round(weeklyHours * 60) : null, schedule, personal };
}

/**
 * Weekregel voor onderaannemers, ongewijzigd: het laatste rooster dat in of vóór die week inging, geldt voor de hele week.
 * Werknemers volgen `scheduleByDay`.
 */
export function regimeForWeek(history: HoursHistoryRow[], current: HoursRegime, weekStart: string): HoursRegime {
  const weekEnd = addDays(weekStart, 6);
  let applicable = current;
  for (const row of [...history].sort((a, b) => String(a.effective_from).localeCompare(String(b.effective_from)))) {
    if (String(row.effective_from) > weekEnd) break;
    applicable = toRegime(row.weekly_hours == null ? null : Number(row.weekly_hours), row.daily_schedule);
  }
  return applicable;
}

/** Van oud naar nieuw; bij dezelfde ingangsdatum geldt wat het laatst bewaard is. */
export const sortHistory = <T extends { effective_from?: string; created_at?: string | null }>(history: T[]): T[] =>
  [...history].sort((a, b) => String(a.effective_from ?? "").localeCompare(String(b.effective_from ?? "")) || String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));

/**
 * Het rooster van elke dag volgens de ingangsdatum. `gap` zegt waarom er geen is:
 *  - `unknown`: er is een historiek, maar niet voor deze dag;
 *  - `split`: variabel rooster dat midden in de week wijzigt zonder dagrooster, zodat de weekuren niet over de dagen te verdelen zijn.
 */
export function scheduleByDay(history: HoursHistoryRow[], current: HoursRegime, mode: OvertimeMode, employed: (day: string) => boolean) {
  const rows = sortHistory(history).map((row) => ({ from: String(row.effective_from), regime: toRegime(row.weekly_hours == null ? null : Number(row.weekly_hours), row.daily_schedule) }));
  const regimeOn = (day: string): HoursRegime | null => (rows.length ? rows.filter((row) => row.from <= day).at(-1)?.regime ?? null : current);
  const split = new Map<string, boolean>();
  const isSplit = (day: string) => {
    if (mode !== "weekly" || rows.length < 2) return false;
    const week = weekStartOf(day);
    let value = split.get(week);
    if (value == null) {
      const regimes = SCHEDULE_KEYS.map((_, i) => addDays(week, i)).filter(employed).map(regimeOn);
      value = new Set(regimes.map((r) => JSON.stringify(r))).size > 1 && regimes.some((r) => r != null && !r.personal);
      split.set(week, value);
    }
    return value;
  };
  return (day: string): { minutes: number | null; gap: "unknown" | "split" | null } => {
    if (!employed(day)) return { minutes: 0, gap: null };
    const regime = regimeOn(day);
    if (!regime) return { minutes: null, gap: "unknown" };
    if (isSplit(day)) return { minutes: null, gap: "split" };
    const key = SCHEDULE_KEYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7] ?? "mon";
    return { minutes: regime.expectedMinutes == null ? null : Math.round(regime.schedule[key] * 60), gap: null };
  };
}
