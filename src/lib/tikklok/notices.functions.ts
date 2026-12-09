import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { acknowledgeNotices, employeeOfSession, noticesForEmployee } from "./notices.server";

const privateResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

// Personal login. The employee always comes from the verified session, never from the request.

export const getMyNotices = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => {
    const employee = await employeeOfSession(context.supabase, context.userId);
    if (!employee) return { employee: false as const, due: [], history: [] };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return { employee: true as const, ...(await noticesForEmployee(supabaseAdmin, employee.id)) };
  });

const ackSchema = z.object({ items: z.array(z.object({ key: z.string().min(1).max(100), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).min(1).max(100) });

export const acknowledgeMyNotices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => ackSchema.parse(d))
  .handler(async ({ data, context }) => {
    const employee = await employeeOfSession(context.supabase, context.userId);
    if (!employee) throw new Error("Geen actieve medewerker");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return acknowledgeNotices(supabaseAdmin, employee.id, data.items);
  });
