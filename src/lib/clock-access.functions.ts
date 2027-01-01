import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { asLooseClient, assertPortalAdmin } from "./employee-portal.server";
import { clockAccessInputSchema, clockWriterSchema, kioskEnforcementSchema } from "./clock-access";
import type { CutoverDb } from "./tikklok/cutover.server";
import { asClockAccessClient, listClockAccess, listClockAccessEvents, setClockAccess, setClockWriter, setKioskEnforcement } from "./clock-access.server";

const privateResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

// Owner side only. The admin check runs here and again inside each database function, which is
// called with the caller's own client, so a non-admin reaching the database directly is refused too.

export const getClockAccess = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, privateResponse])
  .handler(async ({ context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return listClockAccess(asClockAccessClient(context.supabase));
  });

export const getClockAccessHistory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => z.object({ employeeId: z.string().uuid().nullable() }).strict().parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return listClockAccessEvents(asClockAccessClient(context.supabase), data.employeeId);
  });

export const saveClockAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => clockAccessInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return setClockAccess(asClockAccessClient(context.supabase), data);
  });

export const saveKioskEnforcement = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => kioskEnforcementSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    return setKioskEnforcement(asClockAccessClient(context.supabase), data);
  });

export const saveClockWriter = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, privateResponse])
  .inputValidator((d: unknown) => clockWriterSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertPortalAdmin(asLooseClient(context.supabase), context.userId);
    if (data.writer === "standalone") return setClockWriter(asClockAccessClient(context.supabase), data);
    // Naar Werkbonnen: alleen met het eindbewijs, en elk document wordt op dit moment opnieuw nagerekend.
    const { adminDbForUser } = await import("./tenant.server");
    const { activateCutover } = await import("./tikklok/cutover.server");
    await activateCutover((await adminDbForUser(context.userId)) as unknown as CutoverDb, context.userId, data.confirmation);
    return { ok: true as const };
  });
