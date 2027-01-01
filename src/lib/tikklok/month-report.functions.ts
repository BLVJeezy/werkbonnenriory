/* eslint-disable @typescript-eslint/no-explicit-any */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { assertAccountAdmin } from "@/lib/admin-accounts";
import type { ClockEntry, ReportWarning } from "./clock-checks";

/** Maandrooster van één medewerker: alleen voor de beheerder, alleen binnen het eigen bedrijf. */
export const getMonthReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: unknown) => z.object({ employeeId: z.string().uuid(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).parse(data))
  .handler(async ({ data, context }) => {
    await assertAccountAdmin(context.supabase, context.userId);
    const db = await (await import("@/lib/tenant.server")).adminDbForUser(context.userId);
    const { loadMonthReport } = await import("./month-report.server");
    return loadMonthReport(db, data.employeeId, data.month);
  });

export type ClockWarningRow = ReportWarning & { employeeId: string; employeeName: string; isContractor: boolean; entries: ClockEntry[] };

/** Fouten in de registraties van een periode, voor iedereen; leest ook wat vóór de periode begon en erin doorloopt. */
export const getClockWarnings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((data: unknown) => z.object({ from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) }).parse(data))
  .handler(async ({ data, context }): Promise<ClockWarningRow[]> => {
    await assertAccountAdmin(context.supabase, context.userId);
    const db = await (await import("@/lib/tenant.server")).adminDbForUser(context.userId);
    const { loadClockWarnings } = await import("./month-report.server");
    return loadClockWarnings(db as any, data.from, data.to);
  });
