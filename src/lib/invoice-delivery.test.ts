import { describe, expect, it, vi } from "vitest";
import { deliverInvoice, invoiceMailWithCc, sendConfirmText } from "./invoice-delivery";

const mk = () => ({ sendWithCc: vi.fn().mockResolvedValue(undefined), sendUbl: vi.fn().mockResolvedValue(undefined), record: vi.fn().mockResolvedValue(undefined) });

describe("invoice delivery", () => {
  it("sends every invoice, also for private customers, in one mail with OkiOki hidden in BCC", async () => {
    const f = mk();
    await deliverInvoice({ customer: { email: "klant@example.be", vatNumber: null }, pdfSent: false, okiokiSent: false, ...f });
    expect(f.sendWithCc).toHaveBeenCalledWith("klant@example.be");
    expect(f.sendUbl).not.toHaveBeenCalled();
    expect(f.record.mock.calls).toEqual([["pdf"], ["okioki"]]);
  });
  it("retries only OkiOki after an older PDF-only send", async () => {
    const f = mk();
    await deliverInvoice({ customer: { email: "klant@example.be", vatNumber: null }, pdfSent: true, okiokiSent: false, ...f });
    expect(f.sendWithCc).not.toHaveBeenCalled();
    expect(f.sendUbl).toHaveBeenCalledWith("BE0840931404701144@okioki.app");
  });
  it("does not record a failed mail", async () => {
    const f = { ...mk(), sendWithCc: vi.fn().mockRejectedValue(new Error("Mail geweigerd")) };
    await expect(deliverInvoice({ customer: { email: "k@x.be", vatNumber: null }, pdfSent: false, okiokiSent: false, ...f })).rejects.toThrow("Mail geweigerd");
    expect(f.record).not.toHaveBeenCalled();
  });
  it("puts OkiOki hidden in BCC with PDF and UBL attached", () => {
    const m = invoiceMailWithCc("klant@example.be", "2026-1", "JVBERg==", "PHhtbD4=");
    expect(m.message.toRecipients).toEqual([{ emailAddress: { address: "klant@example.be" } }]);
    expect(m.message.bccRecipients).toEqual([{ emailAddress: { address: "BE0840931404701144@okioki.app" } }]);
    expect(Object.keys(m.message)).not.toContain("ccRecipients");
    expect(m.message.attachments.map((a) => a.name)).toEqual(["Factuur-2026-1.pdf", "Factuur-2026-1.xml"]);
  });
  it("asks Outlook for a read receipt on the customer invoice mail", () => {
    expect(invoiceMailWithCc("klant@example.be", "2026-1", "JVBERg==", "PHhtbD4=").message.isReadReceiptRequested).toBe(true);
  });
  it("sends no OkiOki copy once Peppol delivery is active", async () => {
    const f = mk();
    await deliverInvoice({ customer: { email: "klant@example.be", vatNumber: null }, pdfSent: false, okiokiSent: false, peppolActive: true, ...f });
    expect(f.sendWithCc).toHaveBeenCalledWith("klant@example.be");
    expect(f.record.mock.calls).toEqual([["pdf"]]);
    expect(f.sendUbl).not.toHaveBeenCalled();
  });
  it("does not retry the OkiOki leg once Peppol delivery is active", async () => {
    const f = mk();
    await deliverInvoice({ customer: { email: "klant@example.be", vatNumber: null }, pdfSent: true, okiokiSent: false, peppolActive: true, ...f });
    expect(f.sendWithCc).not.toHaveBeenCalled();
    expect(f.sendUbl).not.toHaveBeenCalled();
    expect(f.record).not.toHaveBeenCalled();
  });
  it("leaves the OkiOki BCC out of the customer mail when the copy is off", () => {
    const m = invoiceMailWithCc("klant@example.be", "2026-1", "JVBERg==", "PHhtbD4=", "Factuur", undefined, false, false);
    expect(Object.keys(m.message)).not.toContain("bccRecipients");
    expect(m.message.toRecipients).toEqual([{ emailAddress: { address: "klant@example.be" } }]);
  });
  it("skips the customer mail without an address when the document can go through Peppol", async () => {
    const f = mk();
    await deliverInvoice({ customer: { email: null, vatNumber: "BE0479019652" }, pdfSent: false, okiokiSent: false, peppolActive: true, peppolRoute: true, ...f });
    expect(f.sendWithCc).not.toHaveBeenCalled();
    expect(f.record).not.toHaveBeenCalled();
  });
  it("still refuses a missing address when Peppol cannot deliver the document", async () => {
    const f = mk();
    await expect(deliverInvoice({ customer: { email: null, vatNumber: null }, pdfSent: false, okiokiSent: false, peppolActive: true, peppolRoute: false, ...f })).rejects.toThrow("Geen facturatie- of klantmailadres");
    await expect(deliverInvoice({ customer: { email: null, vatNumber: "BE0479019652" }, pdfSent: false, okiokiSent: false, peppolActive: false, peppolRoute: true, ...f })).rejects.toThrow("Geen facturatie- of klantmailadres");
    expect(f.sendWithCc).not.toHaveBeenCalled();
  });
  it("promises the OkiOki copy in the confirmation only while Peppol is not live", () => {
    expect(sendConfirmText(2, false)).toContain("BE0840931404701144@okioki.app");
    const off = sendConfirmText(2, true);
    expect(off).not.toContain("okioki.app");
    expect(off).toContain("geen kopie meer naar OkiOki");
  });
});
