import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Verzonnen gegevens: serverfuncties worden nagebootst; geen echte login, medewerker of database.
const access = vi.hoisted(() => ({ getClockAccess: vi.fn(), getClockAccessHistory: vi.fn(), saveClockAccess: vi.fn(), saveClockWriter: vi.fn(), saveKioskEnforcement: vi.fn() }));
const notices = vi.hoisted(() => ({ getMyNotices: vi.fn(), acknowledgeMyNotices: vi.fn(), acknowledgeMyMessages: vi.fn() }));
vi.mock("@/lib/clock-access.functions", () => access);
vi.mock("@/lib/tikklok/notices.functions", () => notices);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a href={to} className={className}>{children}</a> }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ClockAccess, ClockCutover } from "@/components/employee-portal/ClockAccess";
import { MyNotices, NoticeCenter } from "@/components/employee-portal/Notices";

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const EMP = "00000000-0000-4000-8000-0000000000e1";
const row = (over: Record<string, unknown> = {}) => ({ employee_id: EMP, status: "off", decided: false, suggested: false, ends_on: null, has_login: true, open_clock_in: null, ...over });
const settings = (over: Record<string, unknown> = {}) => ({ clock_writer: "standalone", kiosk_enforced: false, undecided: 0, open_shifts: 0, ...over });
const notice = (key: string, title: string, over: Record<string, unknown> = {}) => ({ key, date: "2026-12-04", title, body: "", birthday: false, forAll: true, kind: "ahead", lead: 2, time: null, label: "Over 2 dagen", ...over });

beforeEach(() => {
  window.innerWidth = 390;
  for (const fn of [...Object.values(access), ...Object.values(notices)]) fn.mockReset();
  access.getClockAccess.mockResolvedValue({ ready: true, rows: [row()], settings: settings() });
  access.getClockAccessHistory.mockResolvedValue([]);
  access.saveClockAccess.mockResolvedValue({ ok: true, openShift: false, closed: false });
  access.saveClockWriter.mockResolvedValue({ ok: true });
  access.saveKioskEnforcement.mockResolvedValue({ ok: true });
  notices.getMyNotices.mockResolvedValue({ employee: true, due: [], history: [] });
  notices.acknowledgeMyNotices.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("Beheerder — Mag in- en uittikken", () => {
  const open = async (active = true) => {
    wrap(<ClockAccess employeeId={EMP} employeeName="Testpersoon A" active={active} />);
    fireEvent.click(await screen.findByRole("button", { name: /tikken/i }));
    return screen.findByRole("dialog");
  };

  it("staat standaard uit en kent pas toe na een uitdrukkelijke klik", async () => {
    const dialog = await open();
    expect(await within(dialog).findByText("Mag niet tikken")).toBeInTheDocument();
    expect(access.saveClockAccess).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Toestaan" }));
    await waitFor(() => expect(access.saveClockAccess).toHaveBeenCalledWith({ data: { employeeId: EMP, allowed: true, endsOn: null } }));
  });

  it("toont een bestaande tikker als voorstel, niet als toekenning", async () => {
    access.getClockAccess.mockResolvedValue({ ready: true, rows: [row({ suggested: true })], settings: settings({ undecided: 1 }) });
    const dialog = await open();
    expect(await within(dialog).findByText(/er wordt niets toegekend tot je zelf/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tikken: nog beslissen", hidden: true })).toBeInTheDocument();
    expect(access.saveClockAccess).not.toHaveBeenCalled();
  });

  it("vraagt bij intrekken wat er met een open registratie gebeurt en eist tijdstip en reden om af te sluiten", async () => {
    access.getClockAccess.mockResolvedValue({ ready: true, rows: [row({ status: "allowed", decided: true, open_clock_in: "2026-12-01T07:00:00Z" })], settings: settings() });
    const dialog = await open();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Intrekken" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: /Nu afsluiten/ }));
    const confirm = within(dialog).getByRole("button", { name: "Ja, intrekken" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText("Reden (verplicht)"), { target: { value: "Vergeten uit te tikken" } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(access.saveClockAccess).toHaveBeenCalledTimes(1));
    const sent = access.saveClockAccess.mock.calls[0]?.[0].data;
    expect(sent).toMatchObject({ employeeId: EMP, allowed: false, openShift: "close", note: "Vergeten uit te tikken" });
    expect(Number.isNaN(Date.parse(sent.closeAt))).toBe(false);
  });

  it("laat een open registratie standaard staan bij intrekken", async () => {
    access.getClockAccess.mockResolvedValue({ ready: true, rows: [row({ status: "allowed", decided: true, open_clock_in: "2026-12-01T07:00:00Z" })], settings: settings() });
    const dialog = await open();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Intrekken" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ja, intrekken" }));
    await waitFor(() => expect(access.saveClockAccess).toHaveBeenCalledWith({ data: { employeeId: EMP, allowed: false, openShift: "keep", closeAt: null } }));
  });

  it("annuleren wijzigt niets en een inactieve medewerker kan niets krijgen", async () => {
    access.getClockAccess.mockResolvedValue({ ready: true, rows: [row({ status: "allowed", decided: true })], settings: settings() });
    const dialog = await open(false);
    expect(await within(dialog).findByText("Deze medewerker is niet actief.")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Einddag opslaan" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Intrekken" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    expect(access.saveClockAccess).not.toHaveBeenCalled();
  });

  it("meldt eerlijk dat de database nog niet klaar is", async () => {
    access.getClockAccess.mockResolvedValue({ ready: false, rows: [], settings: null });
    const dialog = await open();
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("nog niet geactiveerd");
  });

  it("overschakelen: schrijver pas na de getypte bevestiging, PIN-controle pas als iedereen beslist is", async () => {
    access.getClockAccess.mockResolvedValue({ ready: true, rows: [row()], settings: settings({ undecided: 2, open_shifts: 1 }) });
    wrap(<ClockCutover />);
    fireEvent.click(await screen.findByRole("button", { name: /Tikklok: nog de losse tikklok/ }));
    const dialog = await screen.findByRole("dialog");
    const go = within(dialog).getByRole("button", { name: "Werkbonnen wordt de tikklok" });
    expect(go).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Controle aanzetten" })).toBeDisabled();
    expect(within(dialog).getByText(/Voor 2 bestaande tikkers is nog niets beslist/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/Typ "OUDE TIKKLOK GESTOPT"/), { target: { value: "OUDE TIKKLOK GESTOPT" } });
    fireEvent.click(go);
    await waitFor(() => expect(access.saveClockWriter).toHaveBeenCalledWith({ data: { writer: "integrated", confirmation: "OUDE TIKKLOK GESTOPT" } }));
    expect(access.saveKioskEnforcement).not.toHaveBeenCalled();
  });
});

describe("Medewerker — meldingen uit de agenda", () => {
  it("toont meerdere meldingen in één pop-up en bevestigt ze samen", async () => {
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [notice("event:1:d2", "Toolboxmeeting"), notice("event:2", "Keuring bestelwagen", { kind: "day", label: "Vandaag", forAll: false, date: "2026-12-02" })], history: [] });
    wrap(<NoticeCenter enabled />);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("2 meldingen uit de agenda")).toBeInTheDocument();
    expect(within(dialog).getByText(/alleen voor jou/)).toBeInTheDocument();
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [], history: [] });
    fireEvent.click(within(dialog).getByRole("button", { name: "Gelezen" }));
    await waitFor(() => expect(notices.acknowledgeMyNotices).toHaveBeenCalledWith({ data: { items: [{ key: "event:1:d2", date: "2026-12-04" }, { key: "event:2", date: "2026-12-02" }] } }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("'Later' sluit zonder te bevestigen en opent niet opnieuw voor dezelfde melding", async () => {
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [notice("event:1:d2", "Toolboxmeeting")], history: [] });
    const view = wrap(<NoticeCenter enabled />);
    fireEvent.click(await screen.findByRole("button", { name: "Later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(notices.acknowledgeMyNotices).not.toHaveBeenCalled();
    view.rerender(<QueryClientProvider client={new QueryClient()}><NoticeCenter enabled /></QueryClientProvider>);
    expect(screen.queryByText("1 melding uit de agenda")).not.toBeInTheDocument();
  });

  it("een mislukte bevestiging geeft geen lus: de pop-up blijft één keer staan", async () => {
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [notice("event:1:d2", "Toolboxmeeting")], history: [] });
    notices.acknowledgeMyNotices.mockRejectedValue(new Error("Geen verbinding"));
    wrap(<NoticeCenter enabled />);
    fireEvent.click(await screen.findByRole("button", { name: "Gelezen" }));
    await waitFor(() => expect(notices.acknowledgeMyNotices).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "Gelezen" })).toBeEnabled();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("verdwijnt wanneer een ander toestel al bevestigde, en toont niets voor wie geen medewerker is", async () => {
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [notice("event:1:d2", "Toolboxmeeting")], history: [] });
    wrap(<NoticeCenter enabled />);
    await screen.findByRole("dialog");
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [], history: [{ key: "event:1:d2", date: "2026-12-04", title: "Toolboxmeeting", label: "Over 2 dagen", readAt: "2026-12-02T07:00:00Z" }] });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    cleanup();
    wrap(<NoticeCenter enabled={false} />);
    expect(notices.getMyNotices).toHaveBeenCalledTimes(2);
  });

  it("vraagt voor elk bericht van de werkgever een eigen bevestiging, na de agenda", async () => {
    const message = (id: string, title: string) => ({ id, title, body: "tekst", created_at: "2026-12-02T07:00:00Z", for_all: false, read_at: null });
    const messages = { unread: [message("m1", "Werkkledij"), message("m2", "Planning")], history: [] };
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [notice("event:1", "Teamlunch")], history: [], messages });
    notices.acknowledgeMyMessages.mockResolvedValue({ acknowledged: 1 });
    wrap(<NoticeCenter enabled />);
    expect(await screen.findByText("1 melding uit de agenda")).toBeInTheDocument();
    expect(screen.queryByText("Werkkledij")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    fireEvent.click(await screen.findByRole("button", { name: "Werkkledij gelezen" }));
    await waitFor(() => expect(notices.acknowledgeMyMessages).toHaveBeenCalledWith({ data: { ids: ["m1"] } }));
    expect(notices.acknowledgeMyNotices).not.toHaveBeenCalled();
  });

  it("laat het tikken met rust wanneer meldingen niet laden", async () => {
    notices.getMyNotices.mockRejectedValue(new Error("stuk"));
    wrap(<><button type="button">Tik in</button><NoticeCenter enabled /></>);
    await waitFor(() => expect(notices.getMyNotices).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tik in" })).toBeEnabled();
  });

  it("inbox: te lezen en al gelezen, per melding te bevestigen", async () => {
    notices.getMyNotices.mockResolvedValue({ employee: true, due: [notice("event:1:d2", "Toolboxmeeting")], history: [{ key: "event:9", date: "2026-11-20", title: "Brandoefening", label: "Vandaag", readAt: "2026-11-20T07:30:00Z" }] });
    wrap(<MyNotices />);
    expect(await screen.findByText("Te lezen (1)")).toBeInTheDocument();
    expect(screen.getByText("Brandoefening")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gelezen" }));
    await waitFor(() => expect(notices.acknowledgeMyNotices).toHaveBeenCalledWith({ data: { items: [{ key: "event:1:d2", date: "2026-12-04" }] } }));
  });
});
