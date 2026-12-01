import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { asLooseClient, assertPortalAdmin } from "./employee-portal.server";
import { grantInputSchema, planningMoveSchema, planningWindowSchema } from "./role-grants";
import { asGrantClient, grantRole, listRoleGrants, listRoleHistory, loadPlanningBoard, movePlanningTask, revokeRole } from "./role-grants.server";

const privateResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

// Admin side. The admin check runs here and again inside each database function, which is called
// with the caller's own client: a non-admin reaching the database directly is refused there too.

export const getRoleGrants = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid().nullable() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return listRoleGrants(asGrantClient(context.supabase), data.employeeId);
  });

export const getRoleHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return listRoleHistory(asGrantClient(context.supabase), data.employeeId);
  });

export const grantEmployeeRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => grantInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return grantRole(asGrantClient(context.supabase), data);
  });

export const revokeEmployeeRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => z.object({ grantId: z.string().uuid() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return revokeRole(asGrantClient(context.supabase), data.grantId);
  });

// Employee side. No employee ID and no date of "now" is accepted: both come from the database.

export const getPlanningBoard = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => planningWindowSchema.parse(d))
  .handler(async ({ data, context }) => loadPlanningBoard(asGrantClient(context.supabase), data));

export const moveTaskInPlanning = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => planningMoveSchema.parse(d))
  .handler(async ({ data, context }) => movePlanningTask(asGrantClient(context.supabase), data));
