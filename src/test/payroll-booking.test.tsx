import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Het scherm stuurt hier de échte boekingsstroom aan op een wegwerpdatabase; alle facturen, bedragen en rekeningen zijn verzonnen.
vi.mock("@/lib/payroll-booking/payroll-booking.functions", () => ({}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { PayrollBookingView, type BookingApi } from "@/components/payroll-booking/PayrollBookingPage";
import type { Overview } from "@/lib/payroll-booking/overview";
import { assess, processAll, processInvoice, storeAnnex } from "@/lib/payroll-booking/process";
import { mappingProblems, supplierControlAccount, type Reason } from "@/lib/payroll-booking/rules";
import { createBookingDb, pgBookingStore, who, type BookingDb } from "./payroll-booking-db";
import { EMPLOYER_VAT, INVOICE, MAPPING, annexPdf, ublXml } from "./payroll-booking-fixtures";

let p: BookingDb; let files: Map<string, Uint8Array>;
const j = (v: unknown) => `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb`;
const store = () => pgBookingStore(p, who.owner, files);
const api = (): BookingApi => ({
  async overview(): Promise<Overview> {
    const s = store(); const [settings, chart] = await Promise.all([s.settings(who.company), s.chart(who.company)]);
    const rows = await p.sql<{ id: string; invoice_number: string; invoice_date: string; total: number; status: string | null; period: string | null; annex_document_id: string | null; reasons: Reason[] | null; posted_at: string | null }>(
      `SELECT i.id, i.invoice_number, i.invoice_date::text, i.total::float8 AS total, b.status, to_char(b.payroll_period, 'YYYY-MM') AS period, b.annex_document_id, b.reasons, b.posted_at::text
       FROM public.purchase_invoices i LEFT JOIN public.payroll_invoice_bookings b ON b.purchase_invoice_id = i.id ORDER BY i.invoice_number`);
    return { ready: true, enabled: settings.enabled, employerVat: settings.employerVat, mapping: settings.mapping, mappingProblems: settings.mapping.length ? mappingProblems(settings.mapping, chart) : [],
      chart: chart.map((a) => ({ number: a.number, name: a.name })), supplierAccount: supplierControlAccount(chart),
      invoices: rows.map((r) => ({ id: r.id, invoiceNumber: r.invoice_number, invoiceDate: r.invoice_date, total: r.total, source: "peppol", kind: "factuur",
        status: r.status === "geboekt" ? "geboekt" : r.status ? "te_controleren" : "nieuw", period: r.period, annexDocumentId: r.annex_document_id, reasons: r.reasons ?? [], postedAt: r.posted_at })) };
  },
  save: (d) => store().rpc("payroll_booking_save_settings", { _company: who.company, _enabled: d.enabled, _employer_vat: d.employerVat, _mapping: d.mapping }),
  async upload(d) { const r = await storeAnnex(store(), who.company, d.invoiceId, Uint8Array.from(atob(d.pdfBase64), (c) => c.charCodeAt(0))); return r.ok ? { ok: true, period: r.annex.period, documentId: r.annex.documentId } : r; },
  preview: async (id) => (await assess(store(), id, { attachEmbedded: false })).evaluation,
  process: (id) => processInvoice(store(), id),
  processAll: () => processAll(store()),
});
async function addInvoice(number: string, documentId: string, embed: boolean) {
  const annex = await annexPdf({ invoiceNumber: number, documentId });
  const path = `peppol/${number}.xml`;
  files.set(path, new TextEncoder().encode(ublXml({ number, ...(embed ? { attachments: [annex] } : {}) })));
  await p.sql(`INSERT INTO public.purchase_invoices (supplier_name, supplier_vat, invoice_number, invoice_date, net, vat, total, source, kind, peppyrus_message_id, original_ubl_path)
    VALUES ('Fictief Loonkantoor VZW', 'BE0413278990', '${number}', '${INVOICE.date}', ${INVOICE.net}, ${INVOICE.vat}, ${INVOICE.total}, 'peppol', 'factuur', 'msg-${number}', '${path}')`);
  return annex;
}
const entries = async () => Number((await p.sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.fin_journal_entries`))[0]?.n);
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PayrollBookingView api={api()} /></QueryClientProvider>);
const card = async (number: string) => (await screen.findByRole("heading", { name: `Factuur ${number}` })).closest("li") as HTMLElement;

beforeEach(async () => {
  window.innerWidth = 390;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  p = await createBookingDb(); files = new Map();
  await p.as(who.owner, `SELECT public.payroll_booking_save_settings('${who.company}', false, '${EMPLOYER_VAT}', ${j(MAPPING.map(({ code, label, role, account }) => ({ code, label, role, account })))})`);
});
afterEach(async () => { cleanup(); await p.close(); });

describe("scherm Loonfacturen boeken", () => {
  it("staat uit: controleren toont beide dagboeken, maar boeken kan niet", async () => {
    await addInvoice(INVOICE.number, INVOICE.documentId, true);
    show();
    expect(await screen.findByText(/Automatisch boeken staat uit/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Alle nieuwe facturen verwerken" }) as HTMLButtonElement).disabled).toBe(true);
    const c = await card(INVOICE.number);
    fireEvent.click(within(c).getByRole("button", { name: "Controleren" }));
    expect(await within(c).findByText(/Alle controles slagen/)).toBeTruthy();
    expect(within(c).getByText(/Divers dagboek/)).toBeTruthy();
    expect(within(c).getByText(/Aankoopdagboek/)).toBeTruthy();
    expect(within(c).getAllByText("440110").length).toBe(1);
    expect((within(c).getByRole("button", { name: "Beide dagboeken boeken" }) as HTMLButtonElement).disabled).toBe(true);
    expect(await entries()).toBe(0);
  });

  it("inschakelen, controleren en boeken: daarna geboekt en geen knoppen meer", async () => {
    await addInvoice(INVOICE.number, INVOICE.documentId, true);
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Loonfacturen automatisch boeken/ }));
    fireEvent.click(screen.getByRole("button", { name: "Koppeling bevestigen en bewaren" }));
    expect(await screen.findByText("Automatisch boeken staat aan.")).toBeTruthy();
    let c = await card(INVOICE.number);
    fireEvent.click(within(c).getByRole("button", { name: "Controleren" }));
    fireEvent.click(await within(c).findByRole("button", { name: "Beide dagboeken boeken" }));
    await waitFor(async () => expect(within(await card(INVOICE.number)).getByText("Geboekt")).toBeTruthy(), { timeout: 5000 });
    expect(await entries()).toBe(2);
    c = await card(INVOICE.number);
    expect(within(c).queryByRole("button", { name: "Controleren" })).toBeNull();
    expect(within(c).getByText(/De betaling en de bank zijn niet aangeraakt/)).toBeTruthy();
  });

  it("zonder bijlage: reden zichtbaar, niets geboekt; 'alles verwerken' zet ze op te controleren", async () => {
    await addInvoice("FICT-2031-0070", "BK-70", false);
    await p.as(who.owner, `SELECT public.payroll_booking_save_settings('${who.company}', true, '${EMPLOYER_VAT}', ${j(MAPPING.map(({ code, label, role, account }) => ({ code, label, role, account })))})`);
    show();
    const c = await card("FICT-2031-0070");
    fireEvent.click(within(c).getByRole("button", { name: "Controleren" }));
    expect(await within(c).findByText(/De boekhoudbijlage van het sociaal secretariaat ontbreekt/)).toBeTruthy();
    expect(within(c).queryByRole("button", { name: "Beide dagboeken boeken" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Alle nieuwe facturen verwerken" }));
    await waitFor(async () => expect(within(await card("FICT-2031-0070")).getByText("Te controleren")).toBeTruthy(), { timeout: 5000 });
    expect(await entries()).toBe(0);
  });
});
