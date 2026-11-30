import {
  EMPLOYEE_DOCUMENT_BUCKET,
  EMPLOYEE_DOWNLOAD_SECONDS,
  PORTAL_NOT_READY,
  clockErrorMessage,
  isMissingPortalFunction,
  type HoursEntry,
  type PortalError,
} from "./employee-portal";

type Result<T> = PromiseLike<{ data: T | null; error: PortalError }>;

/**
 * The signed-in user's own database client (RLS as that user). Every portal read and the clock
 * go through database functions that derive the employee from the verified session, so no
 * function here takes an employee ID.
 */
export type PortalClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => Result<unknown>;
  storage: {
    from: (bucket: string) => {
      createSignedUrl: (path: string, seconds: number, options?: { download?: string | boolean }) => Result<{ signedUrl: string }>;
    };
  };
};

export const asPortalClient = (client: unknown) => client as PortalClient;

function fail(error: PortalError, fallback: string): never {
  throw new Error(isMissingPortalFunction(error) ? PORTAL_NOT_READY : fallback);
}

export type MyWork =
  | { status: "ok"; name: string; openClockIn: string | null }
  | { status: "none" }
  | { status: "unavailable" };

export async function loadMyWork(client: PortalClient): Promise<MyWork> {
  const { data, error } = await client.rpc("tk_my_work");
  if (error) {
    if (isMissingPortalFunction(error)) return { status: "unavailable" };
    throw new Error("Je gegevens konden niet geladen worden");
  }
  const row = data as { name?: string; open_clock_in?: string | null } | null;
  if (!row?.name) return { status: "none" };
  return { status: "ok", name: row.name, openClockIn: row.open_clock_in ?? null };
}

export async function clockMe(client: PortalClient, action: "in" | "out") {
  const { data, error } = await client.rpc("tk_my_clock", { p_action: action });
  if (error) throw new Error(clockErrorMessage(error));
  const row = data as { action: "in" | "out"; clock_in: string; clock_out?: string };
  return { action: row.action, clockIn: row.clock_in, clockOut: row.clock_out ?? null };
}

export async function loadMyHours(client: PortalClient, window: { from: string; to: string }): Promise<HoursEntry[]> {
  const { data, error } = await client.rpc("tk_my_hours", { p_from: window.from, p_to: window.to });
  if (error) fail(error, "Je uren konden niet geladen worden");
  return ((data as HoursEntry[] | null) ?? []).map((e) => ({ id: e.id, clock_in: e.clock_in, clock_out: e.clock_out }));
}

export type MyDocument = { id: string; title: string; document_type: string; file_name: string; mime_type: string; file_size: number; expires_on: string | null; created_at: string };
export type MyContract = {
  id: string; contract_type: string; status: string; job_title: string | null; starts_on: string | null; ends_on: string | null; body: string;
  employer_signed_name: string | null; employer_signed_at: string | null; employee_signed_name: string | null; employee_signed_at: string | null; created_at: string;
};

export async function loadMyFiles(client: PortalClient): Promise<{ documents: MyDocument[]; contracts: MyContract[] }> {
  const [docs, contracts] = await Promise.all([client.rpc("tk_my_documents"), client.rpc("tk_my_contracts")]);
  if (docs.error) fail(docs.error, "Je documenten konden niet geladen worden");
  if (contracts.error) fail(contracts.error, "Je contracten konden niet geladen worden");
  return {
    documents: ((docs.data as MyDocument[] | null) ?? []).map((d) => ({ ...d, file_size: Number(d.file_size) })),
    contracts: (contracts.data as MyContract[] | null) ?? [],
  };
}

/**
 * One short-lived download link for a document that is the caller's own and was shared by the admin.
 * The database decides that (a foreign or unshared ID returns no row) and the storage policy checks
 * it again when the link is signed; the storage path never leaves the server.
 */
export async function myDocumentUrl(client: PortalClient, documentId: string): Promise<{ url: string }> {
  const { data, error } = await client.rpc("tk_my_document_file", { p_document_id: documentId });
  if (error) fail(error, "Document kon niet geopend worden");
  const row = ((data as { storage_path: string; file_name: string }[] | null) ?? [])[0];
  if (!row?.storage_path) throw new Error("Document niet gevonden");
  const signed = await client.storage
    .from(EMPLOYEE_DOCUMENT_BUCKET)
    .createSignedUrl(row.storage_path, EMPLOYEE_DOWNLOAD_SECONDS, { download: row.file_name });
  if (signed.error || !signed.data?.signedUrl) throw new Error("Document kon niet geopend worden");
  return { url: signed.data.signedUrl };
}

// ---------------------------------------------------------------------------
// Admin side
// ---------------------------------------------------------------------------

type Rows<T> = PromiseLike<{ data: T | null; error: PortalError }>;
/* eslint-disable @typescript-eslint/no-explicit-any */
export type LooseClient = { from: (table: string) => any; rpc: (fn: string, args?: Record<string, unknown>) => Rows<unknown> };
/* eslint-enable @typescript-eslint/no-explicit-any */
export const asLooseClient = (client: unknown) => client as LooseClient;

export async function assertPortalAdmin(client: LooseClient, userId: string) {
  const { data, error } = await client.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (error || data !== true) throw new Error("Alleen de beheerder kan dit doen");
}

/** IDs of this employee's documents that are visible to the employee. Runs as the admin, under RLS. */
export async function listDocumentShares(adminClient: LooseClient, employeeId: string): Promise<{ ready: boolean; documentIds: string[] }> {
  const { data: docs, error: docError } = await adminClient.from("tk_employee_documents").select("id").eq("employee_id", employeeId);
  if (docError) throw new Error("Documenten konden niet geladen worden");
  const docIds = ((docs as { id: string }[] | null) ?? []).map((d) => d.id);
  if (docIds.length === 0) return { ready: true, documentIds: [] };
  const { data, error } = await adminClient.from("tk_employee_document_shares").select("document_id").in("document_id", docIds);
  if (error) {
    if (isMissingPortalFunction(error)) return { ready: false, documentIds: [] };
    throw new Error("Deelinstellingen konden niet geladen worden");
  }
  return { ready: true, documentIds: ((data as { document_id: string }[] | null) ?? []).map((r) => r.document_id) };
}

/** Shares or hides one existing document; the file itself is neither copied nor moved. */
export async function setDocumentShared(adminClient: LooseClient, adminUserId: string, input: { documentId: string; shared: boolean }) {
  const { data: doc, error: docError } = await adminClient.from("tk_employee_documents").select("id").eq("id", input.documentId).maybeSingle();
  if (docError || !doc) throw new Error("Document niet gevonden");
  const table = adminClient.from("tk_employee_document_shares");
  const { error } = input.shared
    ? await table.upsert({ document_id: input.documentId, shared_by: adminUserId }, { onConflict: "document_id", ignoreDuplicates: true })
    : await table.delete().eq("document_id", input.documentId);
  if (error) fail(error, "Delen aanpassen mislukt");
  return { ok: true as const, shared: input.shared };
}

/** Employees (by ID) whose personal login has marketing switched on. Service client, after the admin check. */
export async function listMarketingEmployees(serviceClient: LooseClient): Promise<string[]> {
  const { data: employees, error } = await serviceClient.from("tk_employees").select("id, user_id").not("user_id", "is", null);
  if (error) throw new Error("Medewerkers konden niet geladen worden");
  const rows = (employees as { id: string; user_id: string }[] | null) ?? [];
  if (rows.length === 0) return [];
  const { data: roles, error: roleError } = await serviceClient.from("user_roles").select("user_id").eq("role", "marketing").in("user_id", rows.map((r) => r.user_id));
  if (roleError) throw new Error("Rollen konden niet geladen worden");
  const withMarketing = new Set(((roles as { user_id: string }[] | null) ?? []).map((r) => r.user_id));
  return rows.filter((r) => withMarketing.has(r.user_id)).map((r) => r.id);
}

/**
 * Switches marketing on or off for one employee's personal login. It only ever touches the
 * marketing role of the login linked to that employee: no admin or HR right comes with it.
 */
export async function setEmployeeMarketing(serviceClient: LooseClient, input: { employeeId: string; enabled: boolean }) {
  const { data: emp, error } = await serviceClient.from("tk_employees").select("id, user_id, active").eq("id", input.employeeId).maybeSingle();
  if (error || !emp) throw new Error("Medewerker niet gevonden");
  const employee = emp as { id: string; user_id: string | null; active: boolean };
  if (!employee.user_id) throw new Error("Maak eerst een persoonlijke login aan voor deze medewerker");
  if (input.enabled && !employee.active) throw new Error("Deze medewerker is niet actief");
  const roles = serviceClient.from("user_roles");
  const { error: roleError } = input.enabled
    ? await roles.upsert({ user_id: employee.user_id, role: "marketing" }, { onConflict: "user_id,role", ignoreDuplicates: true })
    : await roles.delete().eq("user_id", employee.user_id).eq("role", "marketing");
  if (roleError) throw new Error("Marketingtoegang aanpassen mislukt");
  return { ok: true as const, enabled: input.enabled };
}
