import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { brusselsDay, shiftDay, PLANNING_NOT_ALLOWED } from "@/lib/role-grants";

// Verzonnen gegevens: serverfuncties en rol worden nagebootst; geen echte login, medewerker of database.
const api = vi.hoisted(() => ({
  getRoleGrants: vi.fn(), getRoleHistory: vi.fn(), grantEmployeeRole: vi.fn(), revokeEmployeeRole: vi.fn(),
  getPlanningBoard: vi.fn(), moveTaskInPlanning: vi.fn(),
  until: "2099-08-03" as string | null,
}));
vi.mock("@/lib/role-grants.functions", () => api);
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a href={to} className={className}>{children}</a> }));
vi.mock("@/lib/use-role", () => ({ usePlanningUntil: () => api.until }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PlanningBoard } from "@/components/employee-portal/PlanningBoard";
import { RoleGrants } from "@/components/employee-portal/RoleGrants";

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const EMP = "00000000-0000-4000-8000-0000000000e1";
const today = brusselsDay();
const grantRow = (over: Record<string, unknown>) => ({ id: "g1", employee_id: EMP, role: "planning", starts_on: today, ends_on: shiftDay(today, 14), status: "active", granted_at: "2026-07-01T08:00:00Z", revoked_at: null, revoke_reason: null, ...over });

beforeEach(() => {
  window.innerWidth = 390;
  api.until = "2099-08-03";
  for (const fn of [api.getRoleGrants, api.getRoleHistory, api.grantEmployeeRole, api.revokeEmployeeRole, api.getPlanningBoard, api.moveTaskInPlanning]) fn.mockReset();
  api.getRoleGrants.mockResolvedValue({ ready: true, grants: [] });
  api.getRoleHistory.mockResolvedValue({ events: [], moves: [] });
  api.grantEmployeeRole.mockResolvedValue({ ok: true, grantId: "g2" });
  api.revokeEmployeeRole.mockResolvedValue({ ok: true });
  api.moveTaskInPlanning.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

describe("Beheerder — tijdelijke rollen toekennen", () => {
  const open = async (props: Partial<{ hasLogin: boolean; active: boolean }> = {}) => {
    wrap(<RoleGrants employeeId={EMP} employeeName="Testpersoon A" hasLogin={props.hasLogin ?? true} active={props.active ?? true} />);
    fireEvent.click(await screen.findByRole("button", { name: /Tijdelijke rollen|Planning/ }));
    return screen.findByRole("dialog");
  };

  it("toont wat Planning wel en niet mag en vraagt een begin- en einddatum", async () => {
    const dialog = await open();
    expect(within(dialog).getByText("Mag niet")).toBeTruthy();
    expect(within(dialog).getByText("Taken aanmaken of verwijderen")).toBeTruthy();
    expect(within(dialog).getByText("Personeelsgegevens, instellingen, logins of rechten beheren")).toBeTruthy();
    expect((within(dialog).getByLabelText("Begindatum") as HTMLInputElement).value).toBe(today);
    expect((within(dialog).getByRole("button", { name: "Planning toekennen" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("toont de einddag duidelijk als inbegrepen en kent toe met precies de gekozen dagen", async () => {
    const dialog = await open();
    const end = shiftDay(today, 14);
    fireEvent.change(within(dialog).getByLabelText("Einddatum (inbegrepen)"), { target: { value: end } });
    expect(within(dialog).getByText(/^Geldig van .* tot en met .*De einddag telt volledig mee/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Planning toekennen" }));
    await waitFor(() => expect(api.grantEmployeeRole).toHaveBeenCalledWith({ data: { employeeId: EMP, role: "planning", startsOn: today, endsOn: end } }));
  });

  it("weigert een einddatum vóór de begindatum zonder iets te versturen", async () => {
    const dialog = await open();
    fireEvent.change(within(dialog).getByLabelText("Begindatum"), { target: { value: shiftDay(today, 10) } });
    fireEvent.change(within(dialog).getByLabelText("Einddatum (inbegrepen)"), { target: { value: shiftDay(today, 5) } });
    expect(within(dialog).getByRole("alert").textContent).toMatch(/vóór de begindatum/);
    expect((within(dialog).getByRole("button", { name: "Planning toekennen" }) as HTMLButtonElement).disabled).toBe(true);
    expect(api.grantEmployeeRole).not.toHaveBeenCalled();
  });

  it("laat niets toekennen aan een medewerker zonder login", async () => {
    const dialog = await open({ hasLogin: false });
    expect(within(dialog).getByRole("alert").textContent).toMatch(/persoonlijke login/);
    expect((within(dialog).getByLabelText("Begindatum") as HTMLInputElement).disabled).toBe(true);
  });

  it("toont gepland, actief, verlopen en ingetrokken en laat alleen lopende of geplande toekenningen intrekken", async () => {
    api.getRoleGrants.mockResolvedValue({ ready: true, grants: [
      grantRow({ id: "g1", status: "active" }),
      grantRow({ id: "g2", status: "scheduled", starts_on: shiftDay(today, 30), ends_on: shiftDay(today, 40) }),
      grantRow({ id: "g3", status: "expired", starts_on: "2026-01-05", ends_on: "2026-01-09" }),
      grantRow({ id: "g4", status: "revoked", starts_on: "2026-02-02", ends_on: "2026-02-06", revoked_at: "2026-02-03T09:00:00Z" }),
      grantRow({ id: "g5", employee_id: "00000000-0000-4000-8000-0000000000e2", status: "active" }),
    ] });
    const dialog = await open();
    const list = within(dialog).getByRole("list", { name: "Toekenningen Planning" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    for (const label of ["Actief", "Gepland", "Verlopen", "Ingetrokken"]) expect(within(list).getByText(label)).toBeTruthy();
    expect(within(list).getAllByRole("button", { name: "Intrekken" })).toHaveLength(2);
  });

  it("trekt vroegtijdig in na een uitdrukkelijke bevestiging; annuleren verandert niets", async () => {
    api.getRoleGrants.mockResolvedValue({ ready: true, grants: [grantRow({})] });
    const dialog = await open();
    fireEvent.click(within(dialog).getByRole("button", { name: "Intrekken" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    expect(api.revokeEmployeeRole).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Intrekken" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ja, nu intrekken" }));
    await waitFor(() => expect(api.revokeEmployeeRole).toHaveBeenCalledWith({ data: { grantId: "g1" } }));
  });

  it("toont de historiek van toekennen en intrekken", async () => {
    api.getRoleHistory.mockResolvedValue({ moves: [], events: [
      { id: "e2", grant_id: "g1", role: "planning", action: "auto_revoked", starts_on: "2026-07-20", ends_on: "2026-08-03", by_admin: false, detail: "Medewerker inactief of login gewijzigd", created_at: "2026-07-25T08:00:00Z" },
      { id: "e1", grant_id: "g1", role: "planning", action: "granted", starts_on: "2026-07-20", ends_on: "2026-08-03", by_admin: true, detail: null, created_at: "2026-07-01T08:00:00Z" },
    ] });
    const dialog = await open();
    expect(await within(dialog).findByText(/Toegekend door de beheerder: Planning van maandag 20 juli 2026 tot en met maandag 3 augustus 2026/)).toBeTruthy();
    expect(within(dialog).getByText(/Automatisch ingetrokken.*Medewerker inactief/)).toBeTruthy();
  });

  it("meldt het wanneer de database nog niet klaar is", async () => {
    api.getRoleGrants.mockResolvedValue({ ready: false, grants: [] });
    const dialog = await open();
    expect(within(dialog).getByRole("alert").textContent).toMatch(/nog niet geactiveerd/);
  });
});

describe("Medewerker — planning", () => {
  const C1 = "00000000-0000-4000-8000-0000000000c1";
  const C2 = "00000000-0000-4000-8000-0000000000c2";
  const task = (over: Record<string, unknown>) => ({ id: "t1", number: null, customer_name: "Klant één", street: "Teststraat", house_number: "1", postal_code: "3740", city: "Bilzen", description: "Ontstoppen", scheduled_date: today, scheduled_from: null, scheduled_until: null, technician_id: C1, status: "toegewezen", urgent: false, first_customer: false, sort_order: 1, lock_reason: null, received_at: "2026-12-04T23:30:00Z", created_at: null, ...over });
  const board = (tasks: unknown[]) => api.getPlanningBoard.mockResolvedValue({ crews: [{ id: C1, name: "Testploeg 1", color: null }, { id: C2, name: "Testploeg 2", color: null }], tasks });

  it("toont de planning met einddag en zonder knop om taken te maken of te verwijderen", async () => {
    board([task({}), task({ id: "t2", customer_name: "Klant zonder dag", scheduled_date: null, technician_id: null, status: "nieuw" })]);
    wrap(<PlanningBoard />);
    expect(await screen.findByText("Klant één")).toBeTruthy();
    expect(screen.getByText(/tot en met 3 aug 2099 \(die dag inbegrepen\)/)).toBeTruthy();
    expect(within(screen.getByRole("region", { name: /Nog in te plannen/ })).getByText("Klant zonder dag")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /nieuw|aanmaken|toevoegen|verwijder/i })).toBeNull();
    expect(document.body.textContent).not.toMatch(/€|prijs|factuur/i);
  });

  it("verplaatst naar een andere dag en ploeg en stuurt alleen de gewijzigde velden", async () => {
    board([task({})]);
    wrap(<PlanningBoard />);
    fireEvent.click(await screen.findByRole("button", { name: "Verplaatsen: Klant één" }));
    const dialog = await screen.findByRole("dialog");
    const next = shiftDay(today, 2);
    fireEvent.change(within(dialog).getByLabelText("Dag"), { target: { value: next } });
    fireEvent.change(within(dialog).getByLabelText("Ploeg"), { target: { value: C2 } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Opslaan" }));
    await waitFor(() => expect(api.moveTaskInPlanning).toHaveBeenCalledWith({ data: { workOrderId: "t1", patch: { scheduled_date: next, technician_id: C2 } } }));
  });

  it("verstuurt niets zonder wijziging, bij annuleren of bij een fout tijdsvak", async () => {
    board([task({})]);
    wrap(<PlanningBoard />);
    fireEvent.click(await screen.findByRole("button", { name: "Verplaatsen: Klant één" }));
    const dialog = await screen.findByRole("dialog");
    expect((within(dialog).getByRole("button", { name: "Opslaan" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText("Van (optioneel)"), { target: { value: "12:00" } });
    fireEvent.change(within(dialog).getByLabelText("Tot (optioneel)"), { target: { value: "08:00" } });
    expect(within(dialog).getByRole("alert").textContent).toMatch(/einduur/);
    expect((within(dialog).getByRole("button", { name: "Opslaan" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuleren" }));
    expect(api.moveTaskInPlanning).not.toHaveBeenCalled();
  });

  it("toont vergrendelde taken zonder verplaatsknop", async () => {
    board([task({ lock_reason: "customer_appointment" })]);
    wrap(<PlanningBoard />);
    expect(await screen.findByText(/uitnodiging aan de klant/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Verplaatsen/ })).toBeNull();
  });

  it("toont geen planning wanneer de server de rol weigert (verlopen, ingetrokken of nooit toegekend)", async () => {
    api.getPlanningBoard.mockRejectedValue(new Error(PLANNING_NOT_ALLOWED));
    wrap(<PlanningBoard />);
    expect((await screen.findByRole("alert")).textContent).toBe(PLANNING_NOT_ALLOWED);
    expect(screen.queryByRole("button", { name: /Verplaatsen/ })).toBeNull();
  });

  it("sluit af wanneer de rol tijdens het werken verloopt", async () => {
    board([task({})]);
    api.moveTaskInPlanning.mockRejectedValue(new Error(PLANNING_NOT_ALLOWED));
    wrap(<PlanningBoard />);
    fireEvent.click(await screen.findByRole("button", { name: "Verplaatsen: Klant één" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Dag"), { target: { value: shiftDay(today, 1) } });
    api.getPlanningBoard.mockRejectedValue(new Error(PLANNING_NOT_ALLOWED));
    fireEvent.click(within(dialog).getByRole("button", { name: "Opslaan" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await screen.findByRole("alert")).textContent).toBe(PLANNING_NOT_ALLOWED);
  });
});
