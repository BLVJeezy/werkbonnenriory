import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ROLES, mappingProblems, supplierControlAccount, type MappingRow, type Reason } from "./rules";
import type { Overview } from "./overview";

type Ctx = { supabase: unknown; userId: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- see store.server.ts
const client = (c: Ctx) => c.supabase as any;
async function adminStore(context: Ctx) {
  const { data } = await client(context).rpc("has_role", { _user_id: context.userId, _role: "admin" });
  if (!data) throw new Error("Alleen voor beheerder");
  const { supabaseBookingStore } = await import("./store.server");
  return supabaseBookingStore(client(context));
}
const idInput = (d: unknown) => z.object({ invoiceId: z.string().uuid() }).parse(d);

/** Everything the page shows. `ready: false` when the database part of this feature has not been applied yet. */
export const payrollBookingOverview = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<Overview> => {
    const store = await adminStore(context);
    const empty: Overview = { ready: false, enabled: false, employerVat: null, mapping: [], mappingProblems: [], chart: [], supplierAccount: null, invoices: [] };
    const company = await store.company();
    if (!company) return empty;
    try {
      const [settings, chart] = await Promise.all([store.settings(company.id), store.chart(company.id)]);
      const db = client(context);
      const { data: invoices, error } = await db.from("purchase_invoices").select("id,supplier_name,supplier_vat,invoice_number,invoice_date,total,source,kind").ilike("supplier_vat", "%0413%278%990%").order("invoice_date", { ascending: false }).limit(60);
      if (error) throw new Error(error.message);
      const { data: rows, error: e2 } = await db.from("payroll_invoice_bookings").select("purchase_invoice_id,status,payroll_period,annex_document_id,reasons,posted_at").eq("company_id", company.id);
      if (e2) throw new Error(e2.message);
      const byInvoice = new Map<string, { status: string; payroll_period: string | null; annex_document_id: string | null; reasons: Reason[]; posted_at: string | null }>((rows ?? []).map((r: { purchase_invoice_id: string }) => [r.purchase_invoice_id, r]));
      return {
        ready: true, enabled: settings.enabled, employerVat: settings.employerVat, mapping: settings.mapping, mappingProblems: settings.mapping.length ? mappingProblems(settings.mapping, chart) : [],
        chart: chart.filter((a) => a.active && /^(411|440|45[345]|61|62)/.test(a.number)).map((a) => ({ number: a.number, name: a.name })), supplierAccount: supplierControlAccount(chart),
        invoices: (invoices ?? []).map((p: { id: string; invoice_number: string | null; invoice_date: string | null; total: number; source: string; kind: string }) => {
          const b = byInvoice.get(p.id);
          return { id: p.id, invoiceNumber: p.invoice_number, invoiceDate: p.invoice_date, total: Number(p.total), source: p.source, kind: p.kind,
            status: b?.status === "geboekt" ? "geboekt" as const : b ? "te_controleren" as const : "nieuw" as const, period: b?.payroll_period ? String(b.payroll_period).slice(0, 7) : null,
            annexDocumentId: b?.annex_document_id ?? null, reasons: Array.isArray(b?.reasons) ? b.reasons : [], postedAt: b?.posted_at ?? null };
        }),
      };
    } catch { return empty; }
  });

const mappingSchema = z.array(z.object({ code: z.string().regex(/^\d{6}$/), label: z.string().trim().min(1).max(120), role: z.enum(ROLES), account: z.string().regex(/^\d{1,10}$/) })).max(80);
export const savePayrollBookingSettings = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ enabled: z.boolean(), employerVat: z.string().max(20), mapping: mappingSchema }).parse(d))
  .handler(async ({ data, context }) => {
    const store = await adminStore(context);
    const company = await store.company();
    if (!company) throw new Error("Geen toegang tot dit bedrijf");
    return (await store.rpc("payroll_booking_save_settings", { _company: company.id, _enabled: data.enabled, _employer_vat: data.employerVat, _mapping: data.mapping })) as { enabled: boolean; employerVat: string | null; mapping: MappingRow[] };
  });

/** The admin adds the original annex by hand when the Peppol document does not carry it. */
export const uploadPayrollAnnex = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ invoiceId: z.string().uuid(), pdfBase64: z.string().min(100).max(14_000_000) }).parse(d))
  .handler(async ({ data, context }) => {
    const store = await adminStore(context);
    const company = await store.company();
    if (!company) throw new Error("Geen toegang tot dit bedrijf");
    let bytes: Uint8Array;
    try { bytes = Uint8Array.from(atob(data.pdfBase64), (c) => c.charCodeAt(0)); } catch { return { ok: false as const, message: "Het bestand is niet leesbaar." }; }
    if (bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) return { ok: false as const, message: "Alleen een PDF-bestand kan als bijlage dienen." };
    const { storeAnnex } = await import("./process");
    const r = await storeAnnex(store, company.id, data.invoiceId, bytes);
    return r.ok ? { ok: true as const, period: r.annex.period, documentId: r.annex.documentId } : r;
  });

/** Preview only: reads and checks, writes nothing. */
export const previewPayrollInvoice = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(idInput)
  .handler(async ({ data, context }) => {
    const { assess } = await import("./process");
    return (await assess(await adminStore(context), data.invoiceId, { attachEmbedded: false })).evaluation;
  });

export const processPayrollInvoice = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(idInput)
  .handler(async ({ data, context }) => { const { processInvoice } = await import("./process"); return processInvoice(await adminStore(context), data.invoiceId); });

export const processPayrollInvoices = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => { const { processAll } = await import("./process"); return processAll(await adminStore(context)); });
