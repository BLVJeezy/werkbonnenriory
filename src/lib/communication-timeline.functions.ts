import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { MAX_RECORDING_BYTES, RECORDING_MIME_TYPES, TELAVOX_SECRET, TIMELINE_PAGE_SIZE, blockerText, readCapped, sourceBlockers, type SyncSettings } from "@/lib/communication-sync";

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

export type TimelineCursor = { occurredAt: string; id: string };
export type TimelinePage = { items: TimelineItem[]; nextCursor: TimelineCursor | null };
const timelineInput = z.object({
  customerId: z.string().uuid(),
  cursor: z.object({ occurredAt: z.string().datetime({ offset: true }), id: z.string().uuid() }).nullable().optional(),
  kind: z.enum(["all", "mail", "call", "missed", "recording"]).optional(),
  direction: z.enum(["all", "inbound", "outbound"]).optional(),
});

/**
 * Admin-only: the automatically linked mail and calls of one customer, one page at a time (newest first, continued
 * from the last row shown), filtered in the database. Never returns a body, an attachment or a recording reference.
 */
export const listCommunicationTimeline = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => timelineInput.parse(d))
  .handler(async ({ data, context }): Promise<TimelinePage> => {
    await assertAdmin(context);
    let q = context.supabase.from("customer_communication_events")
      .select("id,source_id,kind,direction,status,occurred_at,subject,web_link,has_attachments,counterpart,duration_seconds,recording_state,provider_removed_at")
      .eq("customer_id", data.customerId);
    if (data.kind === "mail" || data.kind === "call") q = q.eq("kind", data.kind);
    if (data.kind === "missed") q = q.eq("status", "missed");
    if (data.kind === "recording") q = q.neq("recording_state", "none");
    if (data.direction === "inbound" || data.direction === "outbound") q = q.eq("direction", data.direction);
    // Continue strictly after the last row of the previous page: older, or the same moment with a later id.
    if (data.cursor) q = q.or(`occurred_at.lt.${data.cursor.occurredAt},and(occurred_at.eq.${data.cursor.occurredAt},id.gt.${data.cursor.id})`);
    const { data: rows, error } = await q.order("occurred_at", { ascending: false }).order("id").limit(TIMELINE_PAGE_SIZE + 1);
    if (error) throw new Error("De tijdlijn kon niet geladen worden.");
    const all = (rows ?? []) as Any[];
    const page = all.slice(0, TIMELINE_PAGE_SIZE);
    const { data: sources } = await context.supabase.from("communication_sources").select("id,account");
    const account = new Map<string, string>(((sources ?? []) as { id: string; account: string }[]).map((s) => [s.id, s.account]));
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id, kind: r.kind, direction: r.direction, status: r.status, occurredAt: r.occurred_at, subject: r.subject, webLink: r.web_link,
        hasAttachments: r.has_attachments === true, counterpart: r.counterpart, durationSeconds: r.duration_seconds, recordingState: r.recording_state,
        removedAtProvider: r.provider_removed_at !== null, account: account.get(r.source_id) ?? null,
      })),
      nextCursor: all.length > TIMELINE_PAGE_SIZE && last ? { occurredAt: last.occurred_at, id: last.id } : null,
    };
  });

export type SourceHealth = {
  id: string; provider: "outlook" | "telavox"; account: string; folder: string; verified: boolean; lastSuccessAt: string | null; lastAttemptAt: string | null;
  errorCode: string | null; errorText: string | null; failures: number; nextAttemptAt: string | null; alert: boolean;
  seen: number; linked: number; skipped: number; duplicates: number; backfillFrom: string | null; backfillDone: boolean; blockers: string[];
};
export type CommunicationStatus = {
  enabled: boolean; mailAllowlist: string[]; ownMailboxes: string[]; retentionDays: number | null; recordingPolicyConfirmed: boolean;
  telavoxLineLabel: string | null; telavoxLine: string | null; telavoxSecretSet: boolean; telavoxAvailable: boolean; sources: SourceHealth[];
  /** Active trusted contact mappings: without one, nothing can be linked. */
  trustedContacts: number;
};

/** Admin-only: policy and the health of every source. No cursor, key or token leaves the server. */
export const communicationSyncStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<CommunicationStatus> => {
    await assertAdmin(context);
    const { data: s } = await context.supabase.from("communication_sync_settings").select("sync_enabled,mail_allowlist,retention_days,telavox_line_label,telavox_line_e164,telavox_line_confirmed_at,recording_policy_confirmed_at").maybeSingle();
    const { data: rows, error } = await context.supabase.from("communication_sources")
      .select("id,provider,account,folder,verified_at,identity_verified_at,last_attempt_at,last_success_at,last_error_code,consecutive_failures,next_attempt_at,alert_code,alert_seen_at,seen_count,linked_count,skipped_count,duplicate_count,backfill_from,backfill_done_at").order("provider").order("account").order("folder");
    if (error) throw new Error("De status kon niet geladen worden.");
    const { resolveTenantId, isHomeTenant } = await import("@/lib/tenant.server");
    const { tenantSender } = await import("@/lib/tenant-mailbox.server");
    const tenantId = await resolveTenantId({ userId: context.userId });
    const own: string[] = [];
    for (const purpose of ["general", "appointment", "invoice"] as const) {
      try { const a = (await tenantSender(tenantId, purpose)).address.toLowerCase(); if (!own.includes(a)) own.push(a); } catch { /* not filled in yet */ }
    }
    const telavoxSecretSet = Boolean(process.env[TELAVOX_SECRET]);
    const { count: trusted } = await context.supabase.from("customer_contact_mappings").select("id", { count: "exact", head: true }).is("valid_until", null);
    const settings = (s ?? null) as (SyncSettings & { telavox_line_label: string | null }) | null;
    return {
      enabled: settings?.sync_enabled === true, mailAllowlist: settings?.mail_allowlist ?? [], ownMailboxes: own, retentionDays: settings?.retention_days ?? null,
      recordingPolicyConfirmed: Boolean(settings?.recording_policy_confirmed_at), telavoxLineLabel: settings?.telavox_line_label ?? null, telavoxLine: settings?.telavox_line_e164 ?? null,
      telavoxSecretSet, telavoxAvailable: await isHomeTenant(tenantId), trustedContacts: trusted ?? 0,
      sources: ((rows ?? []) as Any[]).map((r) => ({
        id: r.id, provider: r.provider, account: r.account, folder: r.folder, verified: r.verified_at !== null, lastSuccessAt: r.last_success_at, lastAttemptAt: r.last_attempt_at,
        errorCode: r.last_error_code, errorText: r.last_error_code ? blockerText(r.last_error_code) : null, failures: r.consecutive_failures, nextAttemptAt: r.next_attempt_at,
        alert: r.alert_code !== null && r.alert_seen_at === null, seen: Number(r.seen_count), linked: Number(r.linked_count), skipped: Number(r.skipped_count), duplicates: Number(r.duplicate_count),
        backfillFrom: r.backfill_from, backfillDone: r.backfill_done_at !== null,
        blockers: sourceBlockers(settings, { provider: r.provider, account: r.account, verified_at: r.verified_at, identity_verified_at: r.identity_verified_at }, { telavoxToken: telavoxSecretSet }),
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
 * Admin-only: tests each allowed source for real (mailbox identity and folder access; for Telavox the line the key
 * belongs to, as stated by Telavox) and only then records it as verified. Reads no message, call or recording.
 * Does not switch automatic linking on.
 */
export const verifyCommunicationSources = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<VerifyResult[]> => {
    await assertAdmin(context);
    const { resolveTenantId, adminDbForUser, isHomeTenant } = await import("@/lib/tenant.server");
    const { tenantMailboxes, requestWithRetry } = await import("@/lib/communication-sync.server");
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
      if (!(await isHomeTenant(tenantId))) out.push({ provider: "telavox", account: line, ok: false, reason: blockerText("home_only") });
      else {
        // No call history is requested here: a working key says nothing about whose line it is. Only an identity
        // statement from Telavox itself, equal to the permitted line, verifies the source.
        const { telavoxGate } = await import("@/lib/communication-telavox.server");
        const gate = await telavoxGate({ line: s.telavox_line_confirmed_at ? line : null });
        if (!gate.ok) out.push({ provider: "telavox", account: line, ok: false, reason: blockerText(gate.code) });
        else {
          const { error } = await admin.rpc("communication_source_verify", { p_tenant: tenantId, p_provider: "telavox", p_account: line, p_folder: "calls", p_by: context.userId, p_identity_e164: gate.identity.e164, p_identity_method: gate.identity.method, p_fingerprint: gate.fingerprint });
          out.push({ provider: "telavox", account: line, ok: !error, reason: error ? "De bron kon niet worden vastgelegd." : null });
        }
      }
    }
    return out;
  });

const DENIED: Record<string, string> = {
  not_admin: "Geen toegang tot opnames.", not_found: "Gesprek niet gevonden.", no_recording: "Bij dit gesprek hoort geen opname.",
  unavailable: "Deze opname is niet meer beschikbaar bij Telavox.", policy_unconfirmed: "Het opnamebeleid is nog niet bevestigd.",
  expired: "De bewaartermijn van dit gesprek is verstreken.", source_blocked: "Telavox is niet (meer) gecontroleerd; opnames blijven dicht.",
};
const OPEN_FAILED = "De opname kon niet worden geopend.";

/**
 * Admin-only: plays an existing business recording straight from Telavox. The decision is made twice, independently:
 * here (admin, own company, event, source, retention and policy, all read as the signed-in user) and in the database
 * function that alone can return the recording reference and that logs every attempt. Telavox is reached only after
 * it proved the key belongs to the permitted line. The audio is passed through once, capped, never cached or stored.
 */
export const playCommunicationRecording = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ eventId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<{ mimeType: string; base64: string }> => {
    setResponseHeader("Cache-Control", "no-store, private");
    setResponseHeader("Pragma", "no-cache");
    setResponseHeader("X-Content-Type-Options", "nosniff");
    const { data: isAdmin } = await context.supabase.rpc("has_role", { _user_id: context.userId, _role: "admin" });
    const { adminDbForUser, isHomeUser } = await import("@/lib/tenant.server");
    // The database decision runs for every caller, so a refused attempt is logged too. The reference stays in this function.
    let admin: Awaited<ReturnType<typeof adminDbForUser>>;
    try { admin = await adminDbForUser(context.userId); } catch { throw new Error(DENIED["not_admin"]); }
    const { data: rows, error } = await admin.rpc("communication_recording_access", { p_event: data.eventId, p_actor: context.userId });
    const decision = (Array.isArray(rows) ? rows[0] : rows) as { allowed: boolean; reason: string | null; recording_ref: string | null; line: string | null; source_id: string | null } | null;
    if (isAdmin !== true) throw new Error(DENIED["not_admin"]);
    if (error || !decision) throw new Error(OPEN_FAILED);
    if (!decision.allowed || !decision.recording_ref || !decision.line || !decision.source_id) throw new Error(DENIED[decision.reason ?? ""] ?? OPEN_FAILED);
    const outcome = async (kind: "recording_denied" | "recording_unavailable" | "recording_failed", detail: string) => {
      const { error: e } = await admin.rpc("communication_recording_outcome", { p_event: data.eventId, p_actor: context.userId, p_outcome: kind, p_detail: detail });
      if (e) console.error("communicatie: uitkomst van opname niet vastgelegd");
    };
    // Independent check as the signed-in user: row-level security must show this admin the event, its verified source and the policy.
    const [{ data: event }, { data: settings }] = await Promise.all([
      context.supabase.from("customer_communication_events").select("id,source_id,kind,recording_state,provider_removed_at,expires_at").eq("id", data.eventId).maybeSingle(),
      context.supabase.from("communication_sync_settings").select("recording_policy_confirmed_at,telavox_line_e164,telavox_line_confirmed_at").maybeSingle(),
    ]);
    const { data: source } = event ? await context.supabase.from("communication_sources").select("id,provider,account,verified_at,identity_verified_at").eq("id", event.source_id).maybeSingle() : { data: null };
    const visible = event && source && settings && event.kind === "call" && event.recording_state === "available" && event.provider_removed_at === null
      && Date.parse(event.expires_at) > Date.now() && settings.recording_policy_confirmed_at && settings.telavox_line_confirmed_at
      && source.id === decision.source_id && source.provider === "telavox" && source.verified_at && source.identity_verified_at
      && source.account === settings.telavox_line_e164 && source.account === decision.line;
    if (!visible) { await outcome("recording_denied", "server_check"); throw new Error(OPEN_FAILED); }
    if (!(await isHomeUser(context.userId))) { await outcome("recording_denied", "home_only"); throw new Error("Telavox is voor dit bedrijf niet gekoppeld."); }
    const { data: stored } = await admin.from("communication_sources").select("identity_e164,credential_fingerprint").eq("id", decision.source_id).maybeSingle();
    const { telavoxGate } = await import("@/lib/communication-telavox.server");
    const gate = await telavoxGate({ line: decision.line, stored: stored ?? null });
    if (!gate.ok) {
      if (gate.revoke) await admin.rpc("communication_source_unverify", { p_source: decision.source_id, p_code: gate.code });
      await outcome("recording_denied", gate.code);
      throw new Error(blockerText(gate.code));
    }
    const { requestWithRetry } = await import("@/lib/communication-sync.server");
    // Documented CAPI download, scoped by Telavox to the recordings the key's own user may hear.
    const res = await requestWithRetry(() => gate.fetch(`/v1/extensions/users/calls/recordings/${encodeURIComponent(decision.recording_ref as string)}`)).catch(() => null);
    if (res && [403, 404, 410].includes(res.status)) { await res.body?.cancel().catch(() => undefined); await outcome("recording_unavailable", `http_${res.status}`); throw new Error(DENIED["unavailable"]); }
    if (!res?.ok) { await res?.body?.cancel().catch(() => undefined); await outcome("recording_failed", res ? `http_${res.status}` : "network"); throw new Error("Telavox gaf de opname nu niet vrij. Probeer het later opnieuw."); }
    const mimeType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    if (!RECORDING_MIME_TYPES.includes(mimeType)) { await res.body?.cancel().catch(() => undefined); await outcome("recording_failed", "mime"); throw new Error("Telavox gaf geen audiobestand terug."); }
    const bytes = await readCapped(res, MAX_RECORDING_BYTES);
    if (bytes === "too_large") { await outcome("recording_failed", "too_large"); throw new Error("Deze opname is te groot om hier af te spelen."); }
    if (bytes === "empty") { await outcome("recording_failed", "empty"); throw new Error("Telavox gaf een lege opname terug."); }
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { mimeType, base64: btoa(binary) };
  });

export type TrustedContact = {
  kind: "email" | "phone"; value: string; onRecord: boolean; blocked: "shared" | "ambiguous" | null;
  mappingId: string | null; provenance: string | null; evidence: string | null; validFrom: string | null; validUntil: string | null; endedReason: string | null;
};
const CONTACT_COLUMNS = "id,name,phone,email,billing_email,contacts,customer_category,syndicus_id,syndicus_company,syndicus,syndicus_phone,syndicus_email,syndicus_billing_email";
const CONTACT_ERRORS: Record<string, string> = {
  CONTACT_NOT_ON_RECORD: "Dit gegeven staat niet (meer) op de klantfiche.",
  CONTACT_CONFLICT: "Dit gegeven hoort ook bij een andere klant en kan daarom niet automatisch gekoppeld worden.",
};
const contactError = (error: { message?: string } | null, fallback: string) => {
  const code = Object.keys(CONTACT_ERRORS).find((c) => String(error?.message ?? "").includes(c));
  return code ? CONTACT_ERRORS[code]! : fallback;
};

async function contactOptions(ctx: Ctx, customerId: string) {
  const { confirmableContacts } = await import("@/lib/communication-match");
  const customers: Any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await ctx.supabase.from("customers").select(CONTACT_COLUMNS).order("id").range(from, from + 999);
    if (error) throw new Error("De klantgegevens konden niet geladen worden.");
    customers.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  const customer = customers.find((c) => c.id === customerId);
  if (!customer) throw new Error("Klant niet gevonden.");
  const { data: dir } = await ctx.supabase.from("syndici").select("phone,email,billing_email");
  const directory = (dir ?? []) as { phone: string | null; email: string | null; billing_email: string | null }[];
  return confirmableContacts(customer, customers, { emails: directory.flatMap((d) => [d.email, d.billing_email]), phones: directory.map((d) => d.phone) });
}

/** Admin-only: the contact details of one customer and whether each is a trusted link for automatic matching. */
export const listTrustedContacts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ customerId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }): Promise<TrustedContact[]> => {
    await assertAdmin(context);
    const options = await contactOptions(context, data.customerId);
    const { data: rows, error } = await context.supabase.from("customer_contact_mappings").select("id,kind,value,provenance,evidence,valid_from,valid_until,ended_reason").eq("customer_id", data.customerId).order("valid_from", { ascending: false }).order("id").limit(200);
    if (error) throw new Error("De vertrouwde contactgegevens konden niet geladen worden.");
    const mappings = (rows ?? []) as Any[];
    const out: TrustedContact[] = options.map((o) => {
      const m = mappings.find((x) => x.kind === o.kind && x.value === o.value && x.valid_until === null);
      return { kind: o.kind, value: o.value, onRecord: true, blocked: o.blocked, mappingId: m?.id ?? null, provenance: m?.provenance ?? null, evidence: m?.evidence ?? null, validFrom: m?.valid_from ?? null, validUntil: null, endedReason: null };
    });
    for (const m of mappings) if (m.valid_until !== null) out.push({ kind: m.kind, value: m.value, onRecord: false, blocked: null, mappingId: m.id, provenance: m.provenance, evidence: m.evidence, validFrom: m.valid_from, validUntil: m.valid_until, endedReason: m.ended_reason });
    return out;
  });

/** Admin-only: confirm one address or number of one customer as trusted, from now on. Only what is on that customer's record, unique and not shared. */
export const confirmTrustedContact = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ customerId: z.string().uuid(), kind: z.enum(["email", "phone"]), value: z.string().trim().min(3).max(320) }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const option = (await contactOptions(context, data.customerId)).find((o) => o.kind === data.kind && o.value === data.value);
    if (!option) throw new Error(CONTACT_ERRORS["CONTACT_NOT_ON_RECORD"]);
    if (option.blocked) throw new Error(option.blocked === "shared" ? "Dit gegeven is van een syndicus of wordt gedeeld en kan niet aan één klant gekoppeld worden." : CONTACT_ERRORS["CONTACT_CONFLICT"]);
    const { adminDbForUser, resolveTenantId } = await import("@/lib/tenant.server");
    const admin = await adminDbForUser(context.userId);
    const { error } = await admin.rpc("communication_contact_map", { p_tenant: await resolveTenantId({ userId: context.userId }), p_customer: data.customerId, p_kind: data.kind, p_value: option.value, p_by: context.userId });
    if (error) throw new Error(contactError(error, "Het contactgegeven kon niet worden bevestigd."));
    return { ok: true as const };
  });

export const revokeTrustedContact = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ mappingId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    // Read as the signed-in admin first: a mapping of another company is simply not there.
    const { data: own } = await context.supabase.from("customer_contact_mappings").select("id").eq("id", data.mappingId).maybeSingle();
    if (!own) throw new Error("Koppeling niet gevonden.");
    const { adminDbForUser } = await import("@/lib/tenant.server");
    const { error } = await (await adminDbForUser(context.userId)).rpc("communication_contact_revoke", { p_mapping: data.mappingId, p_by: context.userId });
    if (error) throw new Error("De koppeling kon niet worden ingetrokken.");
    return { ok: true as const };
  });

export type BulkContactPreview = { total: number; portal: number; invoice: number };

/** Admin-only: how many existing addresses have reliable evidence (customer portal sign-in, paid invoice sent to it). Counts only. */
export const previewBulkTrustedContacts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<BulkContactPreview> => {
    await assertAdmin(context);
    const { adminDbForUser, resolveTenantId } = await import("@/lib/tenant.server");
    const { data: rows, error } = await (await adminDbForUser(context.userId)).rpc("communication_contact_bulk_candidates", { p_tenant: await resolveTenantId({ userId: context.userId }) });
    if (error) throw new Error("Het overzicht kon niet geladen worden.");
    const list = (rows ?? []) as { provenance: string }[];
    return { total: list.length, portal: list.filter((r) => r.provenance === "portal_login").length, invoice: list.filter((r) => r.provenance === "paid_invoice_delivery").length };
  });

/** Admin-only, one explicit action: confirm every address that has such evidence, each from the date of its evidence. */
export const confirmBulkTrustedContacts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ confirm: z.literal(true) }).parse(d))
  .handler(async ({ context }): Promise<{ confirmed: number }> => {
    await assertAdmin(context);
    const { adminDbForUser, resolveTenantId } = await import("@/lib/tenant.server");
    const { data: n, error } = await (await adminDbForUser(context.userId)).rpc("communication_contact_bulk_confirm", { p_tenant: await resolveTenantId({ userId: context.userId }), p_by: context.userId });
    if (error) throw new Error("De adressen konden niet worden bevestigd.");
    return { confirmed: Number(n ?? 0) };
  });
