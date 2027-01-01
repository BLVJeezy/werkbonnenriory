/* eslint-disable @typescript-eslint/no-explicit-any */
import { buildOvertime } from "./hr.functions";
import { employeeOfSession } from "./notices.server";
import { assertReliable } from "./overtime-weeks";
import { sniffDocumentType, unsafePdf } from "./document-type";
import { leaveError, MAX_SICK_NOTE_BYTES, type LeaveInput, type SickNoteInput, type SickReportInput, type SickResult } from "./leave";
import { fetchAll } from "@/lib/fetch-all";
import { daysBetween } from "./clock-checks";
import { scheduleByDay, toRegime } from "./overtime-rules";
import { paidHolidayDates } from "./paid-holidays";

const BUCKET = "tikklok-documents";
export type StaffProfile = { weekly_hours: number | string | null; employment_start_date: string | null; daily_schedule: unknown; overtime_calculation_mode: string | null; is_contractor: boolean } | null;

/** De actieve medewerker achter de aangemelde login, met een verbinding die tot het eigen bedrijf beperkt is. Nooit een ID uit de aanvraag. */
export async function staffOfSession(context: { supabase: unknown; userId: string }) {
  const session = await employeeOfSession(context.supabase, context.userId);
  if (!session) return null;
  const db: any = await (await import("@/lib/tenant.server")).adminDbForUser(context.userId);
  const [employee, profile] = await Promise.all([
    db.from("tk_employees").select("id, name").eq("id", session.id).eq("active", true).maybeSingle(),
    db.from("tk_employee_profiles").select("weekly_hours, employment_start_date, daily_schedule, overtime_calculation_mode, is_contractor").eq("employee_id", session.id).maybeSingle(),
  ]);
  if (employee.error || profile.error) throw new Error("Je gegevens konden niet geladen worden");
  if (!employee.data) return null;
  return { employee: session, profile: profile.data as StaffProfile, contractor: !!profile.data?.is_contractor, db };
}

/** Zelfde berekening en dezelfde dossiergegevens als Overuren en het maandrooster van de beheerder. */
export const overtimeFor = (db: any, employeeId: string, profile: StaffProfile, allWeeks = false) => buildOvertime(
  db, employeeId, profile?.weekly_hours == null ? null : Number(profile.weekly_hours), profile?.employment_start_date ?? null,
  profile?.daily_schedule ?? null, profile?.overtime_calculation_mode === "weekly" ? "weekly" : "daily", allWeeks,
);

export async function submitLeave(db: any, employeeId: string, profile: StaffProfile, input: LeaveInput) {
  let available: number | null = null;
  if (input.requestType === "overtime_recovery") {
    const overtime = await overtimeFor(db, employeeId, profile);
    assertReliable(overtime.suspect, "Recuperatie aanvragen");
    available = overtime.balanceMinutes;
  }
  const { data, error } = await db.rpc("tk_submit_leave_request", {
    p_id: input.id, p_employee: employeeId, p_type: input.requestType, p_start: input.startsOn, p_end: input.endsOn, p_hours: input.hours, p_note: input.note, p_available_minutes: available,
  });
  if (error) throw leaveError(error, "Aanvraag versturen mislukt");
  return data as { id: string; status: string; stored: boolean };
}

/** Controleert een opgeladen bestand op de inhoud zelf, niet op de naam of wat het toestel meldt. */
export async function readUpload(contentBase64: string) {
  const bytes = Buffer.from(contentBase64, "base64");
  if (!bytes.byteLength) throw new Error("Bestand is leeg");
  if (bytes.byteLength > MAX_SICK_NOTE_BYTES) throw new Error("Bestand is groter dan 8 MB");
  const mime = sniffDocumentType(bytes);
  if (!mime) throw new Error("Alleen een foto (JPEG, PNG, WebP, HEIC) of een pdf kan worden opgeladen");
  if (mime === "application/pdf" && unsafePdf(bytes)) throw new Error("Deze pdf is beveiligd of bevat actieve inhoud. Maak een foto van het document en laad die op.");
  return { bytes, mime, ext: mime === "application/pdf" ? "pdf" : mime.slice(6) };
}

/** Zet een bestand privé klaar en laat `record` het vastleggen. Lukt dat niet, dan blijft er geen los bestand achter. */
export async function storePrivately<T extends { stored: boolean }>(db: any, path: string, file: { bytes: Buffer; mime: string }, record: () => Promise<T>): Promise<T> {
  const files = db.storage.from(BUCKET);
  const { error: uploadError } = await files.upload(path, file.bytes, { contentType: file.mime, upsert: false });
  if (uploadError) throw new Error("Uploaden mislukt. Er is niets bewaard.");
  const discard = async () => { const { error } = await files.remove([path]); if (error) console.error("los personeelsbestand niet opgeruimd", path); };
  let result: T;
  try { result = await record(); } catch (error) {
    // Een weggevallen antwoord kan toch bewaard zijn: alleen een bestand zonder dossierregel mag weg.
    const known = await db.from("tk_employee_documents").select("id").eq("storage_path", path).maybeSingle();
    if (!known.error && !known.data) await discard();
    throw error;
  }
  if (!result.stored) await discard();
  return result;
}

const sickRpc = async (db: any, employeeId: string, input: { id: string; startsOn: string; endsOn: string }, extra: Record<string, unknown>, fallback: string) => {
  const { data, error } = await db.rpc("tk_submit_leave_request", { p_id: input.id, p_employee: employeeId, p_type: "sick", p_start: input.startsOn, p_end: input.endsOn, p_hours: null, p_note: null, ...extra });
  if (error) throw leaveError(error, fallback);
  return data as SickResult;
};

/** Ziekmelding zonder briefje: wacht op de beheerder en registreert zelf nog niets. */
export const submitSickReport = (db: any, employeeId: string, input: SickReportInput) => sickRpc(db, employeeId, input, { p_note: input.note }, "Ziekmelding versturen mislukt. Probeer opnieuw.");

/** Bewaart het briefje privé en legt het in één stap vast bij de ziekteperiode. */
export async function submitSickNote(db: any, employeeId: string, input: SickNoteInput) {
  const file = await readUpload(input.contentBase64);
  const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(file.bytes)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const path = `${employeeId}/ziektebriefje/${crypto.randomUUID()}.${file.ext}`;
  return storePrivately(db, path, file, () => sickRpc(db, employeeId, input, { p_document: { path, name: input.fileName, mime: file.mime, size: file.bytes.byteLength, sha256 } }, "Ziektebriefje bewaren mislukt. Probeer opnieuw."));
}

/** Welke dagen van een periode volgens het rooster werkdagen zijn. `null` als het rooster niet vaststaat; feestdagen en vrije dagen tellen niet mee. */
export async function plannedWork(db: any, employeeIds: string[]) {
  const ids = [...new Set(employeeIds)];
  if (!ids.length) return () => null;
  const [profiles, history, payroll] = await Promise.all([
    db.from("tk_employee_profiles").select("employee_id, weekly_hours, daily_schedule, employment_start_date, overtime_calculation_mode").in("employee_id", ids),
    fetchAll<any>((a, b) => db.from("tk_employee_hours_history").select("id, employee_id, weekly_hours, daily_schedule, effective_from, created_at").in("employee_id", ids).order("id").range(a, b)),
    db.from("tk_payroll_profiles").select("employee_id, holiday_parameters").in("employee_id", ids),
  ]);
  if (profiles.error || payroll.error) throw new Error("Roosters konden niet geladen worden");
  return (employeeId: string, from: string, to: string): string[] | null => {
    const profile = profiles.data.find((p: any) => p.employee_id === employeeId);
    if (!profile || profile.weekly_hours == null) return null;
    const start = profile.employment_start_date;
    const on = scheduleByDay(history.filter((h) => h.employee_id === employeeId), toRegime(Number(profile.weekly_hours), profile.daily_schedule), profile.overtime_calculation_mode === "weekly" ? "weekly" : "daily", (d) => !start || d >= start);
    const params = payroll.data.find((p: any) => p.employee_id === employeeId)?.holiday_parameters;
    const holiday = paidHolidayDates(Array.isArray(params) ? params : []);
    const days = daysBetween(from, to).map((day) => ({ day, ...on(day) }));
    return days.some((d) => d.gap) ? null : days.filter((d) => (d.minutes ?? 0) > 0 && !holiday(d.day)).map((d) => d.day);
  };
}
