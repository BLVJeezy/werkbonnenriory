/* eslint-disable @typescript-eslint/no-explicit-any */
import { clockEditError, effectTexts, resolveChange, type TimeChange, type TimeEffects } from "./clock-edit";
import { daysBetween, dayShort, type ClockEntry } from "./clock-checks";
import { clockAndDecimal } from "./contractor-month";
import { monthTitle } from "./month-report";
import { loadMonthReport } from "./month-report.server";
import { brusselsDay, weekStartOf } from "./overtime-rules";

const args = (actor: string, change: TimeChange, next: ReturnType<typeof resolveChange>) => ({
  p_actor: actor, p_action: change.action, p_employee: change.employeeId, p_entry: change.action === "add" ? null : change.entry.id,
  p_in: next.clockIn, p_out: next.clockOut, p_expect_in: change.action === "add" ? null : change.entry.clockIn, p_expect_out: change.action === "add" ? null : change.entry.clockOut,
});

export type Figure = { label: string; before: string; after: string };
export type TimePreview = { clockIn: string | null; clockOut: string | null; blocker: string | null; confirm: string[]; notes: string[]; figures: Figure[] };

/** Wat de wijziging doet met dag, week, maand en saldo: dezelfde berekening als het maandrooster, twee keer. Schrijft niets. */
export async function previewTimeChange(db: any, actor: string, change: TimeChange, now = new Date()): Promise<TimePreview> {
  const none = { clockIn: null, clockOut: null, confirm: [], notes: [], figures: [] };
  let next: ReturnType<typeof resolveChange>;
  try { next = resolveChange(change); } catch (e) { return { ...none, blocker: e instanceof Error ? e.message : "Ongeldig uur" }; }
  const { data, error } = await db.rpc("tk_time_entry_check", args(actor, change, next));
  if (error) {
    const known = clockEditError(error, "");
    if (!known.message) throw new Error("De wijziging kon niet worden nagekeken");
    return { ...none, ...next, blocker: known.message };
  }
  const old = change.action === "add" ? null : change.entry;
  const adjust = (entries: ClockEntry[]) => [...entries.filter((e) => e.id !== old?.id), ...(next.clockIn ? [{ id: old?.id ?? "nieuw", clock_in: next.clockIn, clock_out: next.clockOut }] : [])];
  const daysOf = (from: string | null | undefined, to: string | null | undefined) => (from ? daysBetween(brusselsDay(from), brusselsDay(to ? Date.parse(to) - 1 : from)).slice(0, 3) : []);
  const days = [...new Set([...daysOf(old?.clockIn, old?.clockOut), ...daysOf(next.clockIn, next.clockOut)])].sort();
  const weeks = [...new Set(days.map(weekStartOf))], months = [...new Set(days.map((d) => d.slice(0, 7)))];
  const loaded = await Promise.all(months.map(async (month) => ({ month, before: await loadMonthReport(db, change.employeeId, month, now), after: await loadMonthReport(db, change.employeeId, month, now, adjust) })));
  const figures: Figure[] = [], notes: string[] = [];
  const add = (label: string, before: number | null | undefined, after: number | null | undefined, always = false) => {
    const show = (n: number | null | undefined) => (n == null ? "nog niet bepaald" : clockAndDecimal(n));
    if (always || before !== after) figures.push({ label, before: show(before), after: show(after) });
  };
  const pick = (want: string) => loaded.find((l) => l.month === want) ?? loaded[0]!;
  for (const day of days) {
    const { before, after } = pick(day.slice(0, 7)), of = (r: typeof before) => (r.report.weeks as { days: { date: string; workedMinutes?: number; worked?: number }[] }[]).flatMap((w) => w.days).find((d) => d.date === day);
    add(`Gewerkt op ${dayShort(day)}`, of(before)?.workedMinutes ?? of(before)?.worked, of(after)?.workedMinutes ?? of(after)?.worked, true);
  }
  for (const week of weeks) {
    const { before, after } = pick(days.find((d) => weekStartOf(d) === week)!.slice(0, 7)), name = `Week van ${dayShort(week)}`;
    if (before.kind === "employee" && after.kind === "employee") {
      const a = before.report.weeks.find((w) => w.weekStart === week), b = after.report.weeks.find((w) => w.weekStart === week);
      add(`${name}: gewerkt`, a?.full.workedMinutes, b?.full.workedMinutes, true); add(`${name}: overuren`, a?.overMinutes, b?.overMinutes); add(`${name}: te weinig`, a?.shortMinutes, b?.shortMinutes);
    } else if (before.kind === "contractor" && after.kind === "contractor") {
      const a = before.report.weeks.find((w) => w.weekStart === week)?.full, b = after.report.weeks.find((w) => w.weekStart === week)?.full;
      add(`${name}: gewerkt`, a?.worked, b?.worked, true);
      for (const [label, key] of [["daguren", "day"], ["nachturen", "evening"], ["weekend", "weekend"], ["feestdag", "holiday"], ["waarvan op een feestdag", "oldHoliday"]] as const) add(`${name}: ${label}`, a?.[key], b?.[key]);
    }
  }
  for (const { month, before, after } of loaded) {
    if (before.kind === "employee" && after.kind === "employee") add(`Gewerkt in ${monthTitle(month)}`, before.report.month_totals.workedMinutes, after.report.month_totals.workedMinutes, true);
    else if (before.kind === "contractor" && after.kind === "contractor") add(`Gewerkt in ${monthTitle(month)}`, before.report.totals.worked, after.report.totals.worked, true);
    const had = new Set(before.report.warnings.map((w) => w.text));
    notes.push(...after.report.warnings.filter((w) => w.level === "check" && !had.has(w.text)).map((w) => w.text));
  }
  const first = loaded[0];
  if (first?.before.kind === "employee" && first.after.kind === "employee") add("Openstaande overuren", first.before.report.balance?.balanceMinutes, first.after.report.balance?.balanceMinutes, !!first.before.report.balance);
  else notes.push("Het te factureren bedrag in het uittreksel volgt de nieuwe tijd.");
  const effects = effectTexts(data as TimeEffects);
  return { ...next, blocker: null, confirm: effects.confirm, notes: [...new Set([...effects.notes, ...notes])], figures };
}

/** Bewaart precies één wijziging met reden en logboek; de databank controleert alles opnieuw in dezelfde stap. */
export async function saveTimeChange(db: any, actor: string, change: TimeChange, reason: string, confirmed: boolean) {
  const { data, error } = await db.rpc("tk_admin_time_entry", { ...args(actor, change, resolveChange(change)), p_reason: reason, p_confirmed: confirmed });
  if (error) throw clockEditError(error, "Bewaren mislukt. Er is niets gewijzigd.");
  if (!data.ok) throw new Error(`Bevestig eerst: ${effectTexts(data.effects).confirm.join(" ")}`);
  return { id: data.id as string };
}

export async function reviewTimeRequest(db: any, actor: string, input: { id: string; approve: boolean; note: string; confirmed: boolean }): Promise<{ ok: true } | { ok: false; confirm: string[] }> {
  const { data, error } = await db.rpc("tk_review_time_entry_request", { p_actor: actor, p_id: input.id, p_action: input.approve ? "approve" : "reject", p_note: input.note, p_confirmed: input.confirmed });
  if (error) throw clockEditError(error, "Beoordeling opslaan mislukt");
  return data.ok ? { ok: true } : { ok: false, confirm: effectTexts(data.effects).confirm };
}

export type TimeChangeRow = { id: string; action: "add" | "change" | "delete"; before: { clockIn: string; clockOut: string | null } | null; after: { clockIn: string; clockOut: string | null } | null; reason: string; request: boolean; actor: string; at: string };

/** Logboek van één medewerker, nieuwste eerst. */
export async function listTimeChanges(db: any, employeeId: string): Promise<TimeChangeRow[]> {
  const { data, error } = await db.from("tk_time_entry_changes").select("id, action, before_row, after_row, reason, request_id, actor, created_at").eq("employee_id", employeeId).order("created_at", { ascending: false }).order("id").limit(500);
  if (error) throw new Error("Het logboek kon niet worden geladen");
  const actors = [...new Set((data as any[]).map((r) => String(r.actor)))];
  const people = actors.length ? await db.from("tk_employees").select("user_id, name").in("user_id", actors) : { data: [] };
  const names = new Map<string, string>(((people.data ?? []) as any[]).map((p) => [p.user_id, p.name]));
  for (const id of actors.filter((a) => !names.has(a))) {
    const user = await db.auth?.admin?.getUserById(id).catch(() => null);
    names.set(id, user?.data?.user?.email ?? "Beheerder");
  }
  const row = (r: any) => (r ? { clockIn: r.clock_in as string, clockOut: r.clock_out as string | null } : null);
  return (data as any[]).map((r) => ({ id: r.id, action: r.action, before: row(r.before_row), after: row(r.after_row), reason: r.reason, request: r.request_id != null, actor: names.get(r.actor) ?? "Beheerder", at: r.created_at }));
}
