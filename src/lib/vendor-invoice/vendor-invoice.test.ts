import { afterAll, beforeAll, describe, expect, it } from "vitest";
import ingest from "../../../drizzle/migrations/0127_purchase_mail_peppol_priority.sql?raw";
import intake from "../../../drizzle/pending/vendor_invoice_intake.sql?raw";
import { createPortalDb, ids, type PortalDb } from "@/test/employee-portal-db";
import { vendorInvoicePdf, type InvoiceOpts } from "@/test/vendor-invoice-fixtures";
import { extractPages } from "@/lib/payroll/pdf-pages.server";
import { invoiceAttachment, judgeVendorMail, readVendorInvoice, toPurchaseDocument, type VendorIntakeSettings } from "./rules";
import { runVendorInvoiceIntake, type VendorClient, type VendorFile, type VendorMailSource, type VendorMessage } from "./vendor-intake.server";

// Everything is fictional: sender, customer, VAT number, invoice. No real mailbox or invoice was read.
const SENDER = "invoice+statements_fictief@privaterelay.appleid.com";
const AUTH = "spf=pass smtp.mailfrom=privaterelay.appleid.com; dkim=pass header.d=privaterelay.appleid.com; dmarc=pass header.from=privaterelay.appleid.com";
const settings: VendorIntakeSettings = { enabled: true, mailbox: "yordi@riory.be", approvedSenders: [SENDER], billToName: "Fictief Bedrijf BV", billToVat: "BE0123456749", backfillFrom: null };
const mail = { mailbox: "yordi@riory.be", from: SENDER, subject: "Your receipt from Lovable Labs Incorporated #1234-5678", hasAttachments: true, authenticationResults: AUTH };
const read = async (o: InvoiceOpts = {}, file = o.number ?? "TESTABCD-0007") => readVendorInvoice(await extractPages(await vendorInvoicePdf(o)), settings, file);

describe("which mail and attachment may be touched", () => {
  it("accepts only the approved sender in the approved mailbox with passing sender proof", () => {
    expect(judgeVendorMail(mail, settings)).toEqual({ accept: true });
    expect(judgeVendorMail(mail, { ...settings, enabled: false })).toEqual({ accept: false, reason: "intake_disabled" });
    expect(judgeVendorMail(mail, { ...settings, billToVat: "" })).toEqual({ accept: false, reason: "not_configured" });
    for (const box of ["info@riory.be", "boekhouding@riory.be", "iemand@zinspiratie.example"]) expect(judgeVendorMail({ ...mail, mailbox: box }, settings)).toEqual({ accept: false, reason: "wrong_mailbox" });
    expect(judgeVendorMail({ ...mail, from: "invoice+statements_ander@privaterelay.appleid.com" }, settings)).toEqual({ accept: false, reason: "sender_not_approved" });
    expect(judgeVendorMail({ ...mail, authenticationResults: null }, settings)).toEqual({ accept: false, reason: "authentication_missing" });
    expect(judgeVendorMail({ ...mail, authenticationResults: AUTH.replace("dkim=pass", "dkim=fail") }, settings)).toEqual({ accept: false, reason: "authentication_failed" });
    expect(judgeVendorMail({ ...mail, authenticationResults: "spf=pass; dkim=pass header.d=evil.example; dmarc=pass header.from=evil.example" }, settings)).toEqual({ accept: false, reason: "authentication_failed" });
  });
  it.each(["Lovable product news", "Your usage forecast", "Re: Your receipt from Lovable Labs Incorporated #1234-5678", "FW: Your receipt from Lovable Labs Incorporated #1234-5678", "[Support] ticket update"])("ignores '%s'", (subject) => {
    expect(judgeVendorMail({ ...mail, subject }, settings)).toEqual({ accept: false, reason: "subject_not_matching" });
  });
  it("takes the invoice PDF and never the receipt or anything else", () => {
    const a = (name: string, over = {}) => invoiceAttachment({ name, contentType: "application/pdf", size: 5000, isInline: false, ...over });
    expect(a("Invoice-TESTABCD-0007.pdf")).toBe("TESTABCD-0007");
    expect(a("Receipt-1234-5678.pdf")).toBeNull();
    expect(a("Invoice-TESTABCD-0007.pdf.exe")).toBeNull();
    expect(a("Invoice-TESTABCD-0007.pdf", { contentType: "text/html" })).toBeNull();
    expect(a("Invoice-TESTABCD-0007.pdf", { isInline: true })).toBeNull();
    expect(a("Invoice-TESTABCD-0007.pdf", { size: 20 * 1024 * 1024 })).toBeNull();
    expect(a("invoice.pdf")).toBeNull();
  });
});

describe("reading the invoice (generated PDF, real text extraction)", () => {
  it("reads number, date, exact amounts and reverse charge without adding tax", async () => {
    const res = await read();
    expect(res).toEqual({ ok: true, invoice: {
      invoiceNumber: "TESTABCD-0007", invoiceDate: "2026-11-03", dueDate: "2026-11-03", currency: "EUR", netCents: 2500, vatCents: 0, totalCents: 2500, vatRate: 0,
      lines: [{ description: "Pro plan", quantity: 1, unitCents: 2500, amountCents: 2500 }],
      hints: { reverseCharge: true, paidByCard: true, amountDueCents: 0, linesSummarised: false },
    } });
    if (!res.ok) throw new Error("unreachable");
    const doc = toPurchaseDocument(res.invoice);
    expect(doc).toMatchObject({ supplierName: "Lovable Labs Incorporated", net: 25, vat: 0, total: 25 });
    expect(doc.lines[0]).toMatchObject({ amount: 25, vatRate: 0, vat: 0 });
  });
  it("keeps printed tax exactly and several rows", async () => {
    const res = await read({ rows: [["Pro plan", "1", "€25.00", "€25.00"], ["Extra credits", "2", "€10.00", "€20.00"]], subtotal: "€45.00", taxLine: ["VAT (21%)", "€9.45"], total: "€54.45", paid: null, due: "€54.45", reverse: false });
    expect(res).toMatchObject({ ok: true, invoice: { netCents: 4500, vatCents: 945, totalCents: 5445, vatRate: 21, hints: { reverseCharge: false, paidByCard: false, amountDueCents: 5445 } } });
    if (res.ok) expect(res.invoice.lines.map((l) => l.amountCents)).toEqual([2500, 2000]);
  });
  it("falls back to one summary line when the rows do not add up, and says so", async () => {
    const res = await read({ rows: [["Pro plan", "1", "€25.00", "€20.00"]] });
    expect(res).toMatchObject({ ok: true, invoice: { netCents: 2500, hints: { linesSummarised: true } } });
    if (res.ok) expect(res.invoice.lines).toEqual([{ description: "Lovable (zie originele factuur)", quantity: 1, unitCents: 2500, amountCents: 2500 }]);
  });
  it.each<[string, InvoiceOpts, string, string?]>([
    ["another vendor", { vendor: "Lovable Look-alike Ltd" }, "vendor_not_confirmed"],
    ["another customer VAT number", { billVat: "BE0999999922" }, "bill_to_vat_mismatch"],
    ["no customer VAT number", { billVat: null }, "bill_to_vat_mismatch"],
    ["another customer name", { billName: "Iemand Anders BV" }, "bill_to_name_mismatch"],
    ["dollars", { symbol: "$" }, "currency_not_eur"],
    ["sums that do not reconcile", { total: "€30.00" }, "amounts_do_not_reconcile"],
    ["reverse charge with tax", { taxLine: ["VAT (21%)", "€5.25"], total: "€30.25" }, "reverse_charge_with_tax"],
    ["an unclear tax rate", { taxLine: ["Tax", "€1.00"], total: "€26.00", reverse: false }, "tax_rate_unclear"],
    ["an impossible date", { issued: "February 30, 2026" }, "invoice_date_missing"],
    ["a number that differs from the file name", {}, "number_differs_from_file", "TESTABCD-0008"],
    ["a receipt posing as an invoice file", { title: "Receipt" }, "not_an_invoice"],
  ])("refuses %s", async (_n, opts, reason, file) => {
    expect(await read(opts, file)).toMatchObject({ ok: false, reason });
  });
});

// ---- database + run ---------------------------------------------------------------------------
const schema = `
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('role', true) $$;
GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;
CREATE TABLE public.companies (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL);
CREATE TABLE public.fin_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid, user_id uuid, direction text NOT NULL, number text, counterparty text);
CREATE TABLE public.purchase_invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), supplier_id uuid, supplier_name text NOT NULL, supplier_vat text, supplier_iban text, supplier_bic text,
  invoice_number text, invoice_date date, due_date date, lines jsonb NOT NULL DEFAULT '[]', net numeric NOT NULL DEFAULT 0, vat numeric NOT NULL DEFAULT 0, total numeric NOT NULL DEFAULT 0, payment_ref text,
  source text NOT NULL DEFAULT 'upload', status text NOT NULL DEFAULT 'te_controleren', pdf_path text, email_message_id text, upload_hash text, peppyrus_message_id text, kind text NOT NULL DEFAULT 'factuur',
  booked_at timestamptz, paid_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT ON public.purchase_invoices, public.fin_invoices, public.companies TO authenticated; GRANT ALL ON public.purchase_invoices, public.fin_invoices, public.companies TO service_role;
ALTER TABLE public.purchase_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY admin_read ON public.purchase_invoices FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
${ingest}
`;
let p: PortalDb;
const files = new Map<string, Uint8Array>();
const lit = (v: unknown) => (v === null || v === undefined ? "NULL" : typeof v === "object" ? `'${JSON.stringify(v).replaceAll("'", "''")}'::jsonb` : `'${String(v).replaceAll("'", "''")}'`);
function client(user: string | "server"): VendorClient {
  const run = <T,>(sql: string) => (user === "server" ? p.server<T>(sql) : p.as<T>(user, sql));
  return {
    async rpc(name, args = {}) {
      try {
        const rows = await run<Record<string, unknown>>(`SELECT public.${name}(${Object.entries(args).map(([k, v]) => `${k} => ${lit(v)}`).join(", ")}) AS r`);
        return { data: JSON.parse(JSON.stringify(rows[0]?.["r"] ?? null)), error: null };
      } catch (e) { return { data: null, error: { message: String(e) } }; }
    },
    storage: { from: () => ({
      async upload(path, body) { if (files.has(path)) return { error: { message: "The resource already exists" } }; files.set(path, body); return { error: null }; },
      async remove(paths) { paths.forEach((x) => files.delete(x)); },
    }) },
  };
}
const msg = (id: string, over: Partial<VendorMessage> = {}): VendorMessage => ({ id, from: SENDER, subject: mail.subject, receivedAt: new Date(Date.now() - 3_600_000).toISOString(), hasAttachments: true, authenticationResults: AUTH, ...over });
const file = (id: string, name: string, bytes: Uint8Array, fetched: string[]): VendorFile => ({ id, name, contentType: "application/pdf", size: bytes.length, isInline: false, bytes: async () => { fetched.push(name); return bytes; } });
function source(mailbox: string, messages: VendorMessage[], attachments: Record<string, VendorFile[]>): VendorMailSource {
  return { mailbox: async () => mailbox, messages: async () => messages, attachments: async (id) => attachments[id] ?? [] };
}
const invoices = () => p.server<{ invoice_number: string; status: string; source: string; net: string; vat: string; total: string; booked_at: unknown; paid_at: unknown; pdf_path: string; supplier_name: string }>(
  "SELECT invoice_number, status, source, net::text, vat::text, total::text, booked_at, paid_at, pdf_path, supplier_name FROM public.purchase_invoices ORDER BY created_at");
const configure = (over: Record<string, unknown> = {}) => client(ids.admin).rpc("vendor_intake_save_settings", { p: { approved_senders: [SENDER], bill_to_name: "Fictief Bedrijf BV", bill_to_vat: "BE 0123.456.749", enabled: true, ...over } });

beforeAll(async () => { p = await createPortalDb({ schema, migration: intake }); }, 60_000);
afterAll(async () => { await p.close(); });

describe("intake run on a throwaway database (staging-style flow)", () => {
  it("is off by default and only the admin can configure it", async () => {
    const fetched: string[] = [];
    const pdf = await vendorInvoicePdf();
    const src = source("yordi@riory.be", [msg("m1")], { m1: [file("a1", "Invoice-TESTABCD-0007.pdf", pdf, fetched)] });
    expect(await runVendorInvoiceIntake(client("server"), src)).toMatchObject({ state: "intake_disabled", messages: 0 });
    expect(fetched).toEqual([]);
    for (const user of [ids.userA, ids.userCrew, ids.userMarketingOnly]) {
      expect((await client(user).rpc("vendor_intake_save_settings", { p: { enabled: true } })).error?.message).toContain("VND_FORBIDDEN");
      expect((await client(user).rpc("vendor_intake_state")).error?.message).toContain("VND_FORBIDDEN");
      expect(await runVendorInvoiceIntake(client(user), src)).toMatchObject({ state: "database_failed" });
      expect(await p.as(user, "SELECT * FROM public.vendor_invoice_intake_items")).toEqual([]);
      expect(await p.as(user, "SELECT * FROM public.vendor_invoice_intake_settings")).toEqual([]);
    }
    await expect(p.anon("SELECT public.vendor_intake_state()")).rejects.toThrow();
    expect((await client(ids.admin).rpc("vendor_intake_save_settings", { p: { enabled: true } })).error?.message).toContain("VND_NOT_CONFIGURED");
    await expect(p.as(ids.admin, "UPDATE public.vendor_invoice_intake_settings SET enabled = true")).rejects.toThrow("permission denied");
    expect(await invoices()).toEqual([]);
  });

  it("success: one unbooked, unpaid review draft with the exact amounts and one private original; the receipt is never fetched", async () => {
    expect((await configure()).error).toBeNull();
    const fetched: string[] = [];
    const pdf = await vendorInvoicePdf();
    const src = source("yordi@riory.be", [msg("m1")], { m1: [file("a1", "Invoice-TESTABCD-0007.pdf", pdf, fetched), file("a2", "Receipt-1234-5678.pdf", pdf, fetched)] });
    const run = await runVendorInvoiceIntake(client("server"), src);
    expect(run).toMatchObject({ state: "ok", messages: 1, accepted: 1, imported: 1, duplicates: 0, held: 0, skipped: { attachment_ignored: 1 } });
    expect(fetched).toEqual(["Invoice-TESTABCD-0007.pdf"]);
    const rows = await invoices();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ invoice_number: "TESTABCD-0007", supplier_name: "Lovable Labs Incorporated", status: "te_controleren", source: "mail", booked_at: null, paid_at: null });
    expect([Number(rows[0]!.net), Number(rows[0]!.vat), Number(rows[0]!.total)]).toEqual([25, 0, 25]);
    expect([...files.keys()]).toEqual([rows[0]!.pdf_path]);
    const state = (await client(ids.admin).rpc("vendor_intake_state")).data as { items: { status: string; hints: Record<string, unknown> }[]; settings: { lastRunState: string } };
    expect(state.items[0]).toMatchObject({ status: "imported", hints: { reverseCharge: true, paidByCard: true } });
    expect(state.settings.lastRunState).toBe("ok:1:1:0:0");
    expect(JSON.stringify(state)).not.toMatch(/25\.00|2500/);
  });

  it("duplicates: the same mail again, a resent copy, and two copies at once add nothing", async () => {
    const fetched: string[] = [];
    const pdf = await vendorInvoicePdf();
    const again = source("yordi@riory.be", [msg("m1"), msg("m2")], { m1: [file("a1", "Invoice-TESTABCD-0007.pdf", pdf, fetched)], m2: [file("b1", "Invoice-TESTABCD-0007.pdf", pdf, fetched)] });
    const run = await runVendorInvoiceIntake(client("server"), again);
    expect(run).toMatchObject({ imported: 0, duplicates: 1, skipped: { already_seen: 1 } });
    expect(fetched).toEqual(["Invoice-TESTABCD-0007.pdf"]); // the already-seen attachment is not downloaded again
    const pdf2 = await vendorInvoicePdf({ number: "TESTABCD-0009" });
    const one = (m: string) => source("yordi@riory.be", [msg(m)], { [m]: [file(`${m}-a`, "Invoice-TESTABCD-0009.pdf", pdf2, [])] });
    const [x, y] = await Promise.all([runVendorInvoiceIntake(client("server"), one("m3")), runVendorInvoiceIntake(client(ids.admin), one("m4"))]);
    expect(x.imported + y.imported).toBe(1);
    expect(x.duplicates + y.duplicates).toBe(1);
    expect((await invoices()).map((r) => r.invoice_number)).toEqual(["TESTABCD-0007", "TESTABCD-0009"]);
    expect(files.size).toBe(2);
  });

  it("finds an existing invoice under another spelling, also when paid, and in the legacy bookkeeping", async () => {
    await p.server("INSERT INTO public.purchase_invoices (supplier_name, invoice_number, total, status, paid_at, source) VALUES ('LOVABLE', 'testabcd 0011', 25, 'betaald', now(), 'upload')");
    await p.server("INSERT INTO public.fin_invoices (direction, number, counterparty) VALUES ('aankoop', 'TESTABCD-0012', 'Lovable Labs Inc.')");
    const src = source("yordi@riory.be", [msg("m5"), msg("m6")], {
      m5: [file("a", "Invoice-TESTABCD-0011.pdf", await vendorInvoicePdf({ number: "TESTABCD-0011" }), [])],
      m6: [file("a", "Invoice-TESTABCD-0012.pdf", await vendorInvoicePdf({ number: "TESTABCD-0012" }), [])],
    });
    expect(await runVendorInvoiceIntake(client("server"), src)).toMatchObject({ imported: 0, duplicates: 2 });
    const rows = await invoices();
    expect(rows.filter((r) => r.invoice_number.toLowerCase().includes("0011"))).toHaveLength(1);
    expect(rows.find((r) => r.invoice_number === "testabcd 0011")).toMatchObject({ status: "betaald" }); // untouched
    expect(rows.some((r) => r.invoice_number === "TESTABCD-0012")).toBe(false);
    expect(files.size).toBe(2);
  });

  it("holds a second version of the same invoice number for review instead of making a second draft", async () => {
    const changed = await vendorInvoicePdf({ rows: [["Pro plan", "1", "€30.00", "€30.00"]], subtotal: "€30.00", total: "€30.00", paid: "€30.00" });
    const run = await runVendorInvoiceIntake(client("server"), source("yordi@riory.be", [msg("m7")], { m7: [file("a", "Invoice-TESTABCD-0007.pdf", changed, [])] }));
    expect(run).toMatchObject({ imported: 0, duplicates: 0, held: 1 });
    const rows = await invoices();
    expect(rows.filter((r) => r.invoice_number === "TESTABCD-0007")).toHaveLength(1);
    expect(Number(rows.find((r) => r.invoice_number === "TESTABCD-0007")!.total)).toBe(25);
    const state = (await client(ids.admin).rpc("vendor_intake_state")).data as { items: { status: string; reason: string }[] };
    expect(state.items[0]).toMatchObject({ status: "conflict", reason: "version_conflict" });
  });

  it("refuses the wrong mailbox, look-alike mail and an invoice for another company; nothing is drafted", async () => {
    const before = (await invoices()).length;
    const fetched: string[] = [];
    const other = await vendorInvoicePdf({ number: "TESTABCD-0020", billVat: "BE0999999922" });
    expect(await runVendorInvoiceIntake(client("server"), source("info@riory.be", [msg("m8")], { m8: [file("a", "Invoice-TESTABCD-0020.pdf", other, fetched)] }))).toMatchObject({ state: "mailbox_mismatch" });
    const run = await runVendorInvoiceIntake(client("server"), source("yordi@riory.be", [
      msg("m9", { from: "billing@lovable-labs.example" }), msg("m10", { authenticationResults: null }), msg("m11", { subject: "Lovable product news" }), msg("m12"),
    ], { m9: [file("a", "Invoice-TESTABCD-0021.pdf", other, fetched)], m10: [file("a", "Invoice-TESTABCD-0022.pdf", other, fetched)], m11: [file("a", "Invoice-TESTABCD-0023.pdf", other, fetched)], m12: [file("a", "Invoice-TESTABCD-0020.pdf", other, fetched)] }));
    expect(run).toMatchObject({ accepted: 1, imported: 0, held: 1, skipped: { sender_not_approved: 1, authentication_missing: 1, subject_not_matching: 1 } });
    expect(fetched).toEqual(["Invoice-TESTABCD-0020.pdf"]);
    expect((await invoices()).length).toBe(before);
    const state = (await client(ids.admin).rpc("vendor_intake_state")).data as { items: { status: string; reason: string }[] };
    expect(state.items[0]).toMatchObject({ status: "rejected", reason: "bill_to_vat_mismatch" });
    expect(files.size).toBe(2);
  });

  it("stops at once when the owner switches it off", async () => {
    await configure({ enabled: false });
    const run = await runVendorInvoiceIntake(client("server"), source("yordi@riory.be", [msg("m13")], { m13: [file("a", "Invoice-TESTABCD-0030.pdf", await vendorInvoicePdf({ number: "TESTABCD-0030" }), [])] }));
    expect(run.state).toBe("intake_disabled");
    expect((await client("server").rpc("vendor_intake_record", { p_item: { attachment_key: "x", message_id: "m", sha256: "0".repeat(64) }, p_document: null })).error?.message).toContain("VND_DISABLED");
  });
});
