import { describe, expect, it } from "vitest";
import { assertInvoiceMailbox, senderAddress, INVOICE_MAILBOX_ADDRESS } from "@/lib/mail-senders";
import { invoiceMail } from "@/lib/invoice-delivery";
import { DEFAULT_COMPANY_PROFILE } from "@/lib/company-profile";

describe("mailbox per bedrijf", () => {
  it("het eerste bedrijf blijft versturen vanuit boekhouding@riory.be", () => {
    expect(senderAddress(true, "iets@anders.be")).toBe(INVOICE_MAILBOX_ADDRESS);
  });
  it("een ander bedrijf verstuurt vanuit zijn eigen bedrijfsmailadres", () => {
    expect(senderAddress(false, " Info@BijZinspiratie.be ")).toBe("info@bijzinspiratie.be");
  });
  it("zonder bedrijfsmailadres kan een ander bedrijf geen mailbox koppelen", () => {
    expect(() => senderAddress(false, "")).toThrow(/e-mailadres van je bedrijf/);
    expect(() => senderAddress(false, null)).toThrow();
  });
  it("een andere mailbox dan die van het bedrijf wordt geweigerd", () => {
    expect(() => assertInvoiceMailbox({ mail: "boekhouding@riory.be" }, "info@bijzinspiratie.be")).toThrow(/info@bijzinspiratie.be/);
    expect(assertInvoiceMailbox({ mail: "INFO@bijzinspiratie.be" }, "info@bijzinspiratie.be")).toBe("info@bijzinspiratie.be");
    expect(() => assertInvoiceMailbox({ mail: "info@bijzinspiratie.be" })).toThrow(/boekhouding@riory.be/);
  });
  it("de factuurmail van een ander bedrijf noemt Riory nergens", () => {
    const profile = { ...DEFAULT_COMPANY_PROFILE, email: "info@bijzinspiratie.be", website: "", ownBrand: { name: "Zinspiratie", vat: "BE0800143793" } };
    const m = invoiceMail("klant@voorbeeld.be", "2026-0001", "AAAA", "pdf", "Factuur", undefined, false, profile).message;
    expect(m.subject).toBe("Factuur 2026-0001 — Zinspiratie");
    expect(m.body.content).not.toMatch(/riory/i);
    expect(m.body.content).toContain("Zinspiratie");
  });
  it("de factuurmail van het eerste bedrijf blijft ongewijzigd", () => {
    const m = invoiceMail("klant@voorbeeld.be", "2026-0001", "AAAA", "pdf").message;
    expect(m.subject).toBe("Factuur 2026-0001 — Riory");
    expect(m.body.content).toContain("boekhouding@riory.be");
  });
});
