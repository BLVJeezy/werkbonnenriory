import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { asLooseClient, assertPortalAdmin } from "@/lib/employee-portal.server";
import { approveSchema, classifySchema, sepaSchema, settingsSchema } from "./payroll";
import {
  acknowledgeIssue, approveList, asPayrollClient, classifyRows, createPayrollSepa, downloadPayrollSepa, importPayrollFile, markSubmitted, myPayslipUrl, myPayslips,
  originalDocumentUrl, payrollListDetail, payrollOverview, releasePayslip, revokePayslip, savePayrollSettings, setCrosswalk,
} from "./payroll.server";

const noStore = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});
const id = z.object({ id: z.string().uuid() }).strict();
const MAX_UPLOAD = 15 * 1024 * 1024;

// Admin. The admin is checked here and again inside every database function.

export const getPayrollOverview = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).handler(async ({ context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return payrollOverview(asPayrollClient(context.supabase));
});

export const getPayrollList = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => id.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return payrollListDetail(asPayrollClient(context.supabase), data.id);
});

export const uploadPayrollFiles = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore])
  .inputValidator((d: unknown) => {
    if (!(d instanceof FormData)) throw new Error("Ongeldige upload");
    const files = d.getAll("files").filter((f): f is File => f instanceof File);
    if (files.length === 0 || files.length > 20) throw new Error("Kies 1 tot 20 bestanden");
    if (files.some((f) => f.size <= 0 || f.size > MAX_UPLOAD)) throw new Error("Een bestand is leeg of groter dan 15 MB");
    return { files };
  })
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    const client = asPayrollClient(context.supabase);
    const results = [];
    for (const file of data.files) {
      try {
        // A file the admin chose by hand counts as a checked source; identity is still proven per page.
        results.push(await importPayrollFile(client, { name: file.name, contentType: file.type || "application/pdf", bytes: new Uint8Array(await file.arrayBuffer()), source: "manual", trusted: true }));
      } catch (error) {
        results.push({ file: file.name, outcome: "refused" as const, detail: error instanceof Error && /geactiveerd|beheerder/.test(error.message) ? error.message : "Dit bestand kon niet verwerkt worden. Er is niets gedeeld." });
      }
    }
    return { results };
  });

export const classifyPayrollRows = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => classifySchema.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return classifyRows(asPayrollClient(context.supabase), data);
});

export const acknowledgePayrollIssue = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore])
  .inputValidator((d: unknown) => z.object({ listId: z.string().uuid(), code: z.enum(["duplicate_rows", "correction"]) }).strict().parse(d)).handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return acknowledgeIssue(asPayrollClient(context.supabase), data.listId, data.code);
  });

export const approvePayrollList = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => approveSchema.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return approveList(asPayrollClient(context.supabase), data);
});

export const createSepaFile = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => sepaSchema.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return createPayrollSepa(asPayrollClient(context.supabase), data);
});

export const downloadSepaFile = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore])
  .inputValidator((d: unknown) => z.object({ fileId: z.string().uuid(), runId: z.string().max(60).nullable(), version: z.number().int().min(1).max(99) }).strict().parse(d)).handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return downloadPayrollSepa(asPayrollClient(context.supabase), data.fileId, { runId: data.runId, version: data.version });
  });

export const markSepaSubmitted = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => id.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return markSubmitted(asPayrollClient(context.supabase), data.id);
});

export const getPayrollOriginalUrl = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => id.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return originalDocumentUrl(asPayrollClient(context.supabase), data.id);
});

export const savePayrollSetup = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => settingsSchema.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return savePayrollSettings(asPayrollClient(context.supabase), data);
});

export const linkWorkerNumber = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore])
  .inputValidator((d: unknown) => z.object({ workerNo: z.string().trim().regex(/^[0-9][0-9./-]{0,19}$/), employeeId: z.string().uuid() }).strict().parse(d)).handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return setCrosswalk(asPayrollClient(context.supabase), data.workerNo, data.employeeId);
  });

export const releaseHeldPayslip = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => id.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return releasePayslip(asPayrollClient(context.supabase), data.id);
});

export const revokeSharedPayslip = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).inputValidator((d: unknown) => id.parse(d)).handler(async ({ data, context }) => {
  await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
  return revokePayslip(asPayrollClient(context.supabase), data.id);
});

// Employee: own payslips only. No employee ID is accepted from the request.

export const getMyPayslips = createServerFn({ method: "GET" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore]).handler(async ({ context }) => myPayslips(asPayrollClient(context.supabase)));

export const getMyPayslipUrl = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth, requireHomeTenant, noStore])
  .inputValidator((d: unknown) => z.object({ payslipId: z.string().uuid(), mode: z.enum(["view", "download"]) }).strict().parse(d))
  .handler(async ({ data, context }) => myPayslipUrl(asPayrollClient(context.supabase), data.payslipId, data.mode));
