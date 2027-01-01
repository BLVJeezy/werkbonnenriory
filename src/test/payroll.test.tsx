import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Verzonnen gegevens: de serverfuncties worden nagebootst; geen echte login, medewerker, rekening of database.
const api = vi.hoisted(() => ({
  getPayrollOverview: vi.fn(), getPayrollList: vi.fn(), uploadPayrollFiles: vi.fn(), classifyPayrollRows: vi.fn(), acknowledgePayrollIssue: vi.fn(), approvePayrollList: vi.fn(),
  createSepaFile: vi.fn(), downloadSepaFile: vi.fn(), markSepaSubmitted: vi.fn(), getPayrollOriginalUrl: vi.fn(), savePayrollSetup: vi.fn(), linkWorkerNumber: vi.fn(),
  releaseHeldPayslip: vi.fn(), revokeSharedPayslip: vi.fn(), getMyPayslips: vi.fn(), getMyPayslipUrl: vi.fn(),
}));
const portal = vi.hoisted(() => ({ getMyWork: vi.fn(), getMyFiles: vi.fn(), getMyDocumentUrl: vi.fn(), getMyContractText: vi.fn() }));
const download = vi.hoisted(() => ({ downloadBlob: vi.fn() }));
vi.mock("@/lib/payroll/payroll.functions", () => api);
vi.mock("@/lib/employee-portal.functions", () => portal);
vi.mock("@/lib/file-download", () => download);
vi.mock("@/lib/tikklok/my-portal.functions", () => ({ getMyDossier: () => Promise.resolve({ kind: "none" }), uploadMyOwnDocument: vi.fn(), signMyOwnContract: vi.fn(), uploadMySickNote: vi.fn(), reportMySickDays: vi.fn(), requestMyLeave: vi.fn(), withdrawMyLeave: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a href={to} className={className}>{children}</a> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PayrollPage } from "@/components/payroll/PayrollPage";
import { MyDocuments } from "@/components/employee-portal/MyDocuments";

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const L1 = "00000000-0000-4000-8000-000000000a01", F1 = "00000000-0000-4000-8000-000000000f01";
const list = (over: Record<string, unknown> = {}) => ({ id: L1, run_id: "2026110042", employer: "Fictief Bedrijf BV", version: 1, is_current: true, status: "review", period_month: null, payroll_kind: "loon", expected_count: 3, expected_total_cents: 417166,
  parsed_count: 3, parsed_total_cents: 417166, issues: [], acknowledged: [], reviewed_at: null, created_at: "2026-11-27T08:00:00Z", document_id: "d1", file_name: "Opdrachtenlijst_2026_11.pdf", source: "manual", received_at: null, blockers: ["unclassified_rows"], files: [], ...over });
const overview = (over: Record<string, unknown> = {}) => ({ ready: true, lists: [list()], held: [], payslips: [], crosswalk: [], employees: [{ id: "e1", name: "Testpersoon A", active: true }, { id: "e2", name: "Testpersoon B", active: true }], audit: [],
  settings: { intake_enabled: false, scheduler_enabled: false, mailbox: "info@riory.be", approved_senders: [], subject_family: "Loondocumenten", customer_reference: "", employer_no: "000123", payer_name: "Fictief Bedrijf BV", payer_iban_masked: "BE32 •••• •••• 9002", payer_bic: "GEBABEBB", payer_confirmed: true, last_run_at: null, last_run_state: null }, ...over });
const row = (seq: number, over: Record<string, unknown> = {}) => ({ id: `00000000-0000-4000-8000-00000000r00${seq}`.replace("r", "b"), seq, source_ref: "1-1", beneficiary_name: `Testpersoon ${seq}`, amount_cents: 100000, remittance_source: "/A/ Betaling loon", remittance_out: "Loon <maand> <jaar>", remittance_kind: "text", iban_masked: "BE68 •••• •••• 7034", iban_valid: true, bic: "GKCCBEBB", city: "Bilzen", classification: "unclassified", ...over });
const detail = (over: Record<string, unknown> = {}) => ({ list: { ...list(), payer_iban: "x" }, blockers: ["unclassified_rows"], frozen: false, payer: { name: "Fictief Bedrijf BV", iban_masked: "BE32 •••• •••• 9002", bic: null, confirmed: true }, source_payer_matches: true, rows: [row(1), row(2)], ...over });

beforeEach(() => {
  window.innerWidth = 390;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  for (const fn of [...Object.values(api), ...Object.values(portal), download.downloadBlob]) fn.mockReset();
  api.getPayrollOverview.mockResolvedValue(overview());
  api.getPayrollList.mockResolvedValue(detail());
  api.classifyPayrollRows.mockResolvedValue({ changed: 2 });
  api.approvePayrollList.mockResolvedValue({ ok: true });
  api.createSepaFile.mockResolvedValue({ created: true, fileId: F1, fileName: "SEPA-loon-2026110042-v1.xml", xml: "<Document/>", sha256: "a".repeat(64), createdAt: "2026-11-27T09:00:00Z", submittedAt: null, downloads: 1, otherFiles: 0 });
  portal.getMyWork.mockResolvedValue({ status: "ok", name: "Testpersoon A", openClockIn: null });
  portal.getMyFiles.mockResolvedValue({ documents: [], contracts: [] });
  api.getMyPayslips.mockResolvedValue({ ready: true, payslips: [] });
});
afterEach(cleanup);

describe("Beheerder — Loonbetalingen", () => {
  it("toont de lijst met aantal en totaal en houdt de SEPA-knop dicht tot ze nagekeken is", async () => {
    wrap(<PayrollPage />);
    expect(await screen.findByText(/Uitbetaling 2026110042/)).toBeInTheDocument();
    expect(screen.getByText(/3 betalingen/)).toBeInTheDocument();
    expect(screen.getByText("4.171,66 EUR")).toBeInTheDocument();
    expect(screen.getByText("Nog niet elke rij heeft een soort")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "SEPA-bestand aanmaken" })).toBeDisabled();
    expect(screen.getByRole("note")).toHaveTextContent("geen betaling");
    expect(document.body.textContent).not.toContain("BE32123456789002");
  });

  it("zegt eerlijk wanneer de database nog niet klaar is", async () => {
    api.getPayrollOverview.mockResolvedValue({ ready: false });
    wrap(<PayrollPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("nog niet geactiveerd");
  });

  it("nakijken: soort per rij kiezen, mededeling vóór en na tonen, controlecijfers opnieuw intikken", async () => {
    wrap(<PayrollPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Nakijken" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findAllByText("/A/ Betaling loon")).toHaveLength(2);
    expect(within(dialog).getAllByText(/BE68 •••• •••• 7034/)).toHaveLength(2);
    const approve = within(dialog).getByRole("button", { name: "Lijst is nagekeken" });
    expect(approve).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Soort voor rij 2"), { target: { value: "director_fee" } });
    await waitFor(() => expect(api.classifyPayrollRows).toHaveBeenCalledWith({ data: { listId: L1, rowIds: [row(2).id], classification: "director_fee" } }));
    api.getPayrollList.mockResolvedValue(detail({ blockers: [], rows: [row(1, { classification: "salary" }), row(2, { classification: "salary" })] }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Alle rijen zijn loon" }));
    await waitFor(() => expect(api.classifyPayrollRows).toHaveBeenLastCalledWith({ data: { listId: L1, rowIds: null, classification: "salary" } }));
    fireEvent.change(within(dialog).getByLabelText("Loonperiode (maand)"), { target: { value: "2026-11" } });
    fireEvent.change(within(dialog).getByLabelText("Aantal betalingen volgens het origineel"), { target: { value: "3" } });
    fireEvent.change(within(dialog).getByLabelText("Totaal bedrag volgens het origineel"), { target: { value: "4.171,66" } });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Lijst is nagekeken" })).toBeEnabled());
    fireEvent.click(within(dialog).getByRole("button", { name: "Lijst is nagekeken" }));
    await waitFor(() => expect(api.approvePayrollList).toHaveBeenCalledWith({ data: { listId: L1, periodMonth: "2026-11", payrollKind: "loon", count: 3, totalCents: 417166 } }));
  });

  it("een opmerking die blokkeert heeft geen aanvaardknop; een dubbele rij wel", async () => {
    api.getPayrollList.mockResolvedValue(detail({ list: { ...list({ issues: [{ code: "total_mismatch" }, { code: "duplicate_rows", detail: "rij 1 en 2" }] }), payer_iban: "x" }, blockers: ["open_issues"] }));
    wrap(<PayrollPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Nakijken" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Som van de betalingen klopt niet/)).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button", { name: "Nagekeken en aanvaard" })).toHaveLength(1);
    expect(within(dialog).getByRole("button", { name: "Lijst is nagekeken" })).toBeDisabled();
  });

  it("SEPA: vraagt datum, de rekening en een uitdrukkelijke bevestiging, en downloadt pas op de knop", async () => {
    api.getPayrollOverview.mockResolvedValue(overview({ lists: [list({ status: "ready", period_month: "2026-11-01", blockers: [] })] }));
    wrap(<PayrollPage />);
    fireEvent.click(await screen.findByRole("button", { name: "SEPA-bestand aanmaken" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("BE32 •••• •••• 9002")).toBeInTheDocument();
    expect(within(dialog).getByText(/Afzonderlijke boeking aangevraagd/)).toBeInTheDocument();
    const go = within(dialog).getByRole("button", { name: "Bestand aanmaken" });
    expect(go).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Gewenste uitvoeringsdatum"), { target: { value: "2099-11-30" } });
    fireEvent.change(within(dialog).getByLabelText("Laatste 4 tekens van de rekening van Riory"), { target: { value: "9002" } });
    expect(go).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(go);
    await waitFor(() => expect(api.createSepaFile).toHaveBeenCalledWith({ data: { listId: L1, executionDate: "2099-11-30", count: 3, totalCents: 417166, payerLast4: "9002", confirmed: true } }));
    expect(await within(dialog).findByText("Bestand aangemaakt.")).toBeInTheDocument();
    expect(download.downloadBlob).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: /SEPA-loon-2026110042-v1.xml downloaden/ }));
    expect(download.downloadBlob).toHaveBeenCalledTimes(1);
    expect(download.downloadBlob.mock.calls[0]?.[1]).toBe("SEPA-loon-2026110042-v1.xml");
  });

  it("waarschuwt bij een bestand dat al bestond", async () => {
    api.getPayrollOverview.mockResolvedValue(overview({ lists: [list({ status: "ready", period_month: "2026-11-01", blockers: [] })] }));
    api.createSepaFile.mockResolvedValue({ created: false, fileId: F1, fileName: "SEPA-loon-2026110042-v1.xml", xml: "<Document/>", sha256: "a".repeat(64), createdAt: "2026-11-27T09:00:00Z", submittedAt: null, downloads: 2, otherFiles: 0 });
    wrap(<PayrollPage />);
    fireEvent.click(await screen.findByRole("button", { name: "SEPA-bestand aanmaken" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Gewenste uitvoeringsdatum"), { target: { value: "2099-11-30" } });
    fireEvent.change(within(dialog).getByLabelText("Laatste 4 tekens van de rekening van Riory"), { target: { value: "9002" } });
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Bestand aanmaken" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Dit bestand bestond al");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("niet twee keer");
  });

  it("een vervangen lijst blijft zichtbaar maar krijgt geen bestand; een ingediend bestand vraagt een reden", async () => {
    const file = { id: F1, execution_date: "2026-11-30", created_at: "2026-11-27T09:00:00Z", downloads: 1, submitted_at: "2026-11-27T10:00:00Z", exception_reason: null, tx_count: 3, total_cents: 417166 };
    api.getPayrollOverview.mockResolvedValue(overview({ lists: [list({ id: "00000000-0000-4000-8000-000000000a02", version: 2, status: "ready", period_month: "2026-11-01", blockers: [], files: [file] }), list({ status: "superseded", is_current: false, blockers: ["superseded"] })] }));
    wrap(<PayrollPage />);
    const buttons = await screen.findAllByRole("button", { name: "SEPA-bestand aanmaken" });
    expect(buttons[0]).toBeEnabled(); expect(buttons[1]).toBeDisabled();
    expect(screen.getByText(/Vervangen door een nieuwere versie. Blijft zichtbaar/)).toBeInTheDocument();
    expect(screen.getByText(/dit is geen bewijs van betaling/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Noteren als ingediend bij de bank" })).not.toBeInTheDocument();
    fireEvent.click(buttons[0]!);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/Reden voor een nieuw bestand/)).toBeInTheDocument();
  });

  it("loonbrieven: vastgehouden nummers koppelen kan alleen uitdrukkelijk, en inname staat uit", async () => {
    api.getPayrollOverview.mockResolvedValue(overview({ payslips: [{ id: "s1", document_id: "d9", worker_no: "0007", employer_no: "000123", employee_id: null, employee_name: null, period_from: "2026-11-01", period_to: "2026-11-30", version: 1, is_current: false, status: "review", reason: "unknown_worker", created_at: "2026-11-27T08:00:00Z" }],
      held: [{ id: "d8", kind: "payslip", file_name: "Loonbrief_2026_11_b.pdf", reason: "director_fee", source: "manual", created_at: "2026-11-27T08:00:00Z" }] }));
    api.linkWorkerNumber.mockResolvedValue({ published: 1 });
    wrap(<PayrollPage />);
    const confirm = await screen.findByRole("button", { name: "Bevestigen" });
    expect(confirm).toBeDisabled();
    expect(screen.getByText(/Vergoeding bestuurders/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Medewerker voor werknemersnummer 0007"), { target: { value: "e1" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.linkWorkerNumber).toHaveBeenCalledWith({ data: { workerNo: "0007", employeeId: "e1" } }));
    expect(screen.getByText(/Er loopt geen geplande taak/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ophalen toestaan" })).toBeInTheDocument();
  });
});

describe("Medewerker — Loonbrieven in Mijn documenten", () => {
  const slips = [
    { id: "p2", period_from: "2026-11-01", period_to: "2026-11-30", version: 2, is_current: true, file_size: 40000, published_at: "2026-12-01T08:00:00Z" },
    { id: "p1", period_from: "2026-11-01", period_to: "2026-11-30", version: 1, is_current: false, file_size: 39000, published_at: "2026-11-28T08:00:00Z" },
    { id: "p0", period_from: "2025-12-01", period_to: "2025-12-31", version: 1, is_current: true, file_size: 38000, published_at: "2026-01-02T08:00:00Z" },
  ];
  it("groepeert per jaar, onderscheidt de huidige van de vervangen versie en stuurt alleen het loonbrief-ID mee", async () => {
    api.getMyPayslips.mockResolvedValue({ ready: true, payslips: slips });
    api.getMyPayslipUrl.mockResolvedValue({ url: "/fixture-file/x" });
    const assign = vi.fn();
    Object.defineProperty(window, "location", { value: { ...window.location, assign }, writable: true });
    wrap(<MyDocuments />);
    expect(await screen.findByText("Loonbrief november 2026 (versie 2)")).toBeInTheDocument();
    expect(screen.getByText("Loonbrief november 2026 (versie 1)")).toBeInTheDocument();
    expect(screen.getByText(/Vervangen door een nieuwere versie/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "2026" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "2025" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Loonbrief december 2025 downloaden" }));
    await waitFor(() => expect(api.getMyPayslipUrl).toHaveBeenCalledWith({ data: { payslipId: "p0", mode: "download" } }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/fixture-file/x"));
    expect(Object.keys(api.getMyPayslipUrl.mock.calls[0]?.[0].data)).toEqual(["payslipId", "mode"]);
  });
  it("toont een lege stand en een eerlijke melding zolang het nog niet geactiveerd is", async () => {
    wrap(<MyDocuments />);
    expect(await screen.findByText("Er staan nog geen loonbrieven voor jou klaar.")).toBeInTheDocument();
    cleanup();
    api.getMyPayslips.mockResolvedValue({ ready: false, payslips: [] });
    wrap(<MyDocuments />);
    expect(await screen.findByText("Loonbrieven zijn hier nog niet beschikbaar.")).toBeInTheDocument();
  });
});
