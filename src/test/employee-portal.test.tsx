import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Verzonnen gegevens: de serverfuncties en de rol worden hier nagebootst, er is geen echte login of database.
const api = vi.hoisted(() => ({
  getMyWork: vi.fn(), clockMyself: vi.fn(), getMyHoursWindow: vi.fn(), getMyContractorMonth: vi.fn(), getMyFiles: vi.fn(), getMyDocumentUrl: vi.fn(), getMyContractText: vi.fn(),
  balance: { kind: "contractor" } as unknown, dossier: { kind: "contractor", calculations: { disclaimer: "", rows: [] } } as unknown, hourRequests: [] as unknown[], openEntries: [] as unknown[], requestMyHours: vi.fn(), signMyOwnContract: vi.fn(),
  sections: { personal: true, tasks: true, marketing: false },
  crews: { activeCrewId: "c1" as string | null, allowedCrews: [{ id: "c1", name: "Testploeg 1", color: null }] },
}));
vi.mock("@/lib/employee-portal.functions", () => api);
vi.mock("@/lib/tikklok/my-portal.functions", () => ({ getMyBalance: () => Promise.resolve(api.balance), getMyContractorMonth: api.getMyContractorMonth, getMyAgenda: vi.fn(), getMyOpenEntries: () => Promise.resolve(api.openEntries), requestMyLeave: vi.fn(), withdrawMyLeave: vi.fn(), uploadMySickNote: vi.fn(), reportMySickDays: vi.fn(), getMyHourRequests: () => Promise.resolve(api.hourRequests), requestMyHours: api.requestMyHours, getMyDossier: () => Promise.resolve(api.dossier), uploadMyOwnDocument: vi.fn(), signMyOwnContract: api.signMyOwnContract }));
vi.mock("@/lib/payroll/payroll.functions", () => ({ getMyPayslips: vi.fn().mockResolvedValue({ ready: true, payslips: [] }), getMyPayslipUrl: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a href={to} className={className}>{children}</a> }));
vi.mock("@/lib/use-role", () => ({ usePortalSections: () => api.sections, useEmployeeCrews: () => api.crews }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { buildContractorMonth } from "@/lib/tikklok/contractor-month";
import { MyDocuments } from "@/components/employee-portal/MyDocuments";
import { MyHours } from "@/components/employee-portal/MyHours";
import { MyWork } from "@/components/employee-portal/MyWork";

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const CLOCK_ON = { checked: true, allowed: true, canClockOut: true, writer: "integrated", endsOn: null };
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
const DOC = "00000000-0000-4000-8000-0000000000d1";

beforeEach(() => {
  window.innerWidth = 390; // telefoonbreedte
  api.sections = { personal: true, tasks: true, marketing: false };
  api.crews = { activeCrewId: "c1", allowedCrews: [{ id: "c1", name: "Testploeg 1", color: null }] };
  api.getMyWork.mockReset().mockResolvedValue({ status: "ok", name: "Testpersoon A", openClockIn: null, clock: CLOCK_ON });
  api.getMyHoursWindow.mockReset().mockResolvedValue([]);
  api.getMyContractorMonth.mockReset().mockResolvedValue(null);
  api.clockMyself.mockReset().mockResolvedValue({ action: "in", clockIn: "2026-11-30T07:00:00Z", clockOut: null });
  api.getMyFiles.mockReset().mockResolvedValue({ documents: [], contracts: [] });
  api.getMyDocumentUrl.mockReset();
  api.getMyContractText.mockReset();
});
afterEach(cleanup);

describe("Mijn werk (verzonnen medewerker)", () => {
  it.each([
    ["nog niet geactiveerd in de database", { checked: false, allowed: false, canClockOut: false, writer: null, endsOn: null }, null, "nog niet geactiveerd"],
    ["de losse tikklok is nog de enige plek", { ...CLOCK_ON, writer: "standalone" }, null, "tikklok in het bedrijf"],
    ["de beheerder gaf geen recht", { ...CLOCK_ON, allowed: false, canClockOut: false }, null, "staat voor jou niet aan"],
  ])("toont geen tikknop wanneer %s", async (_name, clock, openClockIn, text) => {
    api.getMyWork.mockResolvedValue({ status: "ok", name: "Testpersoon A", openClockIn, clock });
    wrap(<MyWork />);
    expect(await screen.findByRole("note")).toHaveTextContent(text);
    expect(screen.queryByRole("button", { name: /Tik (in|uit)/ })).not.toBeInTheDocument();
    expect(api.clockMyself).not.toHaveBeenCalled();
  });

  it("laat na intrekken alleen nog uittikken toe en tikt nooit vanzelf", async () => {
    api.getMyWork.mockResolvedValue({ status: "ok", name: "Testpersoon A", openClockIn: "2026-11-30T07:00:00Z", clock: { ...CLOCK_ON, allowed: false } });
    wrap(<MyWork />);
    expect(await screen.findByRole("button", { name: "Tik uit" })).toBeEnabled();
    expect(screen.getByRole("note")).toHaveTextContent("Daarna kun je niet meer intikken");
    expect(screen.queryByRole("button", { name: "Tik in" })).not.toBeInTheDocument();
    expect(api.clockMyself).not.toHaveBeenCalled();
  });

  it("tikt met één tik in en stuurt alleen de actie mee", async () => {
    wrap(<MyWork />);
    fireEvent.click(await screen.findByRole("button", { name: "Tik in" }));
    await waitFor(() => expect(api.clockMyself).toHaveBeenCalledWith({ data: { action: "in" } }));
  });

  it("toont Tik uit wanneer de medewerker ingetikt is", async () => {
    api.getMyWork.mockResolvedValue({ status: "ok", name: "Testpersoon A", openClockIn: "2026-11-30T07:00:00Z", clock: CLOCK_ON });
    api.clockMyself.mockResolvedValue({ action: "out", clockIn: "2026-11-30T07:00:00Z", clockOut: "2026-11-30T15:00:00Z" });
    wrap(<MyWork />);
    fireEvent.click(await screen.findByRole("button", { name: "Tik uit" }));
    await waitFor(() => expect(api.clockMyself).toHaveBeenCalledWith({ data: { action: "out" } }));
    expect(screen.getByRole("status")).toHaveTextContent(/ingetikt/);
  });

  it("biedt taken alleen aan om uit te voeren: geen knop om een taak aan te maken", async () => {
    wrap(<MyWork />);
    expect(await screen.findByRole("link", { name: /Mijn taken/ })).toHaveAttribute("href", "/kalender");
    expect(screen.queryByRole("button", { name: /taak|aanmaken|nieuw/i })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Marketing" })).toBeNull();
  });

  it("werkt zonder ploeg en toont marketing alleen wanneer de beheerder dat toekende", async () => {
    api.sections = { personal: true, tasks: false, marketing: true };
    api.crews = { activeCrewId: null, allowedCrews: [] };
    wrap(<MyWork />);
    expect(await screen.findByRole("button", { name: "Tik in" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: /Mijn taken/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Mijn uren/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Mijn dossier/ })).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Marketing" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Nieuwsbrieven/ })).toHaveAttribute("href", "/nieuwsbrieven");
  });

  it("toont niets van de medewerker aan een login zonder actieve medewerker", async () => {
    api.getMyWork.mockResolvedValue({ status: "none" });
    wrap(<MyWork />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/geen actieve medewerker/);
    expect(screen.queryByRole("button", { name: /Tik/ })).toBeNull();
    expect(api.getMyHoursWindow).not.toHaveBeenCalled();
  });

  it("zegt eerlijk dat het portaal nog niet geactiveerd is", async () => {
    api.getMyWork.mockResolvedValue({ status: "unavailable" });
    wrap(<MyWork />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/nog niet geactiveerd/);
  });

  it("meldt een weigering en haalt de toestand opnieuw op", async () => {
    api.clockMyself.mockRejectedValue(new Error("Je bent al ingetikt"));
    wrap(<MyWork />);
    fireEvent.click(await screen.findByRole("button", { name: "Tik in" }));
    await waitFor(() => expect(api.getMyWork.mock.calls.length).toBeGreaterThan(1));
  });
});

describe("Mijn uren en Mijn documenten (verzonnen medewerker)", () => {
  it("toont de uren per dag met het maandtotaal", async () => {
    api.getMyHoursWindow.mockResolvedValue([{ id: "1", clock_in: "2026-11-27T07:00:00Z", clock_out: "2026-11-27T15:30:00Z" }]);
    wrap(<MyHours />);
    expect(await screen.findByText("Totaal 8 u 30")).toBeInTheDocument();
    expect(api.getMyHoursWindow.mock.calls[0]?.[0]).toEqual({ data: { from: expect.any(String), to: expect.any(String) } });
  });

  it("vraagt een downloadlink pas bij de klik, met alleen het document-ID", async () => {
    api.getMyFiles.mockResolvedValue({
      documents: [{ id: DOC, title: "Gedeeld attest", document_type: "certificate", file_name: "attest.pdf", mime_type: "application/pdf", file_size: 20480, expires_on: null, created_at: "2026-11-01T10:00:00Z" }],
      contracts: [{ id: "k1", contract_type: "indefinite", status: "signed", job_title: "Technieker", starts_on: "2026-01-01", ends_on: null, body: "Verzonnen contracttekst", employer_signed_name: "Werkgever", employer_signed_at: "2026-01-01T09:00:00Z", employee_signed_name: "Testpersoon A", employee_signed_at: "2026-01-01T09:05:00Z", created_at: "2025-12-20T09:00:00Z" }],
    });
    api.getMyDocumentUrl.mockRejectedValue(new Error("Document niet gevonden"));
    wrap(<MyDocuments />);
    const button = await screen.findByRole("button", { name: "Gedeeld attest downloaden" });
    expect(api.getMyDocumentUrl).not.toHaveBeenCalled();
    expect(document.querySelector("a[href*='tikklok-documents'], a[href*='sign']")).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(api.getMyDocumentUrl).toHaveBeenCalledWith({ data: { documentId: DOC } }));
    expect(screen.getByText("Technieker")).toBeInTheDocument();
    expect(screen.getByText("Ondertekend")).toBeInTheDocument();
    // Alleen lezen: geen upload-, bewerk- of verwijderknoppen.
    expect(screen.queryByRole("button", { name: /upload|verwijder|bewerk/i })).toBeNull();
    expect(document.querySelector("input[type='file']")).toBeNull();
  });

  it("toont geen documenten aan een login zonder actieve medewerker", async () => {
    api.getMyWork.mockResolvedValue({ status: "none" });
    wrap(<MyDocuments />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(api.getMyFiles).not.toHaveBeenCalled();
  });
});

describe("Mijn uren bij een overlapping", () => {
  const overlap = () => { const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" }).slice(0, 7) + "-01"; return [{ id: "1", clock_in: `${day}T00:00:00Z`, clock_out: `${day}T02:00:00Z` }, { id: "2", clock_in: `${day}T01:00:00Z`, clock_out: `${day}T03:00:00Z` }]; };
  const empty = { balanceMinutes: 0, earnedMinutes: 0, correctedMinutes: 0, recoveredMinutes: 0, paidMinutes: 0, unmatchedMinutes: 0, from: null, until: null, reasons: [], weeks: [] };
  it("waarschuwt de onderaannemer zonder zijn totaal te wijzigen of een saldo te tonen", async () => {
    api.balance = { kind: "contractor" };
    api.getMyHoursWindow.mockResolvedValue(overlap());
    wrap(<MyHours />);
    expect(await screen.findByText(/Overlapping:/)).toBeTruthy();
    expect(screen.getByText("Totaal 4 u 00")).toBeTruthy();
    expect(screen.queryByText("Mijn overuren")).toBeNull();
  });
  it("toont de onderaannemer zijn rooster met beide notaties en vraagt alleen een maand op, geen persoon", async () => {
    api.balance = { kind: "contractor" };
    api.getMyContractorMonth.mockImplementation(async ({ data }: { data: { month: string } }) => buildContractorMonth({ now: "2027-06-01T00:00:00Z", month: data.month, employee: { id: "c", name: "Testpersoon A" }, entries: [{ id: "1", clock_in: `${data.month}-10T12:00:00Z`, clock_out: `${data.month}-10T14:30:00Z` }] }));
    wrap(<MyHours />);
    const grid = await screen.findByRole("region", { name: "Maandrooster" });
    expect(grid).toHaveTextContent("2u30uren en minuten");
    expect(grid).toHaveTextContent("2,50 udecimale uren");
    expect(grid).not.toHaveTextContent(/te werken|overuren|te weinig|verlof/i);
    expect(Object.keys(api.getMyContractorMonth.mock.calls[0]![0].data)).toEqual(["month"]);
  });
  it("telt dubbele tijd bij een vaste medewerker één keer", async () => {
    api.balance = { kind: "employee", requests: [], balance: empty };
    api.getMyHoursWindow.mockResolvedValue(overlap());
    wrap(<MyHours />);
    expect(await screen.findByText("Totaal 3 u 00")).toBeTruthy();
    expect(screen.getByText("Mijn overuren")).toBeTruthy();
    expect(api.getMyContractorMonth).not.toHaveBeenCalled();
  });
});

describe("zonder tikklokcode vanuit Mijn werk", () => {
  const paper = (over = {}) => ({ id: DOC, contract_type: "indefinite", status: "awaiting_signature", job_title: null, starts_on: null, ends_on: null, body: "Artikel 1", employer_signed_name: null, employer_signed_at: null, employer_signature_image: null, employee_signed_name: null, employee_signed_at: null, employee_signature_image: null, created_at: "2026-12-01T08:00:00Z", updated_at: "v1", ...over });
  it("houdt ondertekenen dicht tot er akkoord, naam en handtekening zijn, en vult de naam nooit vooraf in", async () => {
    api.dossier = { kind: "employee", name: "Testpersoon A", profile: null, contracts: [paper()], calculations: { disclaimer: "Enkel ter info.", rows: [{ month: "2026-12", paid: false, workedMinutes: 90, gross: 100, rsz: 13, tax: 2, net: 85, payable: 75, advances: 10, savedMinutes: 30 }] } };
    wrap(<MyDocuments />);
    fireEvent.click(await screen.findByRole("button", { name: "Lezen en ondertekenen", hidden: true }));
    const confirm = screen.getByRole("button", { name: "Ondertekenen" });
    expect(screen.getByLabelText("Je volledige naam")).toHaveValue("");
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.change(screen.getByLabelText("Je volledige naam"), { target: { value: "Testpersoon A" } });
    expect(confirm).toBeDisabled();
    expect(api.signMyOwnContract).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.getByText(/geen officiële loonbrief/)).toHaveTextContent("Enkel ter info.");
    expect(screen.getByText("1u30 · 1,50 u")).toBeInTheDocument();
  });
  it("vraagt vergeten uren aan en toont de reactie van de beheerder", async () => {
    api.hourRequests = [{ id: "r1", clockIn: "2027-01-04T07:00:00Z", clockOut: "2027-01-04T15:00:00Z", note: null, status: "rejected", reply: "Toen was je vrij", createdAt: "x" }];
    api.requestMyHours.mockResolvedValue({ stored: true, overlaps: false });
    wrap(<MyHours />);
    expect(await screen.findByText("Reactie: Toen was je vrij")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Uren aanvragen" }));
    fireEvent.change(screen.getByLabelText("Dag"), { target: { value: "2026-12-31" } });
    fireEvent.change(screen.getByLabelText("Start"), { target: { value: "23:55" } });
    fireEvent.change(screen.getByLabelText("Einde"), { target: { value: "00:20" } });
    expect(screen.getByText("Het einde valt op de volgende dag.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Aanvraag versturen" }));
    await waitFor(() => expect(api.requestMyHours).toHaveBeenCalledWith({ data: { id: expect.any(String), day: "2026-12-31", start: "23:55", end: "00:20", note: "" } }));
  });
  it("vraagt voor een vergeten uittik alleen het einduur, met het echte beginuur", async () => {
    api.openEntries = [{ id: DOC, clockIn: "2027-01-04T07:00:10Z" }];
    api.requestMyHours.mockResolvedValue({ stored: true, overlaps: false });
    wrap(<MyHours />);
    fireEvent.click(await screen.findByRole("button", { name: /Vergeten uit te tikken: ingetikt op 4 januari 2027 om 08:00/ }));
    expect(screen.queryByLabelText("Start")).toBeNull();
    fireEvent.change(screen.getByLabelText("Einde"), { target: { value: "16:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Aanvraag versturen" }));
    await waitFor(() => expect(api.requestMyHours).toHaveBeenCalledWith({ data: { id: expect.any(String), day: "2027-01-04", start: "08:00", end: "16:30", note: "", entryId: DOC } }));
    api.openEntries = [];
  });
  it("houdt afgesloten uren en een lopende registratie uit elkaar", async () => {
    const now = Date.now(), at = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
    api.getMyHoursWindow.mockResolvedValue([{ id: "1", clock_in: at(6), clock_out: at(4) }, { id: "2", clock_in: at(1.5), clock_out: null }]);
    wrap(<MyHours />);
    expect(await screen.findByText("Totaal 2 u 00")).toBeInTheDocument();
    expect(screen.getByTestId("voorlopig")).toHaveTextContent("Loopt nog: 1 u 30 (voorlopig)");
    cleanup();
    api.getMyHoursWindow.mockResolvedValue([{ id: "2", clock_in: at(20), clock_out: null }]);
    wrap(<MyHours />);
    expect(await screen.findByText("Totaal 0 min")).toBeInTheDocument();
    expect(screen.getByTestId("voorlopig")).toHaveTextContent("vergeten uittik telt nog niet mee");
  });
});
