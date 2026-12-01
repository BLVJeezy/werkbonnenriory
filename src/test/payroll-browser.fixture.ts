/** Test-only adapters for the payroll screens. Imported ONLY by the standalone fixture Vite server; everything is fictional and stays in the page. */
import { asLooseClient, assertPortalAdmin } from "../lib/employee-portal.server";
import {
  acknowledgeIssue, approveList, classifyRows, createPayrollSepa, downloadPayrollSepa, importPayrollFile, markSubmitted, myPayslipUrl, myPayslips, originalDocumentUrl,
  payrollListDetail, payrollOverview, releasePayslip, revokePayslip, savePayrollSettings, setCrosswalk,
} from "../lib/payroll/payroll.server";
import { fixtureDb, fixtureUser } from "./employee-portal-browser.fixture";
import { payrollClient } from "./payroll-client";

const files = new Map<string, Uint8Array>();
const client = async () => payrollClient(await fixtureDb, fixtureUser(), files);
const admin = async () => { const c = await client(); await assertPortalAdmin(asLooseClient(c), fixtureUser()); return c; };
// A link the real storage would sign becomes an in-page file here, so the browser test can save and inspect it.
// Real storage answers a download link with "Content-Disposition: attachment"; an unknown type has the same effect on a blob.
const local = ({ url }: { url: string }) => {
  const path = decodeURIComponent(url.replace("/fixture-file/", "").split("?")[0] ?? "");
  const bytes = files.get(path);
  if (!bytes) throw new Error("Bestand niet gevonden");
  return { url: URL.createObjectURL(new Blob([bytes.slice().buffer], { type: url.includes("download=") ? "application/octet-stream" : "application/pdf" })) };
};
type D<T> = { data: T };

export const getPayrollOverview = async () => payrollOverview(await admin());
export const getPayrollList = async ({ data }: D<{ id: string }>) => payrollListDetail(await admin(), data.id);
export const uploadPayrollFiles = async ({ data }: D<FormData>) => {
  const c = await admin();
  const results = [];
  for (const file of data.getAll("files") as File[]) results.push(await importPayrollFile(c, { name: file.name, contentType: file.type || "application/pdf", bytes: new Uint8Array(await file.arrayBuffer()), source: "manual", trusted: true }));
  return { results };
};
export const classifyPayrollRows = async ({ data }: D<{ listId: string; rowIds: string[] | null; classification: string }>) => classifyRows(await admin(), data);
export const acknowledgePayrollIssue = async ({ data }: D<{ listId: string; code: string }>) => acknowledgeIssue(await admin(), data.listId, data.code);
export const approvePayrollList = async ({ data }: D<Parameters<typeof approveList>[1]>) => approveList(await admin(), data);
export const createSepaFile = async ({ data }: D<Parameters<typeof createPayrollSepa>[1]>) => createPayrollSepa(await admin(), data);
export const downloadSepaFile = async ({ data }: D<{ fileId: string; runId: string | null; version: number }>) => downloadPayrollSepa(await admin(), data.fileId, { runId: data.runId, version: data.version });
export const markSepaSubmitted = async ({ data }: D<{ id: string }>) => markSubmitted(await admin(), data.id);
export const getPayrollOriginalUrl = async ({ data }: D<{ id: string }>) => local(await originalDocumentUrl(await admin(), data.id));
export const savePayrollSetup = async ({ data }: D<Record<string, unknown>>) => savePayrollSettings(await admin(), data);
export const linkWorkerNumber = async ({ data }: D<{ workerNo: string; employeeId: string }>) => setCrosswalk(await admin(), data.workerNo, data.employeeId);
export const releaseHeldPayslip = async ({ data }: D<{ id: string }>) => releasePayslip(await admin(), data.id);
export const revokeSharedPayslip = async ({ data }: D<{ id: string }>) => revokePayslip(await admin(), data.id);
export const getMyPayslips = async () => myPayslips(await client());
export const getMyPayslipUrl = async ({ data }: D<{ payslipId: string; mode: "view" | "download" }>) => local(await myPayslipUrl(await client(), data.payslipId, data.mode));
/** Fixture-only: lets the test try another person's payslip ID directly, as a tampered request would. */
export const fixtureTryPayslip = async (payslipId: string) => { try { await myPayslipUrl(await client(), payslipId, "view"); return "opened"; } catch (e) { return e instanceof Error ? e.message : "error"; } };
export const fixturePayslipIds = async () => (await (await fixtureDb).server<{ id: string; employee_id: string }>("SELECT id, employee_id FROM public.payroll_payslips WHERE status = 'published'"));
