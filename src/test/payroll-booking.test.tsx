import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Het scherm stuurt hier de échte boekingsstroom aan op een wegwerpdatabase; alle facturen, bedragen en rekeningen zijn verzonnen.
vi.mock("@/lib/payroll-booking/payroll-booking.functions", () => ({}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { PayrollBookingView, type BookingApi } from "@/components/payroll-booking/PayrollBookingPage";
import type { Overview } from "@/lib/payroll-booking/overview";
import { assess, processAll, processInvoice } from "@/lib/payroll-booking/process";
import { mappingProblems, suggestMapping, supplierControlAccount, type Reason } from "@/lib/payroll-booking/rules";
import { createBookingDb, lit, pgBookingStore, who, type BookingDb } from "./payroll-booking-db";
import { EMPLOYER_VAT, INVOICE, MAPPING_INPUT, invoicePdf, ublXml } from "./payroll-booking-fixtures";

let p: BookingDb; let files: Map<string, Uint8Array>;
const store = () => pgBookingStore(p, who.owner, files);
const api = (): BookingApi => ({
  async overview(): Promise<Overview> {
    const s = store(); const [settings, chart] = await Promise.all([s.settings(who.company), s.chart(who.company)]);
    const rows = await p.sql<{ id: string; invoice_number: string; invoice_date: string; total: number; status: string | null; period: string | null; posted_mode: string | null; purchase_status: string; reasons: Reason[] | null; posted_at: string | null }>(
      `SELECT i.id, i.invoice_number, i.invoice_date::text, i.total::float8 AS total, b.status, to_char(b.payroll_period, 'YYYY-MM') AS period, b.posted_mode, i.status AS purchase_status, b.reasons, b.posted_at::text
       FROM public.purchase_invoices i LEFT JOIN public.payroll_invoice_bookings b ON b.purchase_invoice_id = i.id ORDER BY i.invoice_number`);
    return { ready: true, enabled: settings.enabled, employerVat: settings.employerVat, mapping: settings.mapping, mappingProblems: settings.mapping.length ? mappingProblems(settings.mapping, chart) : [], unattended: settings.unattended, unattendedFrom: settings.unattendedFrom,
      chart: chart.map((a) => ({ number: a.number, name: a.name })), supplierAccount: supplierControlAccount(chart),
      invoices: rows.map((r) => ({ id: r.id, invoiceNumber: r.invoice_number, invoiceDate: r.invoice_date, total: r.total, source: "peppol", kind: "factuur",
        status: r.status === "geboekt" ? "geboekt" : r.status ? "te_controleren" : "nieuw", period: r.period, reasons: r.reasons ?? [], postedAt: r.posted_at,
        postedMode: r.posted_mode === "automaat" ? "automaat" : r.posted_mode === "eigenaar" ? "eigenaar" : null, purchaseStatus: r.purchase_status })) };
  },
  save: (d) => p.as(who.owner, `SELECT public.payroll_booking_save_settings('${who.company}', ${d.enabled}, ${lit(d.employerVat)}, ${lit(d.mapping)}, ${d.unattended}, ${lit(d.unattendedFrom)})`),
  async preview(id) {
    const a = await assess(store(), id);
    const missing = a.seen.filter((x) => !a.settings.mapping.some((m) => m.code === x.code && m.label === x.label));
    const { rows, open } = suggestMapping(missing, await store().chart(who.company));
    return { evaluation: a.evaluation, proposal: rows, open };
  },
  process: (id) => processInvoice(store(), id),
  processAll: () => processAll(store()),
});
async function addInvoice(number: string, embed: boolean) {
  const pdf = await invoicePdf({ number, printedNumber: number });
  const path = `peppol/${number.replace("/", "-")}.xml`;
  files.set(path, new TextEncoder().encode(ublXml({ number, ...(embed ? { attachments: [pdf] } : {}) })));
  await p.sql(`INSERT INTO public.purchase_invoices (supplier_name, supplier_vat, invoice_number, invoice_date, net, vat, total, source, kind, peppyrus_message_id, original_ubl_path)
    VALUES ('Fictief Loonkantoor VZW', 'BE0413278990', '${number}', '${INVOICE.date}', ${INVOICE.net}, ${INVOICE.vat}, ${INVOICE.total}, 'peppol', 'factuur', 'msg-${number}', '${path}')`);
}
const saveMapping = (enabled: boolean, mapping: unknown = MAPPING_INPUT) => p.as(who.owner, `SELECT public.payroll_booking_save_settings('${who.company}', ${enabled}, '${EMPLOYER_VAT}', ${lit(mapping)})`);
const entries = async () => Number((await p.sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.fin_journal_entries`))[0]?.n);
const show = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><PayrollBookingView api={api()} /></QueryClientProvider>);
const card = async (number: string) => (await screen.findByRole("heading", { name: `Factuur ${number}` })).closest("li") as HTMLElement;

beforeEach(async () => {
  window.innerWidth = 390;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  p = await createBookingDb(); files = new Map();
  await saveMapping(false);
});
afterEach(async () => { cleanup(); await p.close(); });

describe("scherm Loonfacturen boeken", () => {
  it("staat uit: controleren toont beide dagboeken, maar boeken kan niet", async () => {
    await addInvoice(INVOICE.number, true);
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
    await addInvoice(INVOICE.number, true);
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: /Loonfacturen automatisch boeken/ }));
    fireEvent.click(screen.getByRole("button", { name: "Koppeling bevestigen en bewaren" }));
    expect(await screen.findByText("Automatisch boeken staat aan. Onbewaakt boeken staat uit.")).toBeTruthy();
    let c = await card(INVOICE.number);
    fireEvent.click(within(c).getByRole("button", { name: "Controleren" }));
    fireEvent.click(await within(c).findByRole("button", { name: "Beide dagboeken boeken" }));
    await waitFor(async () => expect(within(await card(INVOICE.number)).getByText("Geboekt")).toBeTruthy(), { timeout: 5000 });
    expect(await entries()).toBe(2);
    c = await card(INVOICE.number);
    expect(within(c).queryByRole("button", { name: "Controleren" })).toBeNull();
    expect(within(c).getByText(/De betaling en de bank zijn niet aangeraakt/)).toBeTruthy();
    expect(within(c).getByText(/In Aankoopfacturen: te controleren/)).toBeTruthy(); // de status in Aankoopfacturen blijft wat ze was
    expect(within(c).queryByText(/Bijlage toevoegen/)).toBeNull(); // geen handmatige upload meer
  });

  it("voorstel voor de koppeling: verschijnt na controleren, wordt pas bewaard als de eigenaar bevestigt", async () => {
    await saveMapping(false, MAPPING_INPUT.filter((m) => m.code !== "621200" && m.code !== "613500"));
    await addInvoice(INVOICE.number, true);
    show();
    const c = await card(INVOICE.number);
    fireEvent.click(within(c).getByRole("button", { name: "Controleren" }));
    expect(await within(c).findByText(/Code 621200 "Werkgeversbijdragen RSZ" uit de journaalposten is niet bevestigd/)).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Voorstel overnemen (2)" }));
    const saved = () => p.sql<{ account: string }>(`SELECT m->>'account' AS account FROM public.payroll_booking_settings, jsonb_array_elements(mapping) m WHERE m->>'code' IN ('621200', '613500') ORDER BY 1`);
    expect(await saved()).toEqual([]); // overnemen in het formulier bewaart niets
    const accounts = screen.getAllByLabelText("Eigen rekening") as HTMLSelectElement[];
    expect(accounts.slice(-2).map((a) => a.value).sort()).toEqual(["613310", "621210"]); // nooit de eigen 621200
    fireEvent.click(screen.getByRole("button", { name: "Koppeling bevestigen en bewaren" }));
    await waitFor(async () => expect(await saved()).toEqual([{ account: "613310" }, { account: "621210" }]), { timeout: 5000 });
    fireEvent.click(within(await card(INVOICE.number)).getByRole("button", { name: "Controleren" }));
    expect(await within(await card(INVOICE.number)).findByText(/Alle controles slagen/)).toBeTruthy();
    expect(await entries()).toBe(0);
  });

  it("onbewaakt boeken: alleen samen met inschakelen en met een startdatum in de toekomst", async () => {
    show();
    const unattended = await screen.findByRole("checkbox", { name: /Ook zonder mij boeken/ }) as HTMLButtonElement;
    expect(unattended.disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Loonfacturen automatisch boeken/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /Ook zonder mij boeken/ }));
    fireEvent.change(screen.getByLabelText(/Startdatum onbewaakt boeken/), { target: { value: "2020-01-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Koppeling bevestigen en bewaren" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("toekomst")));
    expect(await p.sql(`SELECT enabled, unattended_enabled FROM public.payroll_booking_settings`)).toEqual([{ enabled: false, unattended_enabled: false }]);
    fireEvent.change(screen.getByLabelText(/Startdatum onbewaakt boeken/), { target: { value: "2099-02-01" } });
    fireEvent.click(screen.getByRole("button", { name: "Koppeling bevestigen en bewaren" }));
    expect(await screen.findByText(/Onbewaakt vanaf 1 feb 2099/)).toBeTruthy();
    expect(await p.sql(`SELECT enabled, unattended_enabled, unattended_from::text AS f FROM public.payroll_booking_settings`)).toEqual([{ enabled: true, unattended_enabled: true, f: "2099-02-01" }]);
  });

  it("zonder bijlage: reden zichtbaar, niets geboekt; 'alles verwerken' zet ze op te controleren", async () => {
    await addInvoice("2031/000070", false);
    await saveMapping(true);
    show();
    const c = await card("2031/000070");
    fireEvent.click(within(c).getByRole("button", { name: "Controleren" }));
    expect(await within(c).findByText(/De originele PDF met de journaalposten van het sociaal secretariaat zit niet in het Peppol-document/)).toBeTruthy();
    expect(within(c).queryByRole("button", { name: "Beide dagboeken boeken" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Alle nieuwe facturen verwerken" }));
    await waitFor(async () => expect(within(await card("2031/000070")).getByText("Te controleren")).toBeTruthy(), { timeout: 5000 });
    expect(await entries()).toBe(0);
  });
});
