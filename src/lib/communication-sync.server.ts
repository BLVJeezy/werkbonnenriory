import {
  GRAPH_PREFER, MAIL_FOLDERS, MAX_PAGES_PER_RUN, REQUEST_ATTEMPTS, TELAVOX_CALL_TYPES, TELAVOX_MAX_PAGES, TELAVOX_PAGE_SIZE, TELAVOX_SECRET,
  backoffMs, graphPathFromLink, initialDeltaPath, internalMatcher, isCursorFor, isDue, parseGraphMessage, parseTelavoxCall, retryAfterSeconds, retryable,
  sourceBlockers, telavoxWindow, windowStart,
  type GraphMessage, type MailFolder, type SyncSettings, type SyncSource, type TelavoxCallRecord,
} from "./communication-sync";
import { buildEmailIndex, buildMappingIndex, matchCall, matchMail, type ContactMapping, type EmailIndex, type MappingIndex, type MatchCustomer } from "./communication-match";
import type { MailboxPurpose } from "./mail-senders";

/**
 * Automatic linking of business mail and calls to customers. Runs only from the scheduled entry point and only for
 * sources that passed every check; nothing here reads a mail body, an attachment, audio or a transcript.
 */
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Db = { from: (table: Any) => Any; rpc: (...args: Any[]) => Any };

export type EventRow = { customer_id: string; kind: "mail" | "call"; direction: "inbound" | "outbound"; status: string; occurred_at: string; provider_id: string; mapping_id: string; dedupe_key?: string | null; subject?: string | null; web_link?: string | null; has_attachments?: boolean; counterpart: string; match_source: string; duration_seconds?: number | null; recording_ref?: string | null };
export type CommitInput = { events: EventRow[]; removed: string[]; cursor: string | null; seen: number; skipped: number; backfillDone: boolean };
export type SyncStore = {
  commit(sourceId: string, input: CommitInput): Promise<{ inserted: number; duplicates: number; rejected: number }>;
  fail(sourceId: string, code: string, resetCursor?: boolean): Promise<void>;
  /** Withdraws the verification of a source whose proof no longer holds; the timeline stays. */
  unverify(sourceId: string, code: string): Promise<void>;
};
export type SyncDeps = { now: () => Date; sleep: (ms: number) => Promise<void>; random?: () => number };
export type SourceResult = { sourceId: string; ok: boolean; code?: string; seen: number; linked: number; skipped: number; duplicates: number; pages: number };

const defaultDeps: SyncDeps = { now: () => new Date(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

export function dbStore(db: Db): SyncStore {
  return {
    async commit(sourceId, i) {
      const { data, error } = await db.rpc("communication_sync_commit", { p_source: sourceId, p_events: i.events, p_removed: i.removed, p_cursor: i.cursor, p_seen: i.seen, p_skipped: i.skipped, p_backfill_done: i.backfillDone });
      if (error) throw new Error(/SYNC_BLOCKED/.test(String(error.message)) ? "blocked" : "store_failed");
      return { inserted: Number(data?.inserted ?? 0), duplicates: Number(data?.duplicates ?? 0), rejected: Number(data?.rejected ?? 0) };
    },
    async fail(sourceId, code, resetCursor = false) {
      const { error } = await db.rpc("communication_sync_fail", { p_source: sourceId, p_code: code, p_reset_cursor: resetCursor });
      if (error) console.error("communicatie: fout vastleggen mislukt", sourceId);
    },
    async unverify(sourceId, code) {
      const { error } = await db.rpc("communication_source_unverify", { p_source: sourceId, p_code: code });
      if (error) throw new Error("store_failed");
    },
  };
}

/** Retries 429 and 5xx with backoff and jitter; a network error counts as a retryable failure. Never retries other 4xx. */
export async function requestWithRetry(call: () => Promise<Response>, deps: SyncDeps = defaultDeps, attempts = REQUEST_ATTEMPTS): Promise<Response> {
  let last: Response | null = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      last = await call();
      if (!retryable(last.status)) return last;
    } catch { last = null; }
    if (attempt < attempts - 1) await deps.sleep(backoffMs(attempt, last ? retryAfterSeconds(last) : null, deps.random));
  }
  if (!last) throw new Error("network");
  return last;
}

const errorCode = (e: unknown) => {
  const m = e instanceof Error ? e.message : "";
  return /^(network|cursor_invalid|blocked|store_failed|bad_response)$/.test(m) ? m : "unexpected";
};

export type MailContext = { index: EmailIndex; mappings: MappingIndex; isInternal: (email: string) => boolean };

/**
 * One Outlook folder through Microsoft Graph delta. Each page is stored together with the cursor of the next page in
 * one transaction, so the cursor only ever moves past messages that were kept; a failure leaves cursor and history alone.
 */
export async function syncOutlookFolder(source: SyncSource, ctx: MailContext, fetchGraph: (path: string) => Promise<Response>, store: SyncStore, deps: SyncDeps = defaultDeps): Promise<SourceResult> {
  const folder = source.folder as MailFolder;
  const result: SourceResult = { sourceId: source.id, ok: false, seen: 0, linked: 0, skipped: 0, duplicates: 0, pages: 0 };
  const fail = async (code: string, reset = false) => { await store.fail(source.id, code, reset); return { ...result, code }; };
  try {
    let path = isCursorFor(source.cursor, folder) ? source.cursor : initialDeltaPath(folder, windowStart(source, deps.now()));
    for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
      const res = await requestWithRetry(() => fetchGraph(path), deps);
      if (res.status === 410) return fail("cursor_reset", true);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { type?: string; error?: { code?: string } } | null;
        if (res.status === 401 && typeof body?.type === "string" && body.type.startsWith("credential_")) return fail("reconnect_required");
        if (/syncstate(notfound|invalid)|resyncrequired/i.test(String(body?.error?.code ?? ""))) return fail("cursor_reset", true);
        return fail(`http_${res.status}`);
      }
      const body = (await res.json().catch(() => null)) as { value?: GraphMessage[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string } | null;
      if (!body || !Array.isArray(body.value)) return fail("bad_response");
      const next = body["@odata.nextLink"], done = body["@odata.deltaLink"];
      if (!next && !done) return fail("bad_response");
      const cursor = graphPathFromLink(next ?? done, folder);
      const events: EventRow[] = [], removed: string[] = [];
      let skipped = 0;
      for (const msg of body.value) {
        const parsed = parseGraphMessage(msg, folder, ctx.isInternal);
        if (parsed.type === "removed") { removed.push(parsed.providerId); continue; }
        if (parsed.type === "skip") { skipped++; continue; }
        const c = parsed.candidate;
        const match = matchMail(c.counterparts, ctx.index, ctx.mappings, c.occurredAt);
        if (match.status !== "matched") { skipped++; continue; }
        events.push({ customer_id: match.customerId, kind: "mail", direction: c.direction, status: c.status, occurred_at: c.occurredAt.toISOString(), provider_id: c.providerId, mapping_id: match.mappingId, dedupe_key: c.dedupeKey, subject: c.subject, web_link: c.webLink, has_attachments: c.hasAttachments, counterpart: match.counterpart, match_source: match.source });
      }
      const saved = await store.commit(source.id, { events, removed, cursor, seen: body.value.length, skipped, backfillDone: Boolean(done) });
      result.pages++; result.seen += body.value.length; result.skipped += skipped + saved.rejected; result.linked += saved.inserted; result.duplicates += saved.duplicates;
      if (done) break;
      path = cursor;
    }
    return { ...result, ok: true };
  } catch (e) { return fail(errorCode(e)); }
}

export type CallContext = { customers: MatchCustomer[]; syndicusPhones: (string | null)[]; mappings: MappingIndex; ownLines: ReadonlySet<string>; recordingsAllowed: boolean };

/**
 * The call history of the one confirmed business line, read with documented CAPI endpoints only
 * (GET /v1/extensions/users/me/calls/history). Recording keys are kept as a reference; audio is never fetched here.
 * `fetchTelavox` must come from `telavoxGate`, which proves the line before it hands out any access.
 */
export async function syncTelavoxCalls(source: SyncSource, ctx: CallContext, fetchTelavox: (path: string) => Promise<Response>, store: SyncStore, deps: SyncDeps = defaultDeps): Promise<SourceResult> {
  const result: SourceResult = { sourceId: source.id, ok: false, seen: 0, linked: 0, skipped: 0, duplicates: 0, pages: 0 };
  const fail = async (code: string) => { await store.fail(source.id, code); return { ...result, code }; };
  try {
    const now = deps.now();
    const w = telavoxWindow(source.cursor, windowStart(source, now), now);
    const events = new Map<string, EventRow>();
    let seen = 0, skipped = 0;
    for (const callType of TELAVOX_CALL_TYPES) {
      for (let page = 0; ; page++) {
        if (result.pages >= TELAVOX_MAX_PAGES) return fail("window_too_large");
        const path = `/v1/extensions/users/me/calls/history?callType=${callType}&fromDate=${w.fromDate}&toDate=${w.toDate}&paginateBy=${TELAVOX_PAGE_SIZE},${page}`;
        const res = await requestWithRetry(() => fetchTelavox(path), deps);
        if (!res.ok) return fail(`http_${res.status}`);
        const list = (await res.json().catch(() => null)) as TelavoxCallRecord[] | null;
        if (!Array.isArray(list)) return fail("bad_response");
        result.pages++;
        for (const rec of list) {
          seen++;
          const parsed = parseTelavoxCall(rec, callType);
          if (parsed.type === "skip") { skipped++; continue; }
          const c = parsed.candidate;
          if (events.has(c.providerId)) continue;
          const match = matchCall({ direction: c.direction, phone: c.phone, occurredAt: c.occurredAt }, ctx.customers, ctx.syndicusPhones, ctx.mappings, ctx.ownLines);
          if (match.status !== "matched") { skipped++; continue; }
          events.set(c.providerId, { customer_id: match.customerId, kind: "call", direction: c.direction, status: c.status, occurred_at: c.occurredAt.toISOString(), provider_id: c.providerId, mapping_id: match.mappingId, counterpart: match.counterpart, match_source: match.source, duration_seconds: c.durationSeconds, recording_ref: ctx.recordingsAllowed ? c.recordingRef : null });
        }
        if (list.length < TELAVOX_PAGE_SIZE) break;
      }
    }
    const saved = await store.commit(source.id, { events: [...events.values()], removed: [], cursor: w.nextCursor, seen, skipped, backfillDone: w.caughtUp });
    return { ...result, ok: true, seen, skipped: skipped + saved.rejected, linked: saved.inserted, duplicates: saved.duplicates };
  } catch (e) { return fail(errorCode(e)); }
}

const GATEWAY = "https://connector-gateway.lovable.dev";
const MAIL_CONNECTION: Record<MailboxPurpose, { connector: string; scopes: () => Promise<string[]> }> = {
  appointment: { connector: "microsoft_outlook", scopes: async () => (await import("./outlook-scopes")).OUTLOOK_SCOPES },
  general: { connector: "microsoft_outlook_werkbon", scopes: async () => (await import("./outlook-scopes")).WERKBON_MAIL_SCOPES },
  invoice: { connector: "microsoft_outlook_invoice", scopes: async () => (await import("./outlook-scopes")).WERKBON_MAIL_SCOPES },
};
const PURPOSES: MailboxPurpose[] = ["general", "appointment", "invoice"];

export type MailboxAccess = { address: string; purpose: MailboxPurpose; fetchGraph: (path: string) => Promise<Response> } | { address: string | null; purpose: MailboxPurpose; blocked: string };

/**
 * The company's own business mailboxes only (general, appointments, invoices), each through the read access one of
 * its own admins already granted, and only after Outlook confirms the signed-in mailbox is exactly that address.
 */
export async function tenantMailboxes(tenantId: string): Promise<MailboxAccess[]> {
  const { tenantSender } = await import("./tenant-mailbox.server");
  const { tenantAdmins } = await import("./tenant.server");
  const { getConnectionKeyForUser } = await import("./appUserConnections.server");
  const { callAsAppUser, appUserReconnectRequired } = await import("@/integrations/lovable/appUserConnector");
  const admins = await tenantAdmins({ tenantId });
  const out: MailboxAccess[] = [];
  const done = new Set<string>();
  for (const purpose of PURPOSES) {
    let address: string;
    try { address = (await tenantSender(tenantId, purpose)).address.trim().toLowerCase(); } catch { out.push({ address: null, purpose, blocked: "not_connected" }); continue; }
    if (done.has(address)) continue;
    const { connector, scopes } = MAIL_CONNECTION[purpose];
    let key: string | null = null;
    for (const a of admins) { key = await getConnectionKeyForUser(a.user_id, connector); if (key) break; }
    if (!key) { out.push({ address, purpose, blocked: "not_connected" }); continue; }
    const connectionAPIKey = key, requiredScopes = await scopes();
    const call = (path: string, headers?: Record<string, string>) => callAsAppUser({ gatewayBaseUrl: GATEWAY, connectionAPIKey, connectorId: "microsoft_outlook", path, requiredScopes, ...(headers ? { init: { headers } } : {}) });
    const profile = await call("/me?$select=mail,userPrincipalName");
    if (await appUserReconnectRequired(profile)) { out.push({ address, purpose, blocked: "reconnect_required" }); continue; }
    if (!profile.ok) { out.push({ address, purpose, blocked: `http_${profile.status}` }); continue; }
    const me = (await profile.json().catch(() => ({}))) as { mail?: string | null; userPrincipalName?: string | null };
    if ((me.mail || me.userPrincipalName || "").trim().toLowerCase() !== address) { out.push({ address, purpose, blocked: "mailbox_mismatch" }); continue; }
    done.add(address);
    out.push({ address, purpose, fetchGraph: (path) => call(path, { Prefer: GRAPH_PREFER }) });
  }
  return out;
}

const CUSTOMER_COLUMNS = "id,name,phone,email,billing_email,contacts,customer_category,syndicus_id,syndicus_company,syndicus,syndicus_phone,syndicus_email,syndicus_billing_email";

async function loadCustomers(db: Db): Promise<MatchCustomer[]> {
  const rows: MatchCustomer[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("customers").select(CUSTOMER_COLUMNS).order("id").range(from, from + 999);
    if (error) throw new Error("store_failed");
    rows.push(...((data ?? []) as MatchCustomer[]));
    if ((data ?? []).length < 1000) return rows;
  }
}

/** Every trusted contact mapping of the company, closed ones included: a closed mapping still covers its own period. */
export async function loadMappings(db: Db): Promise<ContactMapping[]> {
  const rows: ContactMapping[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("customer_contact_mappings").select("id,customer_id,kind,value,provenance,valid_from,valid_until").order("id").range(from, from + 999);
    if (error) throw new Error("store_failed");
    rows.push(...((data ?? []) as ContactMapping[]));
    if ((data ?? []).length < 1000) return rows;
  }
}

export type TenantSyncSummary = { tenantId: string; ran: number; ok: number; failed: number; blocked: number; linked: number; purged: number };

/** One company. `db` is already limited to that company. Does nothing unless automatic linking is switched on. */
export async function runCommunicationSync(db: Db, tenantId: string, deps: SyncDeps = defaultDeps): Promise<TenantSyncSummary> {
  const summary: TenantSyncSummary = { tenantId, ran: 0, ok: 0, failed: 0, blocked: 0, linked: 0, purged: 0 };
  const { data: settings } = await db.from("communication_sync_settings").select("sync_enabled,mail_allowlist,retention_days,telavox_line_e164,telavox_line_confirmed_at,recording_policy_confirmed_at").maybeSingle();
  const s = (settings ?? null) as SyncSettings | null;
  if (s?.retention_days != null) {
    const { data: purged } = await db.rpc("communication_retention_purge", { p_tenant: tenantId });
    summary.purged = Number(purged ?? 0);
  }
  if (!s?.sync_enabled) return summary;
  const { data: sourceRows, error } = await db.from("communication_sources").select("id,provider,account,folder,verified_at,identity_e164,identity_verified_at,credential_fingerprint,cursor,last_success_at,next_attempt_at,backfill_from,backfill_done_at").order("id");
  if (error) throw new Error("Bronnen lezen mislukt");
  const sources = ((sourceRows ?? []) as SyncSource[]).filter((src) => {
    if (sourceBlockers(s, src, { telavoxToken: Boolean(process.env[TELAVOX_SECRET]) }).length) { summary.blocked++; return false; }
    return isDue(src, deps.now());
  });
  if (sources.length === 0) return summary;
  const store = dbStore(db);
  const customers = await loadCustomers(db);
  const mappings = buildMappingIndex(await loadMappings(db));
  // Without one trusted contact there is nothing that may be linked, so no provider is asked anything.
  if (mappings.size === 0) { summary.blocked += sources.length; return summary; }
  const { data: directory } = await db.from("syndici").select("phone,email,billing_email");
  const dir = (directory ?? []) as { phone: string | null; email: string | null; billing_email: string | null }[];
  const record = (r: SourceResult) => { summary.ran++; summary.linked += r.linked; if (r.ok) summary.ok++; else summary.failed++; };

  const mailSources = sources.filter((src) => src.provider === "outlook" && (MAIL_FOLDERS as readonly string[]).includes(src.folder));
  if (mailSources.length) {
    const boxes = await tenantMailboxes(tenantId);
    const index = buildEmailIndex(customers, dir.flatMap((d) => [d.email, d.billing_email]));
    const isInternal = internalMatcher(boxes.map((b) => b.address ?? "").filter(Boolean));
    for (const src of mailSources) {
      const box = boxes.find((b) => b.address === src.account);
      if (!box || "blocked" in box) { await store.fail(src.id, box && "blocked" in box ? box.blocked : "not_connected"); summary.ran++; summary.failed++; continue; }
      record(await syncOutlookFolder(src, { index, mappings, isInternal }, box.fetchGraph, store, deps));
    }
  }
  const callSources = sources.filter((src) => src.provider === "telavox");
  if (callSources.length) {
    const { isHomeTenant } = await import("./tenant.server");
    const { telavoxGate } = await import("./communication-telavox.server");
    const home = await isHomeTenant(tenantId);
    for (const src of callSources) {
      // The Telavox key is one server-level key of the first company; it never serves another company.
      if (!home) { await store.fail(src.id, "home_only"); summary.ran++; summary.failed++; continue; }
      // Before any call history is asked for: Telavox itself must state that this key belongs to the permitted line.
      const gate = await telavoxGate({ line: s.telavox_line_e164, stored: src });
      if (!gate.ok) {
        if (gate.revoke) await store.unverify(src.id, gate.code); else await store.fail(src.id, gate.code);
        summary.ran++; summary.failed++; continue;
      }
      record(await syncTelavoxCalls(src, { customers, syndicusPhones: dir.map((d) => d.phone), mappings, ownLines: new Set([src.account]), recordingsAllowed: Boolean(s.recording_policy_confirmed_at) }, gate.fetch, store, deps));
    }
  }
  return summary;
}
