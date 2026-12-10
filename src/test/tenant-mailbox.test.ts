import { describe, expect, it } from "vitest";
import { assertInvoiceMailbox, senderAddress, mailboxAddress, cleanMailboxAddress, INVOICE_MAILBOX_ADDRESS } from "@/lib/mail-senders";
import { invoiceMail } from "@/lib/invoice-delivery";
import { DEFAULT_COMPANY_PROFILE } from "@/lib/company-profile";

describe("mailbox per bedrijf", () => {
  it.each(["invoice", "appointment", "general"] as const)("gebruikt de eigen mailbox voor %s, nooit Riory", (purpose) => {
    expect(mailboxAddress(false, "info@bijzinspiratie.be", purpose)).toBe("info@bijzinspiratie.be");
    expect(() => mailboxAddress(false, null, purpose)).toThrow();
    for (const address of ["boekhouding@riory.be", "afspraak@riory.be", "info@riory.be"]) expect(() => mailboxAddress(false, address, purpose)).toThrow();
    expect(() => assertInvoiceMailbox({ mail: "afspraak@riory.be" }, mailboxAddress(false, "info@bijzinspiratie.be", purpose))).toThrow();
  });
  it("een bedrijf gebruikt per onderdeel het adres dat het zelf invulde, anders zijn bedrijfsmailadres", () => {
    const own = { invoice: "facturen@bijzinspiratie.be", appointment: " Afspraken@BijZinspiratie.be ", general: "" };
    expect(mailboxAddress(false, "info@bijzinspiratie.be", "invoice", own)).toBe("facturen@bijzinspiratie.be");
    expect(mailboxAddress(false, "info@bijzinspiratie.be", "appointment", own)).toBe("afspraken@bijzinspiratie.be");
    expect(mailboxAddress(false, "info@bijzinspiratie.be", "general", own)).toBe("info@bijzinspiratie.be");
    expect(mailboxAddress(false, null, "invoice", own)).toBe("facturen@bijzinspiratie.be");
    expect(() => mailboxAddress(false, null, "general", own)).toThrow();
    expect(() => mailboxAddress(false, "info@bijzinspiratie.be", "invoice", { invoice: "boekhouding@riory.be" })).toThrow(/uitsluitend voor Riory/);
    expect(mailboxAddress(true, null, "invoice", own)).toBe("boekhouding@riory.be");
  });
  it("een ingevuld mailadres wordt opgeschoond, leeg wist het, Riory en ongeldige adressen worden geweigerd", () => {
    expect(cleanMailboxAddress("  Facturen@BijZinspiratie.be ")).toBe("facturen@bijzinspiratie.be");
    expect(cleanMailboxAddress("  ")).toBeNull();
    expect(() => cleanMailboxAddress("info@riory.be")).toThrow(/uitsluitend voor Riory/);
    expect(() => cleanMailboxAddress("geen adres")).toThrow(/geen geldig/);
  });
  it("behoudt de drie bestaande Riory-mailboxen", () => {
    expect(mailboxAddress(true, null, "invoice")).toBe("boekhouding@riory.be");
    expect(mailboxAddress(true, null, "appointment")).toBe("afspraak@riory.be");
    expect(mailboxAddress(true, null, "general")).toBe("info@riory.be");
  });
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
