import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => mocks.send }));
vi.mock("@/lib/login-invitation-email.functions", () => ({ sendLoginInvitationEmail: {} }));
import { LoginEmailInvite } from "./LoginEmailInvite";
beforeEach(() => vi.clearAllMocks());
it("verstuurt alleen na expliciete bevestiging naar het ingevoerde adres", async () => {
  mocks.send.mockResolvedValue({ accepted: true, email: "person@example.be" });
  render(<LoginEmailInvite id="crew-id" name="M&M agro" kind="crew" />);
  fireEvent.click(screen.getByRole("button", { name: "Uitnodigen via mail" }));
  expect(mocks.send).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox", { name: "E-mailadres ontvanger" }), { target: { value: "person@example.be" } });
  fireEvent.click(screen.getByRole("button", { name: "Uitnodiging versturen" }));
  await waitFor(() => expect(mocks.send).toHaveBeenCalledWith({ data: { id: "crew-id", kind: "crew", email: "person@example.be" } }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});
it("houdt het formulier open bij een mailboxfout zonder succes te tonen", async () => {
  mocks.send.mockRejectedValue(new Error("Koppel eerst de mailbox"));
  render(<LoginEmailInvite id="employee-id" name="Jan" kind="employee" initialEmail="jan@example.be" />);
  fireEvent.click(screen.getByRole("button", { name: "Uitnodigen via mail" }));
  fireEvent.click(screen.getByRole("button", { name: "Uitnodiging versturen" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Koppel eerst de mailbox"));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
});
it("laat een beheerder alleen op het geregistreerde adres uitnodigen", () => {
  render(<LoginEmailInvite id="admin-id" name="admin@example.be" kind="admin" initialEmail="admin@example.be" />);
  fireEvent.click(screen.getByRole("button", { name: "Uitnodigen via mail" }));
  expect(screen.getByRole("textbox", { name: "E-mailadres ontvanger" })).toHaveAttribute("readonly");
  expect(screen.getByRole("textbox", { name: "E-mailadres ontvanger" })).toHaveValue("admin@example.be");
});