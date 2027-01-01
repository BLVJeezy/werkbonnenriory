import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { leaveInputSchema, sickNoteSchema } from "./leave";

// Persoonlijke login. Medewerker en bedrijf komen altijd uit de aangemelde sessie, nooit uit de aanvraag.

const privateResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

/** Saldo, opbouw en eigen aanvragen. Onderaannemers krijgen alleen hun bestaande uren. */
export const getMyBalance = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => {
    const { loadMyBalance } = await import("./my-portal.server");
    return loadMyBalance(context);
  });

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const getMyAgenda = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => z.object({ from: day, to: day }).refine((v) => v.to >= v.from && Date.parse(v.to) - Date.parse(v.from) <= 45 * 86_400_000, "Ongeldige periode").parse(d))
  .handler(async ({ data, context }) => {
    const { loadMyAgenda } = await import("./my-portal.server");
    return loadMyAgenda(context, data.from, data.to);
  });

export const requestMyLeave = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => leaveInputSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { requireStaff } = await import("./my-portal.server");
    const { submitLeave } = await import("./leave.server");
    const me = await requireStaff(context);
    return submitLeave(me.db, me.employee.id, me.profile, data);
  });

export const withdrawMyLeave = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requireStaff, withdrawLeave } = await import("./my-portal.server");
    const me = await requireStaff(context);
    return withdrawLeave(me.db, me.employee.id, data.id);
  });

export const uploadMySickNote = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => sickNoteSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { requireStaff } = await import("./my-portal.server");
    const { submitSickNote } = await import("./leave.server");
    const me = await requireStaff(context);
    const result = await submitSickNote(me.db, me.employee.id, data);
    return { status: result.status, stored: result.stored, workedDays: result.conflicts?.workedDays ?? [] };
  });
