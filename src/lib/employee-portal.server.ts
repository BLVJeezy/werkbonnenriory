import {
  EMPLOYEE_DOCUMENT_BUCKET,
  EMPLOYEE_DOWNLOAD_SECONDS,
  PORTAL_NOT_READY,
  clockErrorMessage,
  isMissingPortalFunction,
  type HoursEntry,
  type PortalError,
} from "./employee-portal";
import type { MyClockState } from "./clock-access";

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
  | { status: "ok"; name: string; openClockIn: string | null; clock: MyClockState }
  | { status: "none" }
  | { status: "unavailable" };

export async function loadMyWork(client: PortalClient): Promise<MyWork> {
  const { data, error } = await client.rpc("tk_my_work");
  if (error) {
    if (isMissingPortalFunction(error)) return { status: "unavailable" };
    throw new Error("Je gegevens konden niet geladen worden");
  }
  const row = data as { name?: string; open_clock_in?: string | null; clock_checked?: boolean; clock_allowed?: boolean; can_clock_out?: boolean; clock_writer?: string; clock_ends_on?: string | null } | null;
  if (!row?.name) return { status: "none" };
  return { status: "ok", name: row.name, openClockIn: row.open_clock_in ?? null, clock: clockStateOf(row) };
}

/** The per-employee clock permission as the database reports it; absent fields mean "not installed". */
function clockStateOf(row: { clock_checked?: boolean; clock_allowed?: boolean; can_clock_out?: boolean; clock_writer?: string; clock_ends_on?: string | null }): MyClockState {
  const checked = row.clock_checked === true;
  return {
    checked,
    allowed: checked && row.clock_allowed === true,
    canClockOut: checked && row.can_clock_out === true,
    writer: row.clock_writer === "integrated" ? "integrated" : row.clock_writer === "standalone" ? "standalone" : null,
    endsOn: row.clock_ends_on ?? null,
  };
}

export async function clockMe(client: PortalClient, action: "in" | "out") {
  // Fail-closed: the personal clock only works once the guarded database version is installed.
  // An older, unguarded tk_my_clock is never called from here.
  const work = await loadMyWork(client);
  if (work.status !== "ok") throw new Error(work.status === "unavailable" ? PORTAL_NOT_READY : "Geen actieve medewerker gevonden voor deze login");
  if (!work.clock.checked) throw new Error("Tikken met je eigen login is nog niet geactiveerd. Vraag het aan de beheerder.");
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
export async function setEmployeeMarketing(adminClient: LooseClient, input: { employeeId: string; enabled: boolean }) {
  const { error } = await adminClient.rpc("tk_set_employee_marketing", { p_employee_id: input.employeeId, p_enabled: input.enabled });
  if (error) fail(error, "Marketingtoegang aanpassen mislukt. Controleer of de medewerker actief is en een persoonlijke login heeft.");
  return { ok: true as const, enabled: input.enabled };
}

/** Only titles/IDs/status: no HR contents are loaded for the admin sharing control. */
export async function loadSharingOptions(adminClient: LooseClient, employeeId: string) {
  const [docs, contracts] = await Promise.all([
    adminClient.from("tk_employee_documents").select("id,title,file_size").eq("employee_id", employeeId).order("created_at", { ascending: false }),
    adminClient.from("tk_employment_contracts").select("id,job_title,status").eq("employee_id", employeeId).order("created_at", { ascending: false }),
  ]);
  if (docs.error || contracts.error) throw new Error("Deelbare items konden niet worden geladen");
  return {
    documents: (docs.data ?? []) as { id: string; title: string; file_size: number }[],
    contracts: (contracts.data ?? []) as { id: string; job_title: string | null; status: string }[],
  };
}

export async function listContractShares(adminClient: LooseClient, employeeId: string): Promise<{ ready: boolean; contractIds: string[] }> {
  const { data: contracts, error: readError } = await adminClient.from("tk_employment_contracts").select("id").eq("employee_id", employeeId);
  if (readError) throw new Error("Contracten konden niet worden geladen");
  const ids = ((contracts as { id: string }[] | null) ?? []).map((c) => c.id);
  if (!ids.length) return { ready: true, contractIds: [] };
  const { data, error } = await adminClient.from("tk_employee_contract_shares").select("contract_id").in("contract_id", ids);
  if (error) {
    if (isMissingPortalFunction(error)) return { ready: false, contractIds: [] };
    throw new Error("Deelinstellingen konden niet worden geladen");
  }
  return { ready: true, contractIds: ((data as { contract_id: string }[] | null) ?? []).map((r) => r.contract_id) };
}

export async function setContractShared(adminClient: LooseClient, adminUserId: string, input: { contractId: string; shared: boolean }) {
  const { data: contract, error: readError } = await adminClient.from("tk_employment_contracts").select("id,status").eq("id", input.contractId).maybeSingle();
  if (readError || !contract) throw new Error("Contract niet gevonden");
  if (input.shared && !["awaiting_signature", "signed"].includes(contract.status)) throw new Error("Alleen een ter ondertekening aangeboden of ondertekend contract kan gedeeld worden");
  const shares = adminClient.from("tk_employee_contract_shares");
  const { error } = input.shared
    ? await shares.upsert({ contract_id: input.contractId, shared_by: adminUserId }, { onConflict: "contract_id", ignoreDuplicates: true })
    : await shares.delete().eq("contract_id", input.contractId);
  if (error) fail(error, "Delen aanpassen mislukt");
  return { ok: true as const, shared: input.shared };
}

/** Re-checks the explicit share at download time. The plain text copy is not a signed PDF snapshot. */
export async function myContractText(client: PortalClient, contractId: string): Promise<{ filename: string; text: string }> {
  const { data, error } = await client.rpc("tk_my_contracts");
  if (error) fail(error, "Contract kon niet worden geopend");
  const contract = ((data as MyContract[] | null) ?? []).find(c => c.id === contractId);
  if (!contract) throw new Error("Contract niet gevonden");
  return {
    filename: `arbeidsovereenkomst-${contractId}.txt`,
    text: [contract.job_title ?? "Arbeidsovereenkomst", contract.body,
      contract.employer_signed_at ? `Werkgever: ${contract.employer_signed_name ?? ""} — ${contract.employer_signed_at}` : "Nog niet ondertekend door werkgever",
      contract.employee_signed_at ? `Medewerker: ${contract.employee_signed_name ?? ""} — ${contract.employee_signed_at}` : "Nog niet ondertekend door medewerker",
    ].join("\n\n"),
  };
}
