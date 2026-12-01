import { describe, expect, it } from "vitest";
import { belgianOgm, isValidIban, maskIban, sha256Hex } from "./iban";
import { blockingIssues, businessFingerprintInput, centsOf, parseOrderList } from "./order-list";
import { extractPages, extractPdfPages } from "./pdf-pages.server";
import { decidePayslips } from "./payslip";
import { interpretRemittance } from "./remittance";
import { attachmentKind, judgeMessage, sanitizedError, type IntakeSettings } from "./intake-rules";
import { COLS, ROWS, orderListPdf, payslipPdf, slip, type FixRow } from "@/test/payroll-fixtures";

const read = async (bytes: Uint8Array) => parseOrderList(await extractPages(bytes));
const codes = (l: { issues: { code: string }[] }) => l.issues.map((i) => i.code);

describe("IBAN, bedragen en mededeling", () => {
  it("checks mod 97 and the country length, and masks for screens", () => {
    expect(isValidIban("BE68 5390 0754 7034")).toBe(true);
    expect(isValidIban("BE68 5390 0754 7035")).toBe(false);
    expect(isValidIban("BE68 5390 0754 703")).toBe(false);
    expect(isValidIban("NL91ABNA0417164300")).toBe(true);
    expect(maskIban("BE68 5390 0754 7034")).toBe("BE68 •••• •••• 7034");
  });
  it("reads Belgian amounts as integer cents", () => {
    expect(centsOf("1.234,56")).toBe(123456);
    expect(centsOf("0,07")).toBe(7);
    expect(centsOf("12.345.678,90")).toBe(1234567890);
    expect(centsOf("1234,5")).toBeNull();
    expect(centsOf("1,234.56")).toBeNull();
  });
  it("does not mistake the Sodiwe wrapper for a structured reference", () => {
    expect(belgianOgm("/A/ Betaling loon")).toBeNull();
    expect(interpretRemittance("/A/ Betaling loon", "2026-11-01")).toEqual({ kind: "text", text: "Loon november 2026", generic: true });
    expect(interpretRemittance("/A/ Voorschot week 46", "2026-11-01")).toEqual({ kind: "text", text: "Voorschot week 46", generic: false });
    expect(interpretRemittance("+++090/9337/55493+++", "2026-11-01")).toEqual({ kind: "structured", digits: "090933755493", display: "+++090/9337/55493+++" });
    expect(interpretRemittance("+++090/9337/55494+++", "2026-11-01").kind).toBe("text");
    expect(interpretRemittance("/A/ Betaling loon", "2026-11-01", "other")).toEqual({ kind: "text", text: "Betaling loon", generic: false });
  });
});

describe("Opdrachtenlijst lezen (verzonnen PDF, echte tekstextractie)", () => {
  it("reads header, every payment, wrapped names, accents and the footer", async () => {
    const list = await read(await orderListPdf());
    expect(list.issues).toEqual([]);
    expect(list).toMatchObject({ employer: "000123 Fictief Bedrijf BV", runId: "2026110042", payerIban: "BE32123456789002", payerBic: "GEBABEBB", expectedCount: 3, expectedTotalCents: 417166, parsedTotalCents: 417166 });
    expect(list.rows.map((r) => [r.seq, r.sourceRef, r.name, r.amountCents, r.iban, r.bic, r.city])).toEqual([
      [1, "000101-0007", "Testpersoon Één", 213456, "BE68539007547034", "GKCCBEBB", "3740 Bilzen"],
      [2, "000102-0008", "Testpersoon Twee-Van Den Zeer Lange Achternaam", 98700, "NL91ABNA0417164300", "ABNANL2A", "6211 AB Maastricht"],
      [3, "000103-0009", "Testpersoon Drie", 105010, "BE71096123456769", "GKCCBEBB", "3500 Hasselt"],
    ]);
    expect(list.rows[0]?.remittance).toBe("/A/ Betaling loon");
    expect(list.rows[1]?.street).toBe("Proefweg 22 bus 3");
  });
  it("follows shifted columns", async () => {
    const list = await read(await orderListPdf({ cols: { ids: 20, name: 150, amount: 380, memo: 460, address: 340 } }));
    expect(list.issues).toEqual([]);
    expect(list.rows.map((r) => r.amountCents)).toEqual([213456, 98700, 105010]);
  });
  it("reads several pages and never takes the print stamp as a date or a payment", async () => {
    const many: FixRow[] = Array.from({ length: 7 }, (_, i) => ({ ...ROWS[0]!, ids: [String(200 + i), "0001"], name: `Testpersoon ${i}`, amount: "100,00" }));
    const list = await read(await orderListPdf({ rows: many, perPage: 3, total: "700,00" }));
    expect(list.issues).toEqual([]);
    expect(list.rows).toHaveLength(7);
    expect(list.rows.map((r) => r.page)).toEqual([1, 1, 1, 2, 2, 2, 3]);
    expect(JSON.stringify(list)).not.toContain("08:15");
  });
  it.each([
    ["a missing total", { total: null }, "total_missing"],
    ["a missing count", { count: null }, "count_missing"],
    ["a count that differs", { count: 4 }, "count_mismatch"],
    ["a total that differs", { total: "4.171,67" }, "total_mismatch"],
    ["a missing run number", { runId: null }, "run_id_missing"],
    ["another document", { title: "LOONSTAAT" }, "not_an_order_list"],
  ])("keeps %s in review", async (_n, opts, code) => {
    const list = await read(await orderListPdf(opts));
    expect(codes(list)).toContain(code);
    expect(blockingIssues(list.issues, ["duplicate_rows"]).length).toBeGreaterThan(0);
  });
  it("flags an invalid IBAN and identical rows; only duplicates can be accepted by the owner", async () => {
    const bad = await read(await orderListPdf({ rows: [{ ...ROWS[0]!, iban: "BE68 5390 0754 7035" }], total: "2.134,56" }));
    expect(codes(bad)).toEqual(["iban_invalid"]);
    expect(blockingIssues(bad.issues, ["iban_invalid", "duplicate_rows"])).toHaveLength(1);
    const dup = await read(await orderListPdf({ rows: [ROWS[0]!, ROWS[0]!], total: "4.269,12" }));
    expect(codes(dup)).toEqual(["duplicate_rows"]);
    expect(blockingIssues(dup.issues)).toHaveLength(1);
    expect(blockingIssues(dup.issues, ["duplicate_rows"])).toEqual([]);
  });
  it("reports a line it cannot place instead of dropping it", async () => {
    const list = await read(await orderListPdf({ rows: [{ ...ROWS[0]!, bic: "geen bic hier" }], total: "2.134,56" }));
    expect(codes(list)).toContain("bic_unreadable");
    expect(list.rows).toHaveLength(0);
  });
  it("fails closed without text and on a file that is no PDF", async () => {
    expect(codes(parseOrderList([{ items: [] }]))).toEqual(["no_text"]);
    await expect(extractPages(new TextEncoder().encode("geen pdf"))).rejects.toThrow("pdf_unreadable");
  });
  it("gives the same business fingerprint for another file with the same instructions, and another one after a change", async () => {
    const a = businessFingerprintInput(await read(await orderListPdf()));
    const b = businessFingerprintInput(await read(await orderListPdf({ cols: { ...COLS, name: 140 }, printStamp: false })));
    const c = businessFingerprintInput(await read(await orderListPdf({ rows: [ROWS[0]!, ROWS[1]!, { ...ROWS[2]!, amount: "1.050,11" }], total: "4.171,67" })));
    expect(a).toBe(b);
    expect(await sha256Hex(a)).not.toBe(await sha256Hex(c));
  });
});

describe("Loonbrieven toewijzen", () => {
  const decide = async (pages: Parameters<typeof payslipPdf>[0]) => decidePayslips(await extractPages(await payslipPdf(pages)));
  it("groups continuation pages of one person and splits several people", async () => {
    expect(await decide([slip("0007"), slip("0007"), slip("0008")])).toEqual({ decision: "split", groups: [
      { employerNo: "000123", workerNo: "0007", periodFrom: "2026-11-01", periodTo: "2026-11-30", pages: [1, 2] },
      { employerNo: "000123", workerNo: "0008", periodFrom: "2026-11-01", periodTo: "2026-11-30", pages: [3] },
    ] });
  });
  it.each([
    ["a director fee inside a Loonbrief file", [slip("0007"), { ...slip("0009"), heading: "VERGOEDING BESTUURDERS" }], "director_fee"],
    ["a wage statement", [{ ...slip("0007"), heading: "LOONSTAAT" }], "statement"],
    ["a page without numbers", [slip("0007"), { period: "01/11/2026 - 30/11/2026" }], "page_without_identity"],
    ["a page with only the worker number", [{ workerNo: "0007", employerNo: null, period: "01/11/2026 - 30/11/2026" }], "page_without_identity"],
    ["a page without period", [{ ...slip("0007"), period: null }], "page_without_identity"],
    ["an impossible period", [slip("0007", "31/02/2026 - 30/11/2026")], "invalid_period"],
    ["two periods on one page", [{ ...slip("0007"), extra: ["Periode 01/10/2026 - 31/10/2026"] }], "conflicting_identity"],
    ["two people on one page", [{ ...slip("0007"), extra: ["Nr.Wg. 000123 Nr.Wn. 0008"] }], "conflicting_identity"],
    ["interleaved people", [slip("0007"), slip("0008"), slip("0007")], "interleaved_pages"],
  ])("holds the whole document for %s", async (_n, pages, reason) => {
    expect(await decide(pages)).toMatchObject({ decision: "quarantine", reason });
  });
  it("holds a document without text", () => {
    expect(decidePayslips([{ items: [] }, { items: [] }])).toEqual({ decision: "quarantine", reason: "no_text" });
  });
  it("cuts a personal file that holds only that person's pages and none of the batch metadata", async () => {
    const source = await payslipPdf([slip("0007"), slip("0007"), slip("0008")]);
    const mine = await extractPdfPages(source, [3]);
    const pages = await extractPages(mine);
    expect(pages).toHaveLength(1);
    const text = pages[0]!.items.map((i) => i.str).join(" ");
    expect(text).toContain("0008");
    expect(text).not.toContain("0007");
    const raw = new TextDecoder("latin1").decode(mine);
    expect(raw).not.toContain("Batch loonbrieven");
    expect(raw).not.toContain("Fictief Sociaal Secretariaat");
  });
});

describe("Mailinname", () => {
  const settings: IntakeSettings = { enabled: true, mailbox: "info@riory.be", approvedSenders: ["afzender@lonen.example"], subjectFamily: "Loondocumenten", customerReference: "KLANT-TEST" };
  const mail = { mailbox: "info@riory.be", from: "afzender@lonen.example", subject: "Loondocumenten KLANT-TEST november", hasAttachments: true,
    authenticationResults: "spf=pass smtp.mailfrom=lonen.example; dkim=pass header.d=lonen.example; dmarc=pass header.from=lonen.example" };
  it("accepts only the configured sender, subject and mailbox, and is off by default", () => {
    expect(judgeMessage(mail, settings)).toEqual({ accept: true, trusted: true, note: null });
    expect(judgeMessage(mail, { ...settings, enabled: false })).toEqual({ accept: false, reason: "intake_disabled" });
    expect(judgeMessage(mail, { ...settings, approvedSenders: [] })).toEqual({ accept: false, reason: "not_configured" });
    expect(judgeMessage({ ...mail, mailbox: "boekhouding@riory.be" }, settings)).toEqual({ accept: false, reason: "wrong_mailbox" });
    expect(judgeMessage({ ...mail, from: "afzender@lonen-example.com" }, settings)).toEqual({ accept: false, reason: "sender_not_approved" });
    expect(judgeMessage({ ...mail, subject: "Loondocumenten ANDERE-KLANT" }, settings)).toEqual({ accept: false, reason: "subject_not_matching" });
  });
  it("refuses forwarded look-alikes and failed sender checks, and never auto-trusts without proof", () => {
    expect(judgeMessage({ ...mail, subject: "FW: Loondocumenten KLANT-TEST" }, settings)).toEqual({ accept: false, reason: "forwarded_or_reply" });
    expect(judgeMessage({ ...mail, authenticationResults: "spf=pass; dkim=fail header.d=lonen.example; dmarc=fail header.from=lonen.example" }, settings)).toEqual({ accept: false, reason: "authentication_failed" });
    expect(judgeMessage({ ...mail, authenticationResults: "spf=pass; dkim=pass header.d=ander.example; dmarc=pass header.from=ander.example" }, settings)).toEqual({ accept: false, reason: "authentication_failed" });
    expect(judgeMessage({ ...mail, authenticationResults: null }, settings)).toEqual({ accept: true, trusted: false, note: "auth_metadata_missing" });
  });
  it("takes only the two PDF families", () => {
    const pdf = new TextEncoder().encode("%PDF-1.7");
    const a = (name: string, over = {}) => attachmentKind({ name, contentType: "application/pdf", size: 1000, isInline: false, head: pdf, ...over });
    expect(a("Opdrachtenlijst_2026_11.pdf")).toBe("order_list");
    expect(a("Loonbrief_2026_11.pdf")).toBe("payslip");
    expect(a("Loonstaat_2026_11.pdf")).toBeNull();
    expect(a("Loonbrief_2026_11.zip")).toBeNull();
    expect(a("Loonbrief_2026_11.pdf", { contentType: "text/html" })).toBeNull();
    expect(a("Loonbrief_2026_11.pdf", { head: new TextEncoder().encode("<html>") })).toBeNull();
    expect(a("Loonbrief_2026_11.pdf", { isInline: true })).toBeNull();
    expect(a("../Loonbrief_x.pdf")).toBeNull();
    expect(a("Loonbrief_2026_11.pdf", { size: 50 * 1024 * 1024 })).toBeNull();
  });
  it("shows only a code for a failure", () => {
    expect(sanitizedError(new Error("mailbox_mismatch"))).toBe("mailbox_mismatch");
    expect(sanitizedError(new Error("Testpersoon Één BE68 5390 0754 7034 failed"))).toBe("unexpected_error");
  });
});
