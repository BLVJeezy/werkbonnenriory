import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPayrollDb, ids } from "@/test/payroll-db";
import type { PortalDb } from "@/test/employee-portal-db";
import { payrollClient } from "@/test/payroll-client";
import { ROWS, orderListPdf, payslipPdf, slip } from "@/test/payroll-fixtures";
import { extractPages } from "./pdf-pages.server";
import { runPayrollIntake, type MailMessage, type PayrollMailSource } from "./payroll-mail.server";
import {
  approveList, classifyRows, createPayrollSepa, importPayrollFile, myPayslipUrl, myPayslips, originalDocumentUrl, payrollListDetail, payrollOverview, savePayrollSettings, setCrosswalk,
} from "./payroll.server";

// Verzonnen documenten door de echte keten: bestand → tekst → regels → database → SEPA-bestand → eigen loonbrief.
let p: PortalDb;
const files = new Map<string, Uint8Array>();
const admin = () => payrollClient(p, ids.admin, files);
const day = async (plus = 3) => Object.values((await p.server(`SELECT ((now() AT TIME ZONE 'Europe/Brussels')::date + ${plus})::text`))[0] ?? {})[0] as string;
const manual = (name: string, bytes: Uint8Array) => importPayrollFile(admin(), { name, contentType: "application/pdf", bytes, source: "manual", trusted: true });
const lists = async () => { const o = await payrollOverview(admin()); if (!o.ready) throw new Error("not ready"); return o; };

beforeAll(async () => {
  p = await createPayrollDb();
  await savePayrollSettings(admin(), { employer_no: "000123", payer_name: "Fictief Bedrijf BV", payer_iban: "BE32 1234 5678 9002", payer_bic: "GEBABEBB", payer_confirmed: true });
}, 60_000);
afterAll(async () => { await p.close(); });

describe("opdrachtenlijst → nagekeken → één SEPA-bestand", () => {
  let listId = "";
  it("uploads a list for review; nothing is ready by itself", async () => {
    const res = await manual("Opdrachtenlijst_2026_11.pdf", await orderListPdf());
    expect(res).toMatchObject({ outcome: "list_created" });
    const o = await lists();
    expect(o.lists).toHaveLength(1);
    listId = o.lists[0]!.id;
    expect(o.lists[0]).toMatchObject({ run_id: "2026110042", version: 1, status: "review", parsed_count: 3, expected_count: 3, parsed_total_cents: 417166, blockers: ["unclassified_rows"], files: [] });
    expect(JSON.stringify(o)).not.toContain("BE32123456789002");
    expect(o.settings.payer_iban_masked).toBe("BE32 •••• •••• 9002");
  });
  it("shows masked accounts and the remittance before and after", async () => {
    const d = await payrollListDetail(admin(), listId);
    expect(d.rows.map((r) => [r.iban_masked, r.remittance_source, r.remittance_out, r.remittance_kind])).toEqual([
      ["BE68 •••• •••• 7034", "/A/ Betaling loon", "Loon <maand> <jaar>", "text"],
      ["NL91 •••• •••• 4300", "/A/ Betaling loon", "Loon <maand> <jaar>", "text"],
      ["BE71 •••• •••• 6769", "+++090/9337/55493+++", "+++090/9337/55493+++", "structured"],
    ]);
    expect(JSON.stringify(d)).not.toMatch(/BE68539007547034|NL91ABNA0417164300/);
    expect(d.source_payer_matches).toBe(true);
  });
  it("refuses a file before review, with the wrong account or the wrong control figures", async () => {
    const when = await day();
    await expect(createPayrollSepa(admin(), { listId, executionDate: when, count: 3, totalCents: 417166, payerIban: "BE32123456789002" })).rejects.toThrow("nog niet volledig nagekeken");
    await classifyRows(admin(), { listId, rowIds: null, classification: "salary" });
    await approveList(admin(), { listId, periodMonth: "2026-11", payrollKind: "loon", count: 3, totalCents: 417166 });
    await expect(createPayrollSepa(admin(), { listId, executionDate: when, count: 3, totalCents: 417166, payerIban: "BE71096123456769" })).rejects.toThrow("goedgekeurde rekening");
    await expect(createPayrollSepa(admin(), { listId, executionDate: when, count: 2, totalCents: 417166, payerIban: "BE32123456789002" })).rejects.toThrow("Aantal of totaal");
    await expect(createPayrollSepa(payrollClient(p, ids.userA, files), { listId, executionDate: when, count: 3, totalCents: 417166, payerIban: "BE32123456789002" })).rejects.toThrow("Alleen de beheerder");
  });
  it("creates one valid file and hands back the very same bytes on every repeat", async () => {
    const when = await day();
    const input = { listId, executionDate: when, count: 3, totalCents: 417166, payerIban: "BE32 1234 5678 9002" };
    const first = await createPayrollSepa(admin(), input, new Date("2026-11-27T09:00:00Z"));
    expect(first).toMatchObject({ created: true, fileName: "SEPA-loon-2026110042-v1.xml", downloads: 1 });
    expect(first.xml).toContain("pain.001.001.09");
    expect(first.xml.match(/<BtchBookg>false<\/BtchBookg>/g)).toHaveLength(1);
    expect(first.xml).toContain("<CtgyPurp><Cd>SALA</Cd></CtgyPurp>");
    expect(first.xml).toContain(`<ReqdExctnDt><Dt>${when}</Dt></ReqdExctnDt>`);
    expect(first.xml).toContain("<NbOfTxs>3</NbOfTxs>");
    expect(first.xml).toContain("<CtrlSum>4171.66</CtrlSum>");
    expect([...first.xml.matchAll(/<Ustrd>([^<]+)</g)].map((m) => m[1])).toEqual(["Loon november 2026", "Loon november 2026"]);
    expect(first.xml).toContain("<Ref>090933755493</Ref>");
    expect(first.xml).not.toContain("/A/");
    const [a, b] = await Promise.all([createPayrollSepa(admin(), input, new Date("2026-11-28T10:00:00Z")), createPayrollSepa(admin(), input, new Date("2026-11-29T11:00:00Z"))]);
    expect(a.created).toBe(false); expect(b.created).toBe(false);
    expect(a.xml).toBe(first.xml); expect(b.xml).toBe(first.xml);
    expect(a.sha256).toBe(first.sha256);
    const o = await lists();
    expect(o.lists[0]?.files).toHaveLength(1);
    expect(o.lists[0]?.files[0]).toMatchObject({ downloads: 3, submitted_at: null });
    expect(o.audit.filter((x) => x.action.startsWith("sepa")).map((x) => x.action).sort()).toEqual(["sepa_created", "sepa_downloaded_again", "sepa_downloaded_again"]);
  });
  it("adds no second list for the same mail copy or a re-saved file with identical instructions", async () => {
    expect((await manual("Opdrachtenlijst_2026_11.pdf", await orderListPdf())).outcome).toBe("list_duplicate");
    expect((await manual("Opdrachtenlijst_2026_11_kopie.pdf", await orderListPdf({ printStamp: false }))).outcome).toBe("list_duplicate");
    expect((await lists()).lists).toHaveLength(1);
  });
  it("turns a corrected list into version 2 in review and keeps version 1 visible but closed", async () => {
    const res = await manual("Opdrachtenlijst_2026_11_correctie.pdf", await orderListPdf({ rows: [ROWS[0]!, ROWS[1]!], total: "3.121,56" }));
    expect(res.detail).toContain("versie 2");
    const o = await lists();
    expect(o.lists.map((l) => [l.version, l.status, l.is_current]).sort()).toEqual([[1, "superseded", false], [2, "review", true]]);
    expect(o.lists.find((l) => l.version === 2)?.issues).toEqual([{ code: "correction" }]);
    expect(o.lists.find((l) => l.version === 1)?.files).toHaveLength(1);
  });
  it("keeps an unreadable or incomplete list in review and refuses other files", async () => {
    expect((await manual("Opdrachtenlijst_zonder_totaal.pdf", await orderListPdf({ total: null, runId: "2026120001" }))).detail).toContain("opmerking");
    expect((await lists()).lists.find((l) => l.run_id === "2026120001")?.blockers).toEqual(expect.arrayContaining(["total_or_count_missing", "open_issues"]));
    expect((await manual("Loonstaat_2026_11.pdf", await orderListPdf())).outcome).toBe("refused");
    expect((await manual("Opdrachtenlijst_stuk.pdf", new TextEncoder().encode("%PDF-1.4 kapot"))).outcome).toBe("held");
  });
  it("opens the original only for the admin, with a one-minute link, and logs it", async () => {
    const o = await lists();
    const { url } = await originalDocumentUrl(admin(), o.lists[0]!.document_id);
    expect(url).toContain("t=60");
    await expect(originalDocumentUrl(payrollClient(p, ids.userA, files), o.lists[0]!.document_id)).rejects.toThrow("Alleen de beheerder");
    expect((await lists()).audit.some((x) => x.action === "original_opened")).toBe(true);
  });
});

describe("loonbrieven → alleen de eigen", () => {
  it("splits a batch, shares nothing until the numbers are confirmed, then each person gets exactly one file", async () => {
    const res = await manual("Loonbrief_2026_11.pdf", await payslipPdf([slip("0007"), slip("0007"), slip("0008")]));
    expect(res).toMatchObject({ outcome: "payslips", detail: expect.stringContaining("2 vastgehouden") });
    expect((await myPayslips(payrollClient(p, ids.userA, files))).payslips).toEqual([]);
    expect(await setCrosswalk(admin(), "0007", ids.empA)).toEqual({ published: 1 });
    expect(await setCrosswalk(admin(), "0008", ids.empB)).toEqual({ published: 1 });
    const a = payrollClient(p, ids.userA, files), b = payrollClient(p, ids.userB, files);
    const mineA = (await myPayslips(a)).payslips, mineB = (await myPayslips(b)).payslips;
    expect(mineA).toHaveLength(1); expect(mineB).toHaveLength(1);
    expect(mineA[0]).toMatchObject({ period_from: "2026-11-01", period_to: "2026-11-30", version: 1, is_current: true });
    const urlA = await myPayslipUrl(a, mineA[0]!.id, "download");
    expect(urlA.url).toContain("download=Loonbrief-2026-11.pdf");
    expect(urlA.url).toContain("t=60");
    expect((await myPayslipUrl(a, mineA[0]!.id, "view")).url).not.toContain("download=");
    // The file A receives holds A's two pages and nothing of B.
    const bytes = files.get(a.signed[0]!)!;
    const text = (await extractPages(bytes)).map((pg) => pg.items.map((i) => i.str).join(" "));
    expect(text).toHaveLength(2);
    expect(text.join(" ")).toContain("0007");
    expect(text.join(" ")).not.toContain("0008");
    // ID swap, other accounts and the batch file.
    await expect(myPayslipUrl(a, mineB[0]!.id, "view")).rejects.toThrow("niet gevonden");
    for (const user of [ids.userCrew, ids.userMarketingOnly, ids.userMarketingEmployee, ids.stranger]) {
      const c = payrollClient(p, user, files);
      expect((await myPayslips(c)).payslips).toEqual([]);
      await expect(myPayslipUrl(c, mineA[0]!.id, "view")).rejects.toThrow("niet gevonden");
    }
    expect(a.signed.every((path) => !path.includes("/bron/"))).toBe(true);
  });
  it("holds a Loonbrief file that is really a director fee, and a mixed-up batch, entirely", async () => {
    const director = await manual("Loonbrief_2026_11_b.pdf", await payslipPdf([{ ...slip("0009"), heading: "VERGOEDING BESTUURDERS" }]));
    expect(director).toMatchObject({ outcome: "held", detail: expect.stringContaining("Vergoeding bestuurders") });
    const mixed = await manual("Loonbrief_2026_11_c.pdf", await payslipPdf([slip("0007", "01/10/2026 - 31/10/2026"), { period: "01/10/2026 - 31/10/2026" }]));
    expect(mixed).toMatchObject({ outcome: "held" });
    expect((await myPayslips(payrollClient(p, ids.userA, files))).payslips).toHaveLength(1);
    const o = await lists();
    expect(o.held.map((h) => h.reason).sort()).toEqual(expect.arrayContaining(["director_fee", "page_without_identity"]));
  });
  it("closes a former employee's portal access while the admin keeps the file", async () => {
    await p.server(`UPDATE public.tk_employees SET active = false WHERE id = '${ids.empB}'`);
    const b = payrollClient(p, ids.userB, files);
    expect((await myPayslips(b)).payslips).toEqual([]);
    const o = await lists();
    expect(o.payslips.filter((s) => s.employee_id === ids.empB && s.status === "published")).toHaveLength(1);
    await p.server(`UPDATE public.tk_employees SET active = true WHERE id = '${ids.empB}'`);
  });
});

describe("mailinname (nagebootste mailbox, staat standaard uit)", () => {
  const AUTH = "spf=pass smtp.mailfrom=lonen.example; dkim=pass header.d=lonen.example; dmarc=pass header.from=lonen.example";
  const msg = (id: string, over: Partial<MailMessage> = {}): MailMessage => ({ id, from: "afzender@lonen.example", subject: "Loondocumenten KLANT-TEST", receivedAt: new Date(Date.now() - 3_600_000).toISOString(), hasAttachments: true, authenticationResults: AUTH, ...over });
  const source = async (mailbox: string, messages: MailMessage[], calls: { fetched: string[] }): Promise<PayrollMailSource> => {
    const list = await orderListPdf({ runId: "2026129999" }), slips = await payslipPdf([slip("0007", "01/12/2026 - 31/12/2026")]);
    return {
      mailbox: async () => mailbox,
      messages: async () => messages,
      attachments: async () => [
        { id: "att-1", name: "Opdrachtenlijst_2026_12.pdf", contentType: "application/pdf", size: list.length, isInline: false, bytes: async () => { calls.fetched.push("list"); return list; } },
        { id: "att-2", name: "Loonbrief_2026_12.pdf", contentType: "application/pdf", size: slips.length, isInline: false, bytes: async () => { calls.fetched.push("slip"); return slips; } },
        { id: "att-3", name: "Loonstaat_2026_12.pdf", contentType: "application/pdf", size: 10, isInline: false, bytes: async () => { calls.fetched.push("loonstaat"); return list; } },
        { id: "att-4", name: "documenten.zip", contentType: "application/zip", size: 10, isInline: false, bytes: async () => { calls.fetched.push("zip"); return list; } },
      ],
    };
  };
  const server = () => payrollClient(p, "server", files);

  it("does nothing while the owner has not switched it on", async () => {
    const calls = { fetched: [] as string[] };
    expect(await runPayrollIntake(server(), await source("info@riory.be", [msg("m1")], calls))).toMatchObject({ state: "intake_disabled", messages: 0 });
    expect(calls.fetched).toEqual([]);
  });
  it("refuses a connection that is not the Info mailbox, whatever the messages say", async () => {
    await savePayrollSettings(admin(), { approved_senders: ["afzender@lonen.example"], customer_reference: "KLANT-TEST", intake_enabled: true });
    const calls = { fetched: [] as string[] };
    expect(await runPayrollIntake(server(), await source("boekhouding@riory.be", [msg("m1")], calls))).toMatchObject({ state: "mailbox_mismatch", files: 0 });
    expect(calls.fetched).toEqual([]);
  });
  it("skips look-alikes without opening their attachments", async () => {
    const calls = { fetched: [] as string[] };
    const run = await runPayrollIntake(server(), await source("info@riory.be", [
      msg("m2", { from: "afzender@lonen-example.com" }), msg("m3", { subject: "FW: Loondocumenten KLANT-TEST" }),
      msg("m4", { authenticationResults: "spf=fail; dkim=fail; dmarc=fail header.from=lonen.example" }), msg("m5", { subject: "Loondocumenten ANDERE" }),
    ], calls));
    expect(run).toMatchObject({ state: "ok", messages: 4, accepted: 0, files: 0, skipped: { sender_not_approved: 1, forwarded_or_reply: 1, authentication_failed: 1, subject_not_matching: 1 } });
    expect(calls.fetched).toEqual([]);
  });
  it("takes only the two PDF families from a verified mail, and nothing twice", async () => {
    const calls = { fetched: [] as string[] };
    const run = await runPayrollIntake(server(), await source("info@riory.be", [msg("m6")], calls));
    expect(run).toMatchObject({ state: "ok", accepted: 1, files: 2, skipped: { attachment_ignored: 2 } });
    expect(calls.fetched.sort()).toEqual(["list", "slip"]);
    const o = await lists();
    expect(o.lists.find((l) => l.run_id === "2026129999")).toMatchObject({ source: "mail", status: "review" });
    expect(o.settings.last_run_state).toBe("ok:1:1:2");
    expect((await myPayslips(payrollClient(p, ids.userA, files))).payslips.some((s) => s.period_from === "2026-12-01")).toBe(true);
    const before = o.lists.length;
    await runPayrollIntake(server(), await source("info@riory.be", [msg("m6"), msg("m7")], { fetched: [] }));
    expect((await lists()).lists).toHaveLength(before);
  });
  it("keeps a payslip from a mail without sender proof away from the employee", async () => {
    const calls = { fetched: [] as string[] };
    const src = await source("info@riory.be", [msg("m8", { authenticationResults: null })], calls);
    const jan = await payslipPdf([slip("0007", "01/01/2027 - 31/01/2027")]);
    src.attachments = async () => [{ id: "att-9", name: "Loonbrief_2027_01.pdf", contentType: "application/pdf", size: jan.length, isInline: false, bytes: async () => jan }];
    await runPayrollIntake(server(), src);
    expect((await myPayslips(payrollClient(p, ids.userA, files))).payslips.some((s) => s.period_from === "2027-01-01")).toBe(false);
    expect((await lists()).payslips.find((s) => s.period_from === "2027-01-01")).toMatchObject({ status: "review", reason: "untrusted_source" });
  });
  it("lets no employee run or configure the intake", async () => {
    const run = await runPayrollIntake(payrollClient(p, ids.userA, files), await source("info@riory.be", [msg("m9")], { fetched: [] }));
    expect(run.state).toBe("database_failed");
    await expect(savePayrollSettings(payrollClient(p, ids.userA, files), { intake_enabled: false })).rejects.toThrow("Alleen de beheerder");
  });
});
