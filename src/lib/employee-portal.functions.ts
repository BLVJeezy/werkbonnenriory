import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { setResponseHeader } from "@tanstack/react-start/server";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { clockActionSchema, documentIdSchema, hoursWindowSchema } from "./employee-portal";
import {
  asLooseClient,
  asPortalClient,
  assertPortalAdmin,
  clockMe,
  listDocumentShares,
  listContractShares,
  loadSharingOptions,
  setContractShared,
  listMarketingEmployees,
  loadMyFiles,
  loadMyHours,
  loadMyWork,
  myDocumentUrl,
  myContractText,
  setDocumentShared,
  setEmployeeMarketing,
} from "./employee-portal.server";

const privatePortalResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

// Employee side. None of these takes an employee ID: the database derives the employee from the
// verified session, and each call runs with the caller's own rights.

export const getMyWork = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .handler(async ({ context }) => loadMyWork(asPortalClient(context.supabase)));

export const clockMyself = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => clockActionSchema.parse(d))
  .handler(async ({ data, context }) => clockMe(asPortalClient(context.supabase), data.action));

export const getMyHoursWindow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => hoursWindowSchema.parse(d))
  .handler(async ({ data, context }) => loadMyHours(asPortalClient(context.supabase), data));

export const getMyFiles = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .handler(async ({ context }) => loadMyFiles(asPortalClient(context.supabase)));

export const getMyDocumentUrl = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => documentIdSchema.parse(d))
  .handler(async ({ data, context }) => myDocumentUrl(asPortalClient(context.supabase), data.documentId));

// Admin side.

export const getEmployeeDocumentShares = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const client = asLooseClient(context.supabase);
    await assertPortalAdmin(client, context.userId);
    return listDocumentShares(client, data.employeeId);
  });

export const shareEmployeeDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => z.object({ documentId: z.string().uuid(), shared: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const client = asLooseClient(context.supabase);
    await assertPortalAdmin(client, context.userId);
    return setDocumentShared(client, context.userId, data);
  });

export const getMarketingEmployees = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .handler(async ({ context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    const supabaseAdmin = await (await import("@/lib/tenant.server")).adminDbForUser(context.userId);
    return listMarketingEmployees(asLooseClient(supabaseAdmin));
  });

export const setEmployeeMarketingAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid(), enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return setEmployeeMarketing(asLooseClient(context.supabase), data);
  });

export const getEmployeeSharingOptions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const client = asLooseClient(context.supabase);
    await assertPortalAdmin(client, context.userId);
    const [options, documentShares, contractShares] = await Promise.all([
      loadSharingOptions(client, data.employeeId), listDocumentShares(client, data.employeeId), listContractShares(client, data.employeeId),
    ]);
    return { ...options, documentShares, contractShares };
  });

export const shareEmployeeContract = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => z.object({ contractId: z.string().uuid(), shared: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const client = asLooseClient(context.supabase);
    await assertPortalAdmin(client, context.userId);
    return setContractShared(client, context.userId, data);
  });

export const getMyContractText = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privatePortalResponse])
  .inputValidator((d: unknown) => z.object({ contractId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => myContractText(asPortalClient(context.supabase), data.contractId));
