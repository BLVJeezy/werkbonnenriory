/* eslint-disable @typescript-eslint/no-explicit-any */
import { fetchAll } from "@/lib/fetch-all";
import { leaveError } from "./leave";
import { readUpload, staffOfSession, storePrivately } from "./leave.server";
import { clockEditError } from "./clock-edit";
import type { HourRequestInput, OwnDocumentInput, SignContractInput } from "./dossier";

type Session = { supabase: unknown; userId: string };
type Person = NonNullable<Awaited<ReturnType<typeof staffOfSession>>>;

/** De actieve medewerker of onderaannemer achter de login; een ploeglogin of inactieve medewerker komt hier niet door. */
export async function requirePerson(context: Session): Promise<Person> {
  const me = await staffOfSession(context);
  if (!me) throw leaveError({ message: "TKL_NOT_ACTIVE" }, "");
  return me;
}

// ---- Vergeten uren aanvragen ----

export type HourRequest = { id: string; clockIn: string; clockOut: string; note: string | null; status: string; reply: string | null; createdAt: string };

export async function loadHourRequests(db: any, employeeId: string): Promise<HourRequest[]> {
  const rows = await fetchAll<any>((a, b) => db.from("tk_time_entry_requests").select("id, clock_in, clock_out, note, status, review_note, created_at").eq("employee_id", employeeId).order("created_at", { ascending: false }).order("id").range(a, b)).catch(() => { throw new Error("Je urenaanvragen konden niet geladen worden"); });
  return rows.map((r) => ({ id: r.id, clockIn: r.clock_in, clockOut: r.clock_out, note: r.note, status: r.status, reply: r.review_note, createdAt: r.created_at }));
}

/** Eigen registraties waarvan het uittikken ontbreekt. */
export async function loadOpenEntries(db: any, employeeId: string): Promise<{ id: string; clockIn: string }[]> {
  const { data, error } = await db.from("tk_time_entries").select("id, clock_in").eq("employee_id", employeeId).is("clock_out", null).order("clock_in").order("id");
  if (error) throw new Error("Je open registraties konden niet geladen worden");
  return (data as any[]).map((r) => ({ id: r.id, clockIn: r.clock_in }));
}

/** Dient uren in ter goedkeuring; de klok en de bestaande registraties blijven zoals ze zijn tot de beheerder beslist. */
export async function submitHourRequest(me: Person, input: HourRequestInput): Promise<{ stored: boolean; overlaps: boolean }> {
  const { data, error } = await me.db.rpc("tk_submit_time_entry_request", { p_id: input.id, p_employee: me.employee.id, p_in: input.clockIn, p_out: input.clockOut, p_note: input.note, p_entry: input.entryId ?? null });
  if (error) throw clockEditError(error, "Aanvraag versturen mislukt");
  return data;
}

// ---- Dossier ----

const CONTRACT_FIELDS = "id, contract_type, status, job_title, starts_on, ends_on, body, employer_signed_name, employer_signed_at, employer_signature_image, employee_signed_name, employee_signed_at, employee_signature_image, created_at, updated_at";
export type DossierContract = {
  id: string; contract_type: string; status: string; job_title: string | null; starts_on: string | null; ends_on: string | null; body: string;
  employer_signed_name: string | null; employer_signed_at: string | null; employer_signature_image: string | null;
  employee_signed_name: string | null; employee_signed_at: string | null; employee_signature_image: string | null; created_at: string; updated_at: string;
};
export type PayCalculation = { month: string; paid: boolean; workedMinutes: number; gross: number; rsz: number; tax: number; net: number; payable: number; advances: number; savedMinutes: number };
export type DossierProfile = { jobTitle: string | null; department: string | null; contractType: string | null; startDate: string | null; weeklyHours: number | null; email: string | null; phone: string | null };

/** Een contract is zichtbaar als het ter ondertekening klaarstaat, als de medewerker het zelf ondertekende, of als de beheerder het deelt. */
async function contractsOf(db: any, employeeId: string): Promise<DossierContract[]> {
  const { data, error } = await db.from("tk_employment_contracts").select(CONTRACT_FIELDS).eq("employee_id", employeeId).in("status", ["awaiting_signature", "signed"]).order("created_at", { ascending: false });
  if (error) throw new Error("Je contracten konden niet geladen worden");
  const signed = (data as DossierContract[]).filter((c) => c.status !== "awaiting_signature" && !c.employee_signed_at).map((c) => c.id);
  const shares = signed.length ? await db.from("tk_employee_contract_shares").select("contract_id").in("contract_id", signed) : { data: [], error: null };
  if (shares.error) throw new Error("Je contracten konden niet geladen worden");
  const shared = new Set((shares.data as { contract_id: string }[]).map((s) => s.contract_id));
  return (data as DossierContract[]).filter((c) => !signed.includes(c.id) || shared.has(c.id));
}

/** De bewaarde loonberekeningen zoals ze toen gemaakt zijn; hier wordt niets herrekend. */
async function calculationsOf(db: any, employeeId: string): Promise<PayHistory> {
  const [rows, settings] = await Promise.all([
    fetchAll<any>((a, b) => db.from("tk_payroll_runs").select("period_month, gross, rsz_employee, bv, net, worked_minutes, paid_at, snapshot").eq("employee_id", employeeId).order("period_month", { ascending: false }).range(a, b)),
    db.from("tk_payroll_settings").select("disclaimer").limit(1).maybeSingle(),
  ]).catch(() => { throw new Error("Je loonberekeningen konden niet geladen worden"); });
  if (settings.error) throw new Error("Je loonberekeningen konden niet geladen worden");
  return {
    disclaimer: settings.data?.disclaimer ?? "",
    rows: rows.map((r) => ({
      month: String(r.period_month).slice(0, 7), paid: r.paid_at != null, workedMinutes: Number(r.worked_minutes), gross: Number(r.gross), rsz: Number(r.rsz_employee), tax: Number(r.bv), net: Number(r.net),
      payable: Number(r.snapshot?.breakdown?.payable ?? r.net), advances: Number(r.snapshot?.breakdown?.advances ?? 0), savedMinutes: Number(r.snapshot?.bankedOvertimeMinutes ?? 0),
    })),
  };
}

type PayHistory = { disclaimer: string; rows: PayCalculation[] };
export type MyDossier = { kind: "none" } | { kind: "contractor"; calculations: PayHistory } | { kind: "employee"; name: string; calculations: PayHistory; contracts: DossierContract[]; profile: DossierProfile | null };

export async function loadMyDossier(context: Session): Promise<MyDossier> {
  const me = await staffOfSession(context);
  if (!me) return { kind: "none" };
  const calculations = await calculationsOf(me.db, me.employee.id);
  // Zoals aan de oude tikklok: het personeelsdossier is er voor vaste medewerkers.
  if (me.contractor) return { kind: "contractor", calculations };
  const [contracts, profile] = await Promise.all([
    contractsOf(me.db, me.employee.id),
    me.db.from("tk_employee_profiles").select("job_title, department, contract_type, employment_start_date, weekly_hours, email, phone").eq("employee_id", me.employee.id).maybeSingle(),
  ]);
  if (profile.error) throw new Error("Je dossier kon niet geladen worden");
  const p = profile.data;
  return {
    kind: "employee", name: me.employee.name, calculations, contracts,
    profile: p ? { jobTitle: p.job_title, department: p.department, contractType: p.contract_type, startDate: p.employment_start_date, weeklyHours: p.weekly_hours == null ? null : Number(p.weekly_hours), email: p.email, phone: p.phone } : null,
  };
}

/** Tekent alleen het eigen, openstaande contract en alleen in de versie die de medewerker las. */
export async function signOwnContract(me: Person, input: SignContractInput) {
  const { data, error } = await me.db.from("tk_employment_contracts").update({
    status: "signed", employee_signed_name: input.fullName, employee_signature_image: input.signatureImage, employee_signed_at: new Date().toISOString(), employee_signed_device: "Mijn werk",
  }).eq("id", input.id).eq("employee_id", me.employee.id).eq("status", "awaiting_signature").is("employee_signed_at", null).eq("updated_at", input.version).select("id");
  if (error) throw new Error("Ondertekenen mislukt");
  if (!data?.length) throw new Error("Dit contract is intussen gewijzigd of al ondertekend. Vernieuw de pagina en lees het opnieuw.");
  return { ok: true as const };
}

/** Bewaart een eigen document privé en deelt het meteen met de medewerker zelf, zodat die het kan terugvinden. */
export async function storeOwnDocument(db: any, employeeId: string, userId: string | null, input: OwnDocumentInput) {
  const { data: known, error: readError } = await db.from("tk_employee_documents").select("id, employee_id").eq("id", input.id).maybeSingle();
  if (readError || (known && known.employee_id !== employeeId)) throw new Error("Document opladen mislukt");
  const share = async () => {
    const { error } = await db.from("tk_employee_document_shares").upsert({ document_id: input.id, shared_by: userId }, { onConflict: "document_id", ignoreDuplicates: true });
    if (error) throw new Error("Document is bewaard, maar staat nog niet in je lijst. Probeer opnieuw.");
  };
  if (known) { await share(); return { stored: false }; }
  const file = await readUpload(input.contentBase64);
  const path = `${employeeId}/eigen/${crypto.randomUUID()}.${file.ext}`;
  const result = await storePrivately(db, path, file, async () => {
    const { error } = await db.from("tk_employee_documents").insert({ id: input.id, employee_id: employeeId, title: input.title, document_type: input.documentType, storage_path: path, file_name: input.fileName, mime_type: file.mime, file_size: file.bytes.byteLength, expires_on: input.expiresOn });
    if (error) throw new Error("Document opladen mislukt");
    return { stored: true };
  });
  await share();
  return result;
}

