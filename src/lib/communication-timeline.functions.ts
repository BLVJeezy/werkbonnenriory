import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { MAX_RECORDING_BYTES, TELAVOX_SECRET, blockerText, sourceBlockers, type SyncSettings } from "@/lib/communication-sync";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Ctx = { supabase: Any; userId: string };

async function assertAdmin(ctx: Ctx) {
  const { data, error } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (error || !data) throw new Error("Geen toegang: alleen de beheerder ziet klantcommunicatie.");
}
const dbMessage = (error: { message?: string } | null, fallback: string) => {
  const m = String(error?.message ?? "");
  return m && !/permission denied|violates|syntax|relation|function/i.test(m) ? m : fallback;
};

export type TimelineItem = {
  id: string; kind: "mail" | "call"; direction: "inbound" | "outbound"; status: "received" | "sent" | "answered" | "missed";
  occurredAt: string; subject: string | null; webLink: string | null; hasAttachments: boolean; counterpart: string;
  durationSeconds: number | null; recordingState: "none" | "available" | "unavailable"; removedAtProvider: boolean; account: string | null;
};

/** Admin-only: the automatically linked mail and calls of one customer. Never returns a body, an attachment or a recording reference. */
export const listCommunicationTimeline = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ customerId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<TimelineItem[]> => {
    await assertAdmin(context);
    const { data: rows, error } = await context.supabase.from("customer_communication_events")
      .select("id,source_id,kind,direction,status,occurred_at,subject,web_link,has_attachments,counterpart,duration_seconds,recording_state,provider_removed_at")
      .eq("customer_id", data.customerId).order("occurred_at", { ascending: false }).order("id").limit(500);
    if (error) throw new Error("De tijdlijn kon niet geladen worden.");
    const { data: sources } = await context.supabase.from("communication_sources").select("id,account");
    const account = new Map<string, string>(((sources ?? []) as { id: string; account: string }[]).map((s) => [s.id, s.account]));
    return ((rows ?? []) as Any[]).map((r) => ({
      id: r.id, kind: r.kind, direction: r.direction, status: r.status, occurredAt: r.occurred_at, subject: r.subject, webLink: r.web_link,
      hasAttachments: r.has_attachments === true, counterpart: r.counterpart, durationSeconds: r.duration_seconds, recordingState: r.recording_state,
      removedAtProvider: r.provider_removed_at !== null, account: account.get(r.source_id) ?? null,
    }));
  });

export type SourceHealth = {
  id: string; provider: "outlook" | "telavox"; account: string; folder: string; verified: boolean; lastSuccessAt: string | null; lastAttemptAt: string | null;
  errorCode: string | null; errorText: string | null; failures: number; nextAttemptAt: string | null; alert: boolean;
  seen: number; linked: number; skipped: number; duplicates: number; backfillFrom: string | null; backfillDone: boolean; blockers: string[];
};
export type CommunicationStatus = {
  enabled: boolean; mailAllowlist: string[]; ownMailboxes: string[]; retentionDays: number | null; recordingPolicyConfirmed: boolean;
  telavoxLineLabel: string | null; telavoxLine: string | null; telavoxSecretSet: boolean; telavoxAvailable: boolean; sources: SourceHealth[];
};

/** Admin-only: policy and the health of every source. No cursor, key or token leaves the server. */
export const communicationSyncStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<CommunicationStatus> => {
    await assertAdmin(context);
    const { data: s } = await context.supabase.from("communication_sync_settings").select("sync_enabled,mail_allowlist,retention_days,telavox_line_label,telavox_line_e164,telavox_line_confirmed_at,recording_policy_confirmed_at").maybeSingle();
    const { data: rows, error } = await context.supabase.from("communication_sources")
      .select("id,provider,account,folder,verified_at,last_attempt_at,last_success_at,last_error_code,consecutive_failures,next_attempt_at,alert_code,alert_seen_at,seen_count,linked_count,skipped_count,duplicate_count,backfill_from,backfill_done_at").order("provider").order("account").order("folder");
    if (error) throw new Error("De status kon niet geladen worden.");
    const { resolveTenantId, isHomeTenant } = await import("@/lib/tenant.server");
    const { tenantSender } = await import("@/lib/tenant-mailbox.server");
    const tenantId = await resolveTenantId({ userId: context.userId });
    const own: string[] = [];
    for (const purpose of ["general", "appointment", "invoice"] as const) {
      try { const a = (await tenantSender(tenantId, purpose)).address.toLowerCase(); if (!own.includes(a)) own.push(a); } catch { /* not filled in yet */ }
    }
    const telavoxSecretSet = Boolean(process.env[TELAVOX_SECRET]);
    const settings = (s ?? null) as (SyncSettings & { telavox_line_label: string | null }) | null;
    return {
      enabled: settings?.sync_enabled === true, mailAllowlist: settings?.mail_allowlist ?? [], ownMailboxes: own, retentionDays: settings?.retention_days ?? null,
      recordingPolicyConfirmed: Boolean(settings?.recording_policy_confirmed_at), telavoxLineLabel: settings?.telavox_line_label ?? null, telavoxLine: settings?.telavox_line_e164 ?? null,
      telavoxSecretSet, telavoxAvailable: await isHomeTenant(tenantId),
      sources: ((rows ?? []) as Any[]).map((r) => ({
        id: r.id, provider: r.provider, account: r.account, folder: r.folder, verified: r.verified_at !== null, lastSuccessAt: r.last_success_at, lastAttemptAt: r.last_attempt_at,
        errorCode: r.last_error_code, errorText: r.last_error_code ? blockerText(r.last_error_code) : null, failures: r.consecutive_failures, nextAttemptAt: r.next_attempt_at,
        alert: r.alert_code !== null && r.alert_seen_at === null, seen: Number(r.seen_count), linked: Number(r.linked_count), skipped: Number(r.skipped_count), duplicates: Number(r.duplicate_count),
        backfillFrom: r.backfill_from, backfillDone: r.backfill_done_at !== null,
        blockers: sourceBlockers(settings, { provider: r.provider, account: r.account, verified_at: r.verified_at }, { telavoxToken: telavoxSecretSet }),
      })),
    };
  });

const policySchema = z.object({
  mailAllowlist: z.array(z.string().trim().toLowerCase().email().max(320)).max(10),
  retentionDays: z.number().int().min(30).max(3650).nullable(),
  recordingPolicyConfirmed: z.boolean(),
  telavoxLineLabel: z.string().trim().max(80),
  telavoxLine: z.string().trim().max(20),
});

/** Admin-only: allowlist, retention, recording policy and the declared business line. Only the company's own mailboxes can be listed. */
export const saveCommunicationPolicy = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => policySchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { resolveTenantId } = await import("@/lib/tenant.server");
    const { tenantSender } = await import("@/lib/tenant-mailbox.server");
    const tenantId = await resolveTenantId({ userId: context.userId });
    const own = new Set<string>();
    for (const purpose of ["general", "appointment", "invoice"] as const) { try { own.add((await tenantSender(tenantId, purpose)).address.toLowerCase()); } catch { /* not filled in */ } }
    const foreign = data.mailAllowlist.find((a) => !own.has(a));
    if (foreign) throw new Error(`${foreign} is geen zakelijke mailbox van dit bedrijf en kan niet worden toegelaten.`);
    const { normalizePhoneToE164 } = await import("@/lib/communication-phone");
    const line = data.telavoxLine ? normalizePhoneToE164(data.telavoxLine) : null;
    if (data.telavoxLine && !line) throw new Error("Het nummer van de zakelijke lijn is ongeldig.");
    const { error } = await context.supabase.rpc("communication_policy_save", { p_mail_allowlist: data.mailAllowlist, // The stored function accepts an empty retention and line; the generated types do not show that.
      p_retention_days: data.retentionDays as number, p_recording_policy: data.recordingPolicyConfirmed, p_telavox_label: data.telavoxLineLabel, p_telavox_e164: line as string });
    if (error) throw new Error(dbMessage(error, "Het beleid kon niet worden opgeslagen."));
    return { ok: true as const };
  });

export const setCommunicationSync = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ enabled: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { error } = await context.supabase.rpc("communication_sync_set", { p_enabled: data.enabled });
    if (error) throw new Error(dbMessage(error, "Automatisch koppelen kon niet worden gewijzigd."));
    return { ok: true as const };
  });

export const authorizeCommunicationBackfill = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ sourceId: z.string().uuid(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { error } = await context.supabase.rpc("communication_backfill_authorize", { p_source: data.sourceId, p_from: data.from });
    if (error) throw new Error(dbMessage(error, "De toestemming kon niet worden vastgelegd."));
    return { ok: true as const };
  });

export const ackCommunicationAlert = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ sourceId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { error } = await context.supabase.rpc("communication_alert_ack", { p_source: data.sourceId });
    if (error) throw new Error("De melding kon niet worden gemarkeerd.");
    return { ok: true as const };
  });

export type VerifyResult = { provider: "outlook" | "telavox"; account: string | null; ok: boolean; reason: string | null };

/**
 * Admin-only: tests each allowed source for real (mailbox identity and folder access, Telavox history access) and only then
 * records it as verified. Reads no message, call or recording. Does not switch automatic linking on.
 */
export const verifyCommunicationSources = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<VerifyResult[]> => {
    await assertAdmin(context);
    const { resolveTenantId, adminDbForUser, isHomeTenant } = await import("@/lib/tenant.server");
    const { tenantMailboxes, telavoxFetcher, requestWithRetry } = await import("@/lib/communication-sync.server");
    const tenantId = await resolveTenantId({ userId: context.userId });
    const { data: s } = await context.supabase.from("communication_sync_settings").select("mail_allowlist,telavox_line_e164,telavox_line_confirmed_at").maybeSingle();
    if (!s) throw new Error("Leg eerst het beleid vast.");
    const admin = await adminDbForUser(context.userId);
    const out: VerifyResult[] = [];
    const allow = new Set<string>((s.mail_allowlist ?? []) as string[]);
    if (allow.size) for (const box of await tenantMailboxes(tenantId)) {
      if (!box.address || !allow.has(box.address)) continue;
      if ("blocked" in box) { out.push({ provider: "outlook", account: box.address, ok: false, reason: blockerText(box.blocked) }); continue; }
      let ok = true;
      for (const folder of ["inbox", "sentitems"] as const) {
        const res = await requestWithRetry(() => box.fetchGraph(`/me/mailFolders/${folder}?$select=id`)).catch(() => null);
        if (!res?.ok) { ok = false; out.push({ provider: "outlook", account: box.address, ok: false, reason: res ? blockerText(`http_${res.status}`) : blockerText("network") }); break; }
      }
      if (!ok) continue;
      for (const folder of ["inbox", "sentitems"] as const) {
        const { error } = await admin.rpc("communication_source_verify", { p_tenant: tenantId, p_provider: "outlook", p_account: box.address, p_folder: folder, p_by: context.userId });
        if (error) ok = false;
      }
      out.push({ provider: "outlook", account: box.address, ok, reason: ok ? null : "De bron kon niet worden vastgelegd." });
    }
    if (s.telavox_line_e164) {
      const line = s.telavox_line_e164 as string;
      const fetcher = telavoxFetcher();
      if (!(await isHomeTenant(tenantId))) out.push({ provider: "telavox", account: line, ok: false, reason: blockerText("home_only") });
      else if (!fetcher) out.push({ provider: "telavox", account: line, ok: false, reason: blockerText("secret_missing") });
      else {
        const today = new Date().toISOString().slice(0, 10);
        const res = await requestWithRetry(() => fetcher(`/v1/extensions/users/me/calls/history?callType=missed&fromDate=${today}&toDate=${today}&paginateBy=1,0`)).catch(() => null);
        if (!res?.ok) out.push({ provider: "telavox", account: line, ok: false, reason: res ? blockerText(`http_${res.status}`) : blockerText("network") });
        else {
          const { error } = await admin.rpc("communication_source_verify", { p_tenant: tenantId, p_provider: "telavox", p_account: line, p_folder: "calls", p_by: context.userId });
          out.push({ provider: "telavox", account: line, ok: !error, reason: error ? "De bron kon niet worden vastgelegd." : null });
        }
      }
    }
    return out;
  });

const DENIED: Record<string, string> = {
  not_admin: "Geen toegang tot opnames.", not_found: "Gesprek niet gevonden.", no_recording: "Bij dit gesprek hoort geen opname.",
  unavailable: "Deze opname is niet meer beschikbaar bij Telavox.", policy_unconfirmed: "Het opnamebeleid is nog niet bevestigd.",
};

/**
 * Admin-only: plays an existing business recording straight from Telavox. Every attempt is logged, the audio is passed
 * through once and never stored, and the recording reference and the Telavox key stay on the server.
 */
export const playCommunicationRecording = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ eventId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<{ mimeType: string; base64: string }> => {
    await assertAdmin(context);
    const { data: rows, error } = await context.supabase.rpc("communication_recording_open", { p_event: data.eventId });
    const decision = (Array.isArray(rows) ? rows[0] : rows) as { allowed: boolean; reason: string | null; recording_ref: string | null } | null;
    if (error || !decision) throw new Error("De opname kon niet worden geopend.");
    if (!decision.allowed || !decision.recording_ref) throw new Error(DENIED[decision.reason ?? ""] ?? "De opname kon niet worden geopend.");
    const { isHomeUser, adminDbForUser } = await import("@/lib/tenant.server");
    const { telavoxFetcher, requestWithRetry } = await import("@/lib/communication-sync.server");
    const fetcher = telavoxFetcher();
    if (!fetcher || !(await isHomeUser(context.userId))) throw new Error("Telavox is voor dit bedrijf niet gekoppeld.");
    // Documented CAPI download, scoped by Telavox to the recordings the key's own user may hear.
    const res = await requestWithRetry(() => fetcher(`/v1/extensions/users/calls/recordings/${encodeURIComponent(decision.recording_ref as string)}`)).catch(() => null);
    if (res && [403, 404, 410].includes(res.status)) {
      const admin = await adminDbForUser(context.userId);
      await admin.from("customer_communication_events").update({ recording_state: "unavailable" }).eq("id", data.eventId);
      throw new Error(DENIED["unavailable"]);
    }
    if (!res?.ok) throw new Error("Telavox gaf de opname nu niet vrij. Probeer het later opnieuw.");
    const mimeType = (res.headers.get("content-type") ?? "audio/mpeg").split(";")[0]!.trim().toLowerCase();
    if (!mimeType.startsWith("audio/")) throw new Error("Telavox gaf geen audiobestand terug.");
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_RECORDING_BYTES) throw new Error("Deze opname is te groot om hier af te spelen.");
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { mimeType, base64: btoa(binary) };
  });
