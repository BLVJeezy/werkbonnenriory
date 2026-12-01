/**
 * Payroll order lists, SEPA file and payslips. Every function takes the caller's own database
 * client: the database re-checks the admin (or the employee) on each call. Nothing here talks to
 * a bank, and nothing is logged with names, account numbers, amounts or document text.
 */
import { isMissingPortalFunction, type PortalError } from "@/lib/employee-portal";
import { isValidIban, maskIban, normalizeIban, sha256Hex } from "./iban";
import { attachmentKind, type AttachmentKind } from "./intake-rules";
import { ISSUE_LABEL, businessFingerprintInput, parseOrderList } from "./order-list";
import { buildSalaryPain001, sepaReferences, type SalaryPayment } from "./pain001-09";
import { PAYSLIP_REASON_LABEL, decidePayslips } from "./payslip";
import { extractPages, extractPdfPages } from "./pdf-pages.server";
import { interpretRemittance } from "./remittance";
import { PAYROLL_BUCKET, PAYROLL_LINK_SECONDS, PAYROLL_NOT_READY, payrollErrorMessage, type Classification, type ImportResult, type ListDetail, type MyPayslip, type PayrollOverview } from "./payroll";

type Result = PromiseLike<{ data: unknown; error: PortalError }>;
export type PayrollClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => Result;
  storage: { from: (bucket: string) => {
    upload: (path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }) => PromiseLike<{ error: { message: string; statusCode?: string } | null }>;
    createSignedUrl: (path: string, seconds: number, options?: { download?: string }) => PromiseLike<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
  } };
};
export const asPayrollClient = (client: unknown) => client as PayrollClient;

function refuse(error: PortalError): never {
  throw new Error(isMissingPortalFunction(error) ? PAYROLL_NOT_READY : payrollErrorMessage(error));
}
async function call<T>(client: PayrollClient, fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) refuse(error);
  return data as T;
}
async function store(client: PayrollClient, path: string, bytes: Uint8Array) {
  const { error } = await client.storage.from(PAYROLL_BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: false });
  // The path is the content hash: "already exists" means the identical file is already there.
  if (error && !/exist|duplicate|409/i.test(`${error.message} ${error.statusCode ?? ""}`)) throw new Error("storage_failed");
}

export type IncomingFile = { name: string; contentType: string; bytes: Uint8Array; source: "manual" | "mail"; trusted: boolean; messageId?: string; attachmentId?: string; receivedAt?: string };

/** One received PDF: stored privately, read, and either recorded for review or held. Never published by file name alone. */
export async function importPayrollFile(client: PayrollClient, file: IncomingFile): Promise<ImportResult> {
  const kind: AttachmentKind | null = attachmentKind({ name: file.name, contentType: file.contentType, size: file.bytes.length, isInline: false, head: file.bytes.slice(0, 5) });
  if (!kind) return { file: file.name, outcome: "refused", detail: "Alleen PDF-bestanden met de naam Opdrachtenlijst_… of Loonbrief_… worden aanvaard." };
  const sha = await sha256Hex(file.bytes);
  const doc = { kind, source: file.source, message_id: file.messageId ?? null, attachment_id: file.attachmentId ?? null, file_name: file.name, sha256: sha,
    storage_path: `${kind === "order_list" ? "lijsten" : "loonbrieven/bron"}/${sha}.pdf`, file_size: file.bytes.length, trusted: file.trusted, received_at: file.receivedAt ?? null };
  let pages;
  try { pages = await extractPages(file.bytes); }
  catch {
    await store(client, doc.storage_path, file.bytes);
    await call(client, "payroll_quarantine_document", { p_doc: doc, p_reason: "no_text" });
    return { file: file.name, outcome: "held", detail: kind === "payslip" ? PAYSLIP_REASON_LABEL.no_text : (ISSUE_LABEL["no_text"] ?? "") };
  }
  await store(client, doc.storage_path, file.bytes);
  const withPages = { ...doc, page_count: pages.length };

  if (kind === "order_list") {
    const parsed = parseOrderList(pages);
    const res = await call<{ status: string; version?: number }>(client, "payroll_ingest_order_list", {
      p_doc: withPages,
      p_list: { run_id: parsed.runId, employer: parsed.employer, expected_count: parsed.expectedCount, expected_total_cents: parsed.expectedTotalCents,
        payer_iban: parsed.payerIban, payer_bic: parsed.payerBic, fingerprint: await sha256Hex(businessFingerprintInput(parsed)), issues: parsed.issues },
      p_rows: parsed.rows.map((r) => ({ seq: r.seq, source_ref: r.sourceRef, name: r.name, amount_cents: r.amountCents, remittance: r.remittance, iban: r.iban, iban_valid: r.ibanValid, bic: r.bic, street: r.street, city: r.city })),
    });
    if (res.status !== "created") return { file: file.name, outcome: "list_duplicate", detail: res.status === "duplicate_file" ? "Dit bestand was al opgeladen." : "Dezelfde opdrachten waren al ontvangen in een ander bestand; er is geen tweede lijst gemaakt." };
    const open = parsed.issues.length;
    return { file: file.name, outcome: "list_created", detail: `${parsed.rows.length} betalingen gelezen${res.version && res.version > 1 ? `, versie ${res.version} (vervangt de vorige)` : ""}${open ? `; ${open} opmerking(en) na te kijken` : ""}.` };
  }

  const decision = decidePayslips(pages);
  if (decision.decision === "quarantine") {
    const res = await call<{ status: string }>(client, "payroll_quarantine_document", { p_doc: withPages, p_reason: decision.reason });
    return { file: file.name, outcome: "held", detail: res.status === "duplicate_file" ? "Dit bestand was al opgeladen." : `Vastgehouden, met niemand gedeeld: ${PAYSLIP_REASON_LABEL[decision.reason]}.` };
  }
  const slips = [];
  for (const group of decision.groups) {
    const bytes = await extractPdfPages(file.bytes, group.pages);
    const slipSha = await sha256Hex(bytes);
    const path = `loonbrieven/${slipSha}.pdf`;
    await store(client, path, bytes);
    slips.push({ employer_no: group.employerNo, worker_no: group.workerNo, period_from: group.periodFrom, period_to: group.periodTo, storage_path: path, file_size: bytes.length, page_count: group.pages.length, sha256: slipSha });
  }
  const res = await call<{ status: string; slips: { status: string }[] }>(client, "payroll_ingest_payslips", { p_doc: withPages, p_slips: slips });
  if (res.status === "duplicate_file") return { file: file.name, outcome: "list_duplicate", detail: "Dit bestand was al opgeladen." };
  const published = res.slips.filter((s) => s.status === "published").length, held = res.slips.filter((s) => s.status === "review").length;
  return { file: file.name, outcome: "payslips", detail: `${published} loonbrief(ven) gedeeld met de juiste medewerker${held ? `, ${held} vastgehouden ter controle` : ""}.` };
}

type RawSettings = { payer_iban: string; payer_confirmed_at: string | null; checkpoint?: unknown } & Record<string, unknown>;
export async function payrollOverview(client: PayrollClient): Promise<PayrollOverview> {
  const { data, error } = await client.rpc("payroll_overview");
  if (error) { if (isMissingPortalFunction(error)) return { ready: false }; refuse(error); }
  const raw = data as Record<string, unknown> & { settings: RawSettings };
  const { payer_iban, payer_confirmed_at, checkpoint: _c, ...settings } = raw.settings;
  return { ...(raw as object), ready: true, settings: { ...settings, payer_iban_masked: payer_iban ? maskIban(payer_iban) : "", payer_confirmed: payer_confirmed_at !== null } } as PayrollOverview;
}

type RawRow = { id: string; seq: number; source_ref: string; beneficiary_name: string; amount_cents: number; remittance_source: string; iban: string; iban_valid: boolean; bic: string | null; city: string; classification: Classification };
type RawDetail = { list: ListDetail["list"] & { id: string }; blockers: string[]; frozen: boolean; payer: { name: string; iban: string; bic: string | null; confirmed: boolean }; rows: RawRow[] };

function remittanceOf(row: RawRow, periodMonth: string | null) {
  // Before the period is chosen the preview uses a placeholder month; the file itself needs the reviewed period.
  return interpretRemittance(row.remittance_source, periodMonth ?? "2000-01-01", row.classification === "salary" || row.classification === "unclassified" ? "salary" : "other");
}

export async function payrollListDetail(client: PayrollClient, listId: string): Promise<ListDetail> {
  const raw = await call<RawDetail>(client, "payroll_list_detail", { p_list_id: listId });
  return {
    list: raw.list, blockers: raw.blockers, frozen: raw.frozen,
    payer: { name: raw.payer.name, iban_masked: raw.payer.iban ? maskIban(raw.payer.iban) : "", bic: raw.payer.bic, confirmed: raw.payer.confirmed },
    source_payer_matches: raw.list.payer_iban && raw.payer.iban ? normalizeIban(raw.list.payer_iban) === normalizeIban(raw.payer.iban) : null,
    rows: raw.rows.map((r) => {
      const rem = remittanceOf(r, raw.list.period_month);
      return { id: r.id, seq: r.seq, source_ref: r.source_ref, beneficiary_name: r.beneficiary_name, amount_cents: Number(r.amount_cents), remittance_source: r.remittance_source,
        remittance_out: rem.kind === "structured" ? rem.display : raw.list.period_month || !rem.generic ? rem.text : "Loon <maand> <jaar>", remittance_kind: rem.kind,
        iban_masked: maskIban(r.iban), iban_valid: r.iban_valid, bic: r.bic, city: r.city, classification: r.classification };
    }),
  };
}

export type SepaResult = { created: boolean; fileId: string; fileName: string; xml: string; sha256: string; createdAt: string; submittedAt: string | null; downloads: number; otherFiles: number };
type RegisterRow = { created: boolean; file_id: string; xml: string; xml_sha256: string; created_at: string; submitted_at: string | null; downloads: number; other_files?: number };
const sepaResult = (r: RegisterRow, runId: string | null, version: number): SepaResult => ({
  created: r.created, fileId: r.file_id, fileName: `SEPA-loon-${(runId ?? "lijst").replace(/[^A-Za-z0-9]/g, "")}-v${version}.xml`, xml: r.xml, sha256: r.xml_sha256,
  createdAt: r.created_at, submittedAt: r.submitted_at, downloads: Number(r.downloads), otherFiles: Number(r.other_files ?? 0),
});

/**
 * The SEPA file for one reviewed list. The database decides whether a file may exist and returns
 * the first registered file for the same list, date and account, so a repeat (or two people at
 * once) always get the same bytes.
 */
export async function createPayrollSepa(client: PayrollClient, input: { listId: string; executionDate: string; count: number; totalCents: number; payerLast4: string; exceptionReason?: string | undefined }, now = new Date()): Promise<SepaResult> {
  const raw = await call<RawDetail>(client, "payroll_list_detail", { p_list_id: input.listId });
  if (!raw.payer.confirmed || !isValidIban(raw.payer.iban)) throw new Error(payrollErrorMessage({ message: "PAY_PAYER_NOT_CONFIRMED" }));
  // The owner types the last four characters of the paying account on the review screen; they must match the approved one.
  if (input.payerLast4.trim().toUpperCase() !== normalizeIban(raw.payer.iban).slice(-4)) throw new Error("De rekening komt niet overeen met de goedgekeurde rekening van Riory");
  if (raw.list.status !== "ready" || !raw.list.period_month) throw new Error(payrollErrorMessage({ message: "PAY_NOT_READY" }));
  const refs = sepaReferences(raw.list.id, raw.list.version, raw.rows.length);
  const payments: SalaryPayment[] = raw.rows.map((r) => ({
    endToEndId: refs.endToEndId(r.seq), name: r.beneficiary_name, iban: r.iban, bic: r.bic, amountCents: Number(r.amount_cents),
    remittance: remittanceOf(r, raw.list.period_month), salary: r.classification === "salary",
  }));
  if (payments.length !== input.count || payments.reduce((s, p) => s + p.amountCents, 0) !== input.totalCents) throw new Error(payrollErrorMessage({ message: "PAY_CONTROL_MISMATCH" }));
  const xml = buildSalaryPain001({ messageId: refs.messageId, createdAt: now.toISOString(), executionDate: input.executionDate, payer: { name: raw.payer.name, iban: raw.payer.iban, bic: raw.payer.bic }, payments });
  const row = await call<RegisterRow>(client, "payroll_register_sepa", {
    p_list_id: input.listId, p_execution_date: input.executionDate, p_count: input.count, p_total_cents: input.totalCents, p_message_id: refs.messageId, p_xml: xml, p_exception_reason: input.exceptionReason ?? null,
  });
  return sepaResult(row, raw.list.run_id, raw.list.version);
}

export async function downloadPayrollSepa(client: PayrollClient, fileId: string, list: { runId: string | null; version: number }): Promise<SepaResult> {
  return sepaResult(await call<RegisterRow>(client, "payroll_download_sepa", { p_file_id: fileId }), list.runId, list.version);
}

export async function originalDocumentUrl(client: PayrollClient, documentId: string): Promise<{ url: string }> {
  const path = await call<string>(client, "payroll_log_view", { p_document_id: documentId });
  const signed = await client.storage.from(PAYROLL_BUCKET).createSignedUrl(path, PAYROLL_LINK_SECONDS);
  if (signed.error || !signed.data?.signedUrl) throw new Error("Het origineel kon niet geopend worden");
  return { url: signed.data.signedUrl };
}

export const classifyRows = (client: PayrollClient, input: { listId: string; rowIds: string[] | null; classification: string }) =>
  call<number>(client, "payroll_classify_rows", { p_list_id: input.listId, p_row_ids: input.rowIds, p_classification: input.classification }).then((n) => ({ changed: Number(n) }));
export const acknowledgeIssue = (client: PayrollClient, listId: string, code: string) => call<null>(client, "payroll_acknowledge_issue", { p_list_id: listId, p_code: code }).then(() => ({ ok: true as const }));
export const approveList = (client: PayrollClient, input: { listId: string; periodMonth: string; payrollKind: string; count: number; totalCents: number }) =>
  call<null>(client, "payroll_approve_list", { p_list_id: input.listId, p_period_month: `${input.periodMonth}-01`, p_payroll_kind: input.payrollKind, p_count: input.count, p_total_cents: input.totalCents }).then(() => ({ ok: true as const }));
export const markSubmitted = (client: PayrollClient, fileId: string) => call<null>(client, "payroll_mark_submitted", { p_file_id: fileId }).then(() => ({ ok: true as const }));
export async function savePayrollSettings(client: PayrollClient, input: Record<string, unknown>) {
  if (typeof input["payer_iban"] === "string" && input["payer_iban"] !== "" && !isValidIban(input["payer_iban"])) throw new Error("De IBAN van Riory is ongeldig");
  await call<null>(client, "payroll_save_settings", { p: input });
  return { ok: true as const };
}
export const setCrosswalk = (client: PayrollClient, workerNo: string, employeeId: string) => call<number>(client, "payroll_set_crosswalk", { p_worker_no: workerNo, p_employee_id: employeeId }).then((n) => ({ published: Number(n) }));
export const releasePayslip = (client: PayrollClient, id: string) => call<string>(client, "payroll_release_payslip", { p_payslip_id: id }).then(() => ({ ok: true as const }));
export const revokePayslip = (client: PayrollClient, id: string) => call<null>(client, "payroll_revoke_payslip", { p_payslip_id: id }).then(() => ({ ok: true as const }));

// Employee side: the person always comes from the session, never from the request.

export async function myPayslips(client: PayrollClient): Promise<{ ready: boolean; payslips: MyPayslip[] }> {
  const { data, error } = await client.rpc("tk_my_payslips");
  if (error) { if (isMissingPortalFunction(error)) return { ready: false, payslips: [] }; throw new Error("Je loonbrieven konden niet geladen worden"); }
  return { ready: true, payslips: ((data as MyPayslip[] | null) ?? []).map((s) => ({ ...s, file_size: Number(s.file_size) })) };
}

/** One link, valid for a minute, for a payslip that is the caller's own and still visible. */
export async function myPayslipUrl(client: PayrollClient, payslipId: string, mode: "view" | "download"): Promise<{ url: string }> {
  const { data, error } = await client.rpc("tk_my_payslip_file", { p_payslip_id: payslipId });
  if (error) throw new Error("Loonbrief kon niet geopend worden");
  const row = ((data as { storage_path: string; period_from: string; version: number }[] | null) ?? [])[0];
  if (!row?.storage_path) throw new Error("Loonbrief niet gevonden");
  const name = `Loonbrief-${String(row.period_from).slice(0, 7)}${row.version > 1 ? `-v${row.version}` : ""}.pdf`;
  const signed = await client.storage.from(PAYROLL_BUCKET).createSignedUrl(row.storage_path, PAYROLL_LINK_SECONDS, mode === "download" ? { download: name } : undefined);
  if (signed.error || !signed.data?.signedUrl) throw new Error("Loonbrief kon niet geopend worden");
  return { url: signed.data.signedUrl };
}
