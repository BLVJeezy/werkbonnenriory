import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { ComponentType } from "react";
const mocks = vi.hoisted(() => ({ navigate: vi.fn(), verifyOtp: vi.fn(), rpc: vi.fn(), updateUser: vi.fn(), signOut: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (options: unknown) => ({ options }), useNavigate: () => mocks.navigate }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc, auth: { verifyOtp: mocks.verifyOtp, updateUser: mocks.updateUser, signOut: mocks.signOut } } }));
import { Route } from "@/routes/admin-uitnodiging";
const Invitation = Route.options.component as ComponentType;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyOtp.mockResolvedValue({ data: { user: { id: "person", email: "person@example.be" }, session: {} }, error: null });
  mocks.rpc.mockResolvedValue({ data: true, error: null });
  mocks.updateUser.mockResolvedValue({ error: null });
  window.history.replaceState(null, "", "/admin-uitnodiging#token=" + "a".repeat(64) + "&type=recovery&role=marketing");
});
it("controleert marketing in plaats van admin en stuurt na opslaan naar Klanten", async () => {
  render(<Invitation />);
  await screen.findByRole("heading", { name: "Marketinguitnodiging" });
  fireEvent.click(screen.getByRole("button", { name: "Uitnodiging openen" }));
  await screen.findByLabelText("Nieuw wachtwoord");
  expect(mocks.rpc).toHaveBeenCalledWith("has_role", { _user_id: "person", _role: "marketing" });
  fireEvent.change(screen.getByLabelText("Nieuw wachtwoord"), { target: { value: "test-password" } });
  fireEvent.change(screen.getByLabelText("Wachtwoord herhalen"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Wachtwoord opslaan" }));
  await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/klanten" }));
  expect(mocks.updateUser).toHaveBeenCalledWith({ password: "test-password" });
});
it("geeft geen toegang als de rol niet past bij de uitnodiging", async () => {
  mocks.rpc.mockResolvedValue({ data: false, error: null });
  render(<Invitation />);
  await screen.findByRole("heading", { name: "Marketinguitnodiging" });
  fireEvent.click(screen.getByRole("button", { name: "Uitnodiging openen" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("niet de toegang"));
  expect(mocks.signOut).toHaveBeenCalled(); expect(mocks.updateUser).not.toHaveBeenCalled();
});
it("behoudt de admincontrole voor beheerderuitnodigingen", async () => {
  window.history.replaceState(null, "", "/admin-uitnodiging#token=" + "a".repeat(64) + "&type=recovery");
  render(<Invitation />);
  fireEvent.click(screen.getByRole("button", { name: "Uitnodiging openen" }));
  await screen.findByLabelText("Nieuw wachtwoord");
  expect(mocks.rpc).toHaveBeenCalledWith("has_role", { _user_id: "person", _role: "admin" });
});