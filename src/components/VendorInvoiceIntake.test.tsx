// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const calls = vi.hoisted(() => ({ state: vi.fn(), save: vi.fn(), run: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: ReactNode }) => <a href="#x">{children}</a> }));
vi.mock("@/components/MailboxConnect", () => ({ VendorMailboxConnect: () => <div>mailbox-link</div> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/vendor-invoice/vendor-intake.functions", () => ({ vendorIntakeState: calls.state, saveVendorIntakeSettings: calls.save, runVendorIntakeNow: calls.run }));
import { VendorInvoiceIntake } from "./VendorInvoiceIntake";

const show = () => render(<QueryClientProvider client={new QueryClient()}><VendorInvoiceIntake /></QueryClientProvider>);
const settings = { enabled: false, mailbox: "yordi@riory.be", approvedSenders: [], billToName: "", billToVat: "", backfillFrom: null, lastRunAt: null, lastRunState: null };
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Lovable invoice panel", () => {
  it("shows nothing while the staged database part is not there", async () => {
    calls.state.mockResolvedValue({ available: false });
    const { container } = show();
    await waitFor(() => expect(calls.state).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
  it("starts switched off, cannot be run while off, and saves exactly what the owner typed", async () => {
    calls.state.mockResolvedValue({ available: true, settings, items: [] });
    calls.save.mockResolvedValue({ ok: true });
    show();
    expect(await screen.findByText(/Lovable-facturen uit yordi@riory.be · uit/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Nu nakijken" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Goedgekeurde afzender (exact e-mailadres)"), { target: { value: "afzender@fixture.test" } });
    fireEvent.change(screen.getByLabelText("Bedrijfsnaam op de factuur"), { target: { value: "Fictief Bedrijf BV" } });
    fireEvent.change(screen.getByLabelText("Btw-nummer op de factuur"), { target: { value: "BE0123456749" } });
    fireEvent.click(screen.getByLabelText("Inlezen aanzetten"));
    fireEvent.click(screen.getByRole("button", { name: "Opslaan" }));
    await waitFor(() => expect(calls.save).toHaveBeenCalledWith({ data: { enabled: true, approvedSenders: ["afzender@fixture.test"], billToName: "Fictief Bedrijf BV", billToVat: "BE0123456749", backfillFrom: null } }));
    expect(calls.run).not.toHaveBeenCalled();
  });
  it("lists what happened per invoice with the review hints and no amounts", async () => {
    calls.state.mockResolvedValue({ available: true, settings: { ...settings, enabled: true, lastRunAt: "2026-11-03T10:00:00Z", lastRunState: "ok:2:1:0:1" }, items: [
      { attachment_key: "a", invoice_number: "TESTABCD-0007", status: "imported", reason: null, purchase_invoice_id: "p1", hints: { reverseCharge: true, paidByCard: true }, created_at: "2026-11-03T10:00:00Z" },
      { attachment_key: "b", invoice_number: "TESTABCD-0020", status: "rejected", reason: "bill_to_vat_mismatch", purchase_invoice_id: null, hints: {}, created_at: "2026-11-03T10:00:00Z" },
    ] });
    show();
    expect(await screen.findByText("TESTABCD-0007 · Concept aangemaakt")).toBeTruthy();
    expect(screen.getByText(/factuur vermeldt btw verlegd · factuur vermeldt al betaald \(zelf nakijken\)/)).toBeTruthy();
    expect(screen.getByText(/Het btw-nummer van Riory staat niet op de factuur/)).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Openen" })).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/€|\d+[.,]\d{2}\b/);
  });
});
