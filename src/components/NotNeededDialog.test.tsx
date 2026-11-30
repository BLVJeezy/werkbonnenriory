// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NotNeededDialog } from "./NotNeededDialog";

afterEach(cleanup);
const setup = (onConfirm = vi.fn(async (_reason: string): Promise<string | null> => null)) => {
  const onCancel = vi.fn();
  render(<NotNeededDialog taskLabel="Taak van Testklant" onCancel={onCancel} onConfirm={onConfirm} />);
  return { onCancel, onConfirm, field: screen.getByLabelText("Reden (verplicht)"), save: screen.getByRole("button", { name: "Wegzetten als niet meer nodig" }) };
};

describe("NotNeededDialog", () => {
  it("blokkeert lege invoer en enkel spaties", async () => {
    const { onConfirm, field, save } = setup();
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain("Vul een reden in");
    fireEvent.change(field, { target: { value: "   \n " } });
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain("Vul een reden in");
    expect(onConfirm).not.toHaveBeenCalled();
  });
  it("annuleren wijzigt niets", () => {
    const { onCancel, onConfirm, field } = setup();
    fireEvent.change(field, { target: { value: "Klant belde af" } });
    fireEvent.click(screen.getByRole("button", { name: "Annuleren" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
  it("geeft de getrimde reden door bij bevestigen", async () => {
    const { onConfirm, field, save } = setup();
    fireEvent.change(field, { target: { value: "  Klant belde af  " } });
    fireEvent.click(save);
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith("Klant belde af"));
  });
  it("toont een fout en blijft open als opslaan mislukt", async () => {
    const { onCancel, field, save } = setup(vi.fn(async () => "Wegzetten is mislukt."));
    fireEvent.change(field, { target: { value: "Dubbele aanvraag" } });
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain("Wegzetten is mislukt.");
    expect(onCancel).not.toHaveBeenCalled();
  });
});
