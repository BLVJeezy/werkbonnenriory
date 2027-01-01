import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireHomeTenant } from "@/lib/home-tenant.middleware";
import { assertAccountAdmin } from "@/lib/admin-accounts";
import { CUTOVER_CATEGORY_ORDER, EXCLUDE_REASON_MIN } from "./cutover-plan";
import { RECONCILE_TABLES } from "./reconcile";

// Elke keuze draagt de vingerafdruk van wat de beheerder zag: verandert de inhoud, dan telt de keuze niet meer.
const digest = z.string().regex(/^[0-9a-f]{32}$/);
const decisions = z.object({
  reviews: z.array(z.object({ key: z.string().min(3).max(300), digest, columns: z.array(z.string().regex(/^[a-z_]{1,60}$/)).max(60) }).strict()).max(5000),
  users: z.record(z.string().max(100), z.string().uuid().nullable()),
  targetOnly: z.array(z.string().regex(/^tk_[a-z_]{3,60}:\d{1,7}@[0-9a-f]{32}$/)).max(40),
  clockReview: digest.nullable(),
  // Per foutieve registratie: de vingerafdruk van de volledige rij die de beheerder zag, en zijn reden.
  exclusions: z.array(z.object({ id: z.string().uuid(), hash: z.string().regex(/^[0-9a-f]{64}$/), reason: z.string().trim().min(EXCLUDE_REASON_MIN, "Geef per registratie een reden van minstens 10 tekens").max(500) }).strict()).max(20).default([]),
  authors: z.record(z.string().max(100), z.string().trim().max(320)).default({}),
}).strict();
const exportFile = z.record(z.string(), z.unknown());
// Geen ingetypt stilzettijdstip: dat komt uitsluitend uit de gecontroleerde export.
const dryRunInput = z.object({ export: exportFile, decisions, sourceConfirmed: z.boolean() }).strict();
const applyInput = z.object({
  export: exportFile, decisions, planHash: z.string().regex(/^[0-9a-f]{64}$/),
  category: z.string().refine((v) => CUTOVER_CATEGORY_ORDER.includes(v), "Onbekend onderdeel"),
}).strict();
const reconcileInput = applyInput.extend({ category: z.string().refine((v) => v in RECONCILE_TABLES && !RECONCILE_TABLES[v]?.never, "Onbekend onderdeel") });
const excludeInput = applyInput.omit({ category: true }).extend({ confirmation: z.string().max(40) });
const rollbackInput = z.object({ runId: z.string().uuid(), confirmation: z.string().max(40) }).strict();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const reportInput = z.object({ from: day, to: day }).strict().refine((v) => v.from <= v.to, "De einddag ligt vóór de begindag");

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
async function gate(context: { supabase: Any; userId: string }) {
  await assertAccountAdmin(context.supabase, context.userId);
  const { adminDbForUser } = await import("@/lib/tenant.server");
  // db: volledige rechten, beperkt tot het eigen (eerste) bedrijf. rpc: de aangemelde beheerder zelf.
  return { db: (await adminDbForUser(context.userId)) as Any, rpc: context.supabase as Any, actor: context.userId };
}

/** Proefrun: leest, vergelijkt en legt alleen het rapport vast. Er wordt niets overgenomen. */
export const runCutoverDryRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => dryRunInput.parse(input))
  .handler(async ({ data, context }) => {
    const { db, actor } = await gate(context);
    const { buildCutover, recordDryRun } = await import("./cutover.server");
    return recordDryRun(db, actor, await buildCutover(db, actor, data.export, data.decisions, { sourceConfirmed: data.sourceConfirmed }));
  });

/** Eén onderdeel overnemen. Het plan wordt opnieuw berekend en moet exact dat van de proefrun zijn. */
export const applyCutoverCategory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => applyInput.parse(input))
  .handler(async ({ data, context }) => {
    const { db, actor } = await gate(context);
    const { applyCategory, buildCutover } = await import("./cutover.server");
    return applyCategory(db, actor, await buildCutover(db, actor, data.export, data.decisions), data.planHash, data.category);
  });

/**
 * Eén origineel bestand klaarzetten in de private opslag, op exact het pad uit de export. De server rekent grootte en
 * vingerafdruk na vóór er iets bewaard wordt; een bestaand bestand wordt nooit overschreven.
 */
export const stageCutoverDocument = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => {
    if (!(input instanceof FormData)) throw new Error("Ongeldige aanvraag");
    const file = input.get("file");
    if (!(file instanceof File)) throw new Error("Kies een bestand");
    if (file.size === 0 || file.size > 20 * 1024 * 1024) throw new Error("Het bestand is leeg of groter dan 20 MB");
    return { ...z.object({ runId: z.string().uuid(), documentId: z.string().uuid() }).strict().parse({ runId: input.get("runId"), documentId: input.get("documentId") }), file };
  })
  .handler(async ({ data, context }) => {
    const { db, actor } = await gate(context);
    const { stageDocument } = await import("./cutover.server");
    return stageDocument(db, actor, { runId: data.runId, documentId: data.documentId, bytes: new Uint8Array(await data.file.arrayBuffer()) });
  });

/** Beoordeelde verschillen: alleen de gekozen velden van bestaande rijen aanpassen. */
export const reconcileCutoverCategory = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => reconcileInput.parse(input))
  .handler(async ({ data, context }) => {
    const { db, actor } = await gate(context);
    const { buildCutover, reconcileCategory } = await import("./cutover.server");
    return reconcileCategory(db, actor, await buildCutover(db, actor, data.export, data.decisions), data.planHash, data.category);
  });

/** Foutieve historische registraties die alleen in Werkbonnen staan: uitsluiten, met de originele rij in het logboek. */
export const excludeCutoverEntries = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => excludeInput.parse(input))
  .handler(async ({ data, context }) => {
    const { db, actor } = await gate(context);
    const { buildCutover, excludeEntries } = await import("./cutover.server");
    return excludeEntries(db, actor, await buildCutover(db, actor, data.export, data.decisions), data.planHash, data.confirmation);
  });

export const rollbackCutoverRun = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => rollbackInput.parse(input))
  .handler(async ({ data, context }) => {
    const { rpc } = await gate(context);
    const { cutoverErrorMessage } = await import("./cutover.server");
    const { data: result, error } = await rpc.rpc("tk_import_rollback", { p_run: data.runId, p_confirmation: data.confirmation });
    if (error) throw new Error(cutoverErrorMessage(error));
    const row = (result ?? {}) as { deleted?: number; already?: boolean };
    return { deleted: Number(row.deleted ?? 0), already: row.already === true };
  });

export const getCutoverState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .handler(async ({ context }) => {
    const { db, rpc, actor } = await gate(context);
    const { readCutoverState, verifiedAdmins } = await import("./cutover.server");
    const [state, admins] = await Promise.all([readCutoverState(rpc), verifiedAdmins(db, actor)]);
    return { ...state, me: actor, admins: admins.filter((a) => a.id !== actor) };
  });

/** Ruwe registraties, correctieverzoeken en afwezigheden voor het dagrapport. Rekenen gebeurt in day-report.ts. */
export const getClockDayReport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth, requireHomeTenant])
  .inputValidator((input: unknown) => reportInput.parse(input))
  .handler(async ({ data, context }) => {
    const { db } = await gate(context);
    const { brusselsMidnight } = await import("@/lib/employee-portal");
    const { addDays } = await import("./day-report");
    if (addDays(data.from, 92) < data.to) throw new Error("Kies een periode van hoogstens drie maanden");
    const from = brusselsMidnight(data.from), to = brusselsMidnight(addDays(data.to, 1));
    const page = async (build: (offset: number) => PromiseLike<{ data: Any[] | null; error: unknown }>) => {
      const rows: Any[] = [];
      for (let offset = 0; ; offset += 1000) {
        const { data: chunk, error } = await build(offset);
        if (error) throw new Error("Het dagrapport kon niet worden geladen");
        rows.push(...(chunk ?? []));
        if (!chunk || chunk.length < 1000) return rows;
      }
    };
    const [employees, closed, open, requests, absences] = await Promise.all([
      page((o) => db.from("tk_employees").select("id,name,active").order("id").range(o, o + 999)),
      page((o) => db.from("tk_time_entries").select("id,employee_id,clock_in,clock_out").lt("clock_in", to).gt("clock_out", from).order("id").range(o, o + 999)),
      page((o) => db.from("tk_time_entries").select("id,employee_id,clock_in,clock_out").is("clock_out", null).lt("clock_in", to).order("id").range(o, o + 999)),
      page((o) => db.from("tk_time_entry_requests").select("id,employee_id,clock_in,clock_out,status,approved_entry_id").lt("clock_in", to).gt("clock_out", from).order("id").range(o, o + 999)),
      page((o) => db.from("tk_employee_absences").select("id,employee_id,absence_type,starts_on,ends_on,status").lte("starts_on", data.to).gte("ends_on", data.from).order("id").range(o, o + 999)),
    ]);
    return {
      employees: employees as { id: string; name: string; active: boolean }[],
      entries: [...closed, ...open] as { id: string; employee_id: string; clock_in: string; clock_out: string | null }[],
      requests: requests as { id: string; employee_id: string; clock_in: string; clock_out: string; status: string; approved_entry_id: string | null }[],
      absences: absences as { id: string; employee_id: string; absence_type: string; starts_on: string; ends_on: string; status: string }[],
    };
  });
