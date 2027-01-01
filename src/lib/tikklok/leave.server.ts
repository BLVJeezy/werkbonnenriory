/* eslint-disable @typescript-eslint/no-explicit-any */
import { buildOvertime } from "./hr.functions";
import { employeeOfSession } from "./notices.server";
import { assertReliable } from "./overtime-weeks";
import { sniffDocumentType, unsafePdf } from "./document-type";
import { leaveError, MAX_SICK_NOTE_BYTES, type LeaveConflicts, type LeaveInput, type SickNoteInput } from "./leave";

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

/** Bewaart het briefje privé en legt het in één stap vast bij de aanvraag. Lukt dat niet, dan blijft er geen los bestand achter. */
export async function submitSickNote(db: any, employeeId: string, input: SickNoteInput) {
  const bytes = Buffer.from(input.contentBase64, "base64");
  if (!bytes.byteLength) throw new Error("Bestand is leeg");
  if (bytes.byteLength > MAX_SICK_NOTE_BYTES) throw new Error("Bestand is groter dan 8 MB");
  const mime = sniffDocumentType(bytes);
  if (!mime) throw new Error("Alleen een foto (JPEG, PNG, WebP, HEIC) of een pdf kan worden opgeladen");
  if (mime === "application/pdf" && unsafePdf(bytes)) throw new Error("Deze pdf is beveiligd of bevat actieve inhoud. Maak een foto van het briefje en laad die op.");
  const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ext = mime === "application/pdf" ? "pdf" : mime.slice(6);
  const path = `${employeeId}/ziektebriefje/${crypto.randomUUID()}.${ext}`;
  const files = db.storage.from(BUCKET);
  const { error: uploadError } = await files.upload(path, bytes, { contentType: mime, upsert: false });
  if (uploadError) throw new Error("Uploaden mislukt. Er is niets bewaard.");
  const discard = async () => { const { error } = await files.remove([path]); if (error) console.error("los ziektebriefje niet opgeruimd", path); };
  const { data, error } = await db.rpc("tk_submit_leave_request", {
    p_id: input.id, p_employee: employeeId, p_type: "sick", p_start: input.startsOn, p_end: input.endsOn, p_hours: null, p_note: null,
    p_document: { path, name: input.fileName, mime, size: bytes.byteLength, sha256 },
  });
  if (error) {
    // Een weggevallen antwoord kan toch bewaard zijn: alleen een bestand zonder dossierregel mag weg.
    const known = await db.from("tk_employee_documents").select("id").eq("storage_path", path).maybeSingle();
    if (!known.error && !known.data) await discard();
    throw leaveError(error, "Ziektebriefje bewaren mislukt. Probeer opnieuw.");
  }
  const result = data as { id: string; status: string; stored: boolean; conflicts?: LeaveConflicts };
  if (!result.stored) await discard();
  return result;
}
