import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { acknowledgeMessagesOf, acknowledgeNotices, employeeOfSession, messagesForEmployee, noticesForEmployee } from "./notices.server";

const privateResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

// Personal login. The employee always comes from the verified session, never from the request.

export const getMyNotices = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => {
    const employee = await employeeOfSession(context.supabase, context.userId);
    if (!employee) return { employee: false as const, due: [], history: [], messages: { unread: [], history: [] } };
    const db = await (await import("@/lib/tenant.server")).adminDbForUser(context.userId);
    const [notices, messages] = await Promise.all([noticesForEmployee(db, employee.id), messagesForEmployee(db, employee.id)]);
    return { employee: true as const, ...notices, messages };
  });

const ackSchema = z.object({ items: z.array(z.object({ key: z.string().min(1).max(100), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).min(1).max(100) });

export const acknowledgeMyNotices = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => ackSchema.parse(d))
  .handler(async ({ data, context }) => {
    const employee = await employeeOfSession(context.supabase, context.userId);
    if (!employee) throw new Error("Geen actieve medewerker");
    const db = await (await import("@/lib/tenant.server")).adminDbForUser(context.userId);
    return acknowledgeNotices(db, employee.id, data.items);
  });

export const acknowledgeMyMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => z.object({ ids: z.array(z.string().uuid()).min(1).max(50) }).parse(d))
  .handler(async ({ data, context }) => {
    const employee = await employeeOfSession(context.supabase, context.userId);
    if (!employee) throw new Error("Geen actieve medewerker");
    return acknowledgeMessagesOf(await (await import("@/lib/tenant.server")).adminDbForUser(context.userId), employee.id, data.ids);
  });
