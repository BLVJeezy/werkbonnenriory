import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ROLES, mappingProblems, suggestMapping, supplierControlAccount, type Evaluation, type MappingRow, type Reason } from "./rules";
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
    const empty: Overview = { ready: false, enabled: false, employerVat: null, mapping: [], mappingProblems: [], unattended: false, unattendedFrom: null, chart: [], supplierAccount: null, invoices: [] };
    const company = await store.company();
    if (!company) return empty;
    try {
      const [settings, chart] = await Promise.all([store.settings(company.id), store.chart(company.id)]);
      const db = client(context);
      const { data: invoices, error } = await db.from("purchase_invoices").select("id,supplier_name,supplier_vat,invoice_number,invoice_date,total,source,kind,status").ilike("supplier_vat", "%0413%278%990%").order("invoice_date", { ascending: false }).limit(60);
      if (error) throw new Error(error.message);
      const { data: rows, error: e2 } = await db.from("payroll_invoice_bookings").select("purchase_invoice_id,status,payroll_period,reasons,posted_at,posted_mode").eq("company_id", company.id);
      if (e2) throw new Error(e2.message);
      const byInvoice = new Map<string, { status: string; payroll_period: string | null; reasons: Reason[]; posted_at: string | null; posted_mode: string | null }>((rows ?? []).map((r: { purchase_invoice_id: string }) => [r.purchase_invoice_id, r]));
      return {
        ready: true, enabled: settings.enabled, employerVat: settings.employerVat, mapping: settings.mapping, unattended: settings.unattended, unattendedFrom: settings.unattendedFrom, mappingProblems: settings.mapping.length ? mappingProblems(settings.mapping, chart) : [],
        chart: chart.filter((a) => a.active && /^(411|440|45[345]|613|618|620|621|623)/.test(a.number)).map((a) => ({ number: a.number, name: a.name })), supplierAccount: supplierControlAccount(chart),
        invoices: (invoices ?? []).map((p: { id: string; invoice_number: string | null; invoice_date: string | null; total: number; source: string; kind: string; status: string | null }) => {
          const b = byInvoice.get(p.id);
          return { id: p.id, invoiceNumber: p.invoice_number, invoiceDate: p.invoice_date, total: Number(p.total), source: p.source, kind: p.kind,
            status: b?.status === "geboekt" ? "geboekt" as const : b ? "te_controleren" as const : "nieuw" as const, period: b?.payroll_period ? String(b.payroll_period).slice(0, 7) : null,
            reasons: Array.isArray(b?.reasons) ? b.reasons : [], postedAt: b?.posted_at ?? null,
            postedMode: b?.posted_mode === "automaat" ? "automaat" as const : b?.posted_mode === "eigenaar" ? "eigenaar" as const : null, purchaseStatus: p.status ?? null };
        }),
      };
    } catch { return empty; }
  });

const mappingSchema = z.array(z.object({ code: z.string().regex(/^\d{6}$/), label: z.string().trim().min(1).max(120), role: z.enum(ROLES), account: z.string().regex(/^\d{1,10}$/) })).max(120);
export const savePayrollBookingSettings = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ enabled: z.boolean(), employerVat: z.string().max(20), mapping: mappingSchema, unattended: z.boolean(), unattendedFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }).parse(d))
  .handler(async ({ data, context }) => {
    const store = await adminStore(context);
    const company = await store.company();
    if (!company) throw new Error("Geen toegang tot dit bedrijf");
    const { data: saved, error } = await client(context).rpc("payroll_booking_save_settings", { _company: company.id, _enabled: data.enabled, _employer_vat: data.employerVat, _mapping: data.mapping, _unattended: data.unattended, _unattended_from: data.unattended ? data.unattendedFrom : null });
    if (error) throw new Error(error.message);
    return saved as { enabled: boolean; employerVat: string | null; mapping: MappingRow[]; unattended: boolean; unattendedFrom: string | null };
  });

export type PayrollPreview = { evaluation: Evaluation; /** Proposal for lines of this document that are not in the mapping yet; shown, never saved by itself. */ proposal: MappingRow[]; open: { code: string; label: string }[] };
/** Preview only: reads and checks, writes nothing. */
export const previewPayrollInvoice = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(idInput)
  .handler(async ({ data, context }): Promise<PayrollPreview> => {
    const { assess } = await import("./process");
    const store = await adminStore(context);
    const a = await assess(store, data.invoiceId);
    const missing = a.seen.filter((s) => !a.settings.mapping.some((m) => m.code === s.code && m.label.trim().toLowerCase() === s.label.trim().toLowerCase()));
    const { rows, open } = suggestMapping(missing, await store.chart(a.companyId));
    return { evaluation: a.evaluation, proposal: rows, open };
  });

export const processPayrollInvoice = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator(idInput)
  .handler(async ({ data, context }) => { const { processInvoice } = await import("./process"); return processInvoice(await adminStore(context), data.invoiceId); });

export const processPayrollInvoices = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => { const { processAll } = await import("./process"); return processAll(await adminStore(context)); });
