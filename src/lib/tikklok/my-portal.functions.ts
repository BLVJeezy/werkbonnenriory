import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { hourRequestSchema, ownDocumentSchema, signContractSchema } from "./dossier";
import { leaveInputSchema, sickNoteSchema, sickReportSchema, type SickResult } from "./leave";

// Persoonlijke login. Medewerker en bedrijf komen altijd uit de aangemelde sessie, nooit uit de aanvraag.

const privateResponse = createMiddleware({ type: "function" }).server(async ({ next }) => {
  setResponseHeader("Cache-Control", "private, no-store");
  return next();
});

const sickAnswer = (r: SickResult) => ({ status: r.status, stored: r.stored, extended: r.extended, from: r.from, to: r.to, workedDays: r.conflicts?.workedDays ?? [], paidMonths: r.conflicts?.paidMonths ?? [] });

/** Saldo, opbouw en eigen aanvragen. Onderaannemers krijgen alleen hun bestaande uren. */
export const getMyBalance = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => {
    const { loadMyBalance } = await import("./my-portal.server");
    return loadMyBalance(context);
  });

/** Eigen maandrooster van een onderaannemer, dezelfde berekening als in het beheer. Een vaste medewerker heeft hier het saldo voor. */
export const getMyContractorMonth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).parse(d))
  .handler(async ({ data, context }) => {
    const { loadMyContractorMonth } = await import("./my-portal.server");
    return loadMyContractorMonth(context, data.month);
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
    return sickAnswer(await submitSickNote(me.db, me.employee.id, data));
  });

/** Ziek melden zonder briefje; het briefje kan later bij dezelfde periode. */
export const reportMySickDays = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => sickReportSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { requireStaff } = await import("./my-portal.server");
    const { submitSickReport } = await import("./leave.server");
    const me = await requireStaff(context);
    return sickAnswer(await submitSickReport(me.db, me.employee.id, data));
  });

export const getMyHourRequests = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => {
    const { loadHourRequests, requirePerson } = await import("./dossier.server");
    const me = await requirePerson(context);
    return loadHourRequests(me.db, me.employee.id);
  });

/** Waar het uittikken nog ontbreekt; daarvoor kan alleen een einduur aangevraagd worden. */
export const getMyOpenEntries = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => {
    const { loadOpenEntries, requirePerson } = await import("./dossier.server");
    const me = await requirePerson(context);
    return loadOpenEntries(me.db, me.employee.id);
  });

export const requestMyHours = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => hourRequestSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { requirePerson, submitHourRequest } = await import("./dossier.server");
    return submitHourRequest(await requirePerson(context), data);
  });

export const getMyDossier = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .handler(async ({ context }) => (await import("./dossier.server")).loadMyDossier(context));

export const uploadMyOwnDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => ownDocumentSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { requireStaff } = await import("./my-portal.server");
    const { storeOwnDocument } = await import("./dossier.server");
    const me = await requireStaff(context);
    return storeOwnDocument(me.db, me.employee.id, context.userId, data);
  });

export const signMyOwnContract = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant, privateResponse])
  .inputValidator((d: unknown) => signContractSchema.parse(d))
  .handler(async ({ data, context }) => {
    const { requireStaff } = await import("./my-portal.server");
    const { signOwnContract } = await import("./dossier.server");
    return signOwnContract(await requireStaff(context), data);
  });
