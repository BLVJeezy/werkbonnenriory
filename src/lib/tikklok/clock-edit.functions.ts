import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertAccountAdmin } from "@/lib/admin-accounts";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { reasonSchema, timeChangeSchema } from "./clock-edit";

// Uren verbeteren en aanvragen beoordelen: alleen de beheerder, met een verbinding die tot zijn eigen bedrijf beperkt is.
const admin = createMiddleware({ type: "function" }).middleware([requireSupabaseAuth, requireHomeTenant]).server(async ({ next, context }) => {
  await assertAccountAdmin(context.supabase, context.userId);
  setResponseHeader("Cache-Control", "private, no-store");
  return next({ context: { db: await (await import("@/lib/tenant.server")).adminDbForUser(context.userId) } });
});

export const previewTimeEntryChange = createServerFn({ method: "POST" }).middleware([admin])
  .inputValidator((d: unknown) => timeChangeSchema.parse(d))
  .handler(async ({ data, context }) => (await import("./clock-edit.server")).previewTimeChange(context.db, context.userId, data));

export const saveTimeEntryChange = createServerFn({ method: "POST" }).middleware([admin])
  .inputValidator((d: unknown) => z.object({ change: timeChangeSchema, reason: reasonSchema, confirmed: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => (await import("./clock-edit.server")).saveTimeChange(context.db, context.userId, data.change, data.reason, data.confirmed));

export const reviewHourRequest = createServerFn({ method: "POST" }).middleware([admin])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid(), approve: z.boolean(), note: z.string().trim().max(500).default(""), confirmed: z.boolean().default(false) }).parse(d))
  .handler(async ({ data, context }) => (await import("./clock-edit.server")).reviewTimeRequest(context.db, context.userId, data));

export const getTimeEntryChanges = createServerFn({ method: "POST" }).middleware([admin])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => (await import("./clock-edit.server")).listTimeChanges(context.db, data.employeeId));
