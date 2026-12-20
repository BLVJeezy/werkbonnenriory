/**
 * Pure rules for the automatic communication sync (Outlook folder delta, Telavox CAPI call history).
 * No network and no database here, so every rule is testable; the server module only wires these together.
 */
export const MAIL_FOLDERS = ["inbox", "sentitems"] as const;
export type MailFolder = (typeof MAIL_FOLDERS)[number];
export const MAIL_PAGE_SIZE = 50;
export const MAX_PAGES_PER_RUN = 20;
export const OVERLAP_MS = 15 * 60 * 1000;
export const TELAVOX_WINDOW_DAYS = 7;
export const TELAVOX_PAGE_SIZE = 100;
export const TELAVOX_MAX_PAGES = 50;
export const TELAVOX_HISTORY_MAX_DAYS = 120;
export const REQUEST_ATTEMPTS = 4;
export const MAX_RECORDING_BYTES = 20 * 1024 * 1024;
/** Host and base path exactly as the official CAPI specification states them (developer.telavox.com/api/spec/capi). */
export const TELAVOX_BASE_URL = "https://home.telavox.se/api/capi";
/** The only content type the documented recording download produces. */
export const RECORDING_MIME_TYPES: readonly string[] = ["audio/mpeg"];
export const TIMELINE_PAGE_SIZE = 50;
export const BACKFILL_MAX_DAYS = { outlook: 90, telavox: 120 } as const;
export const TELAVOX_SECRET = "TELAVOX_CAPI_TOKEN";

export const MAIL_SELECT = "id,internetMessageId,subject,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,webLink,hasAttachments,isDraft";
/** Sent with every delta request: ids that survive a move between folders, and a bounded page. */
export const GRAPH_PREFER = `IdType="ImmutableId", odata.maxpagesize=${MAIL_PAGE_SIZE}`;

export const retryable = (status: number) => status === 429 || status >= 500;

/** Exponential backoff with jitter; a Retry-After header is the minimum wait. */
export function backoffMs(attempt: number, retryAfterSeconds?: number | null, random: () => number = Math.random): number {
  const base = 1000 * 2 ** Math.max(0, attempt);
  const wait = base + Math.floor(random() * 500);
  const floor = retryAfterSeconds && retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 0;
  return Math.min(60_000, Math.max(wait, floor));
}

export function retryAfterSeconds(res: { headers: { get(name: string): string | null } }): number | null {
  const raw = res.headers.get("retry-after");
  const n = raw === null ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function initialDeltaPath(folder: MailFolder, since: Date): string {
  const iso = since.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `/me/mailFolders/${folder}/messages/delta?$select=${MAIL_SELECT}&$filter=${encodeURIComponent(`receivedDateTime ge ${iso}`)}`;
}

/**
 * Graph returns the next page and the final delta link as absolute URLs. Only a link to the delta of this very
 * folder is accepted and turned into a gateway path, so a cursor can never point the sync at another folder or host.
 */
const deltaFolder = (pathname: string): string | null => {
  let path: string;
  try { path = decodeURIComponent(pathname).toLowerCase(); } catch { return null; }
  // Graph writes the folder as /mailFolders/inbox or as /mailFolders('inbox'); both are the same folder.
  const m = /^\/me\/mailfolders(?:\/([a-z]+)|\('([a-z]+)'\))\/messages\/delta(?:\(\))?$/.exec(path);
  return m ? (m[1] ?? m[2] ?? null) : null;
};

export function graphPathFromLink(link: unknown, folder: MailFolder): string {
  if (typeof link !== "string") throw new Error("cursor_invalid");
  let url: URL;
  try { url = new URL(link); } catch { throw new Error("cursor_invalid"); }
  if (url.protocol !== "https:" || url.hostname !== "graph.microsoft.com" || !/^\/v1\.0\//i.test(url.pathname) || !url.search) throw new Error("cursor_invalid");
  const path = url.pathname.slice("/v1.0".length);
  if (deltaFolder(path) !== folder) throw new Error("cursor_invalid");
  return `${path}${url.search}`;
}

/** A stored cursor is reused only when it is a delta path of the same folder. */
export function isCursorFor(cursor: string | null | undefined, folder: MailFolder): cursor is string {
  if (typeof cursor !== "string") return false;
  const q = cursor.indexOf("?");
  return q > 0 && deltaFolder(cursor.slice(0, q)) === folder;
}

export function safeOutlookLink(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && /^outlook\.(office365|office|live)\.com$/.test(url.hostname) ? url.toString() : null;
  } catch { return null; }
}

type GraphAddress = { emailAddress?: { address?: string | null } | null } | null;
export type GraphMessage = {
  id?: string; internetMessageId?: string | null; "@removed"?: unknown; subject?: string | null; from?: GraphAddress; toRecipients?: GraphAddress[] | null; ccRecipients?: GraphAddress[] | null;
  receivedDateTime?: string | null; sentDateTime?: string | null; webLink?: string | null; hasAttachments?: boolean | null; isDraft?: boolean | null;
};

export type MailCandidate = { providerId: string; dedupeKey: string | null; occurredAt: Date; direction: "inbound" | "outbound"; status: "received" | "sent"; subject: string | null; webLink: string | null; hasAttachments: boolean; counterparts: string[] };
export type MailParse = { type: "removed"; providerId: string } | { type: "candidate"; candidate: MailCandidate } | { type: "skip"; reason: "no_stable_id" | "draft" | "bad_date" | "internal" | "no_counterpart" };

const address = (a: GraphAddress | undefined) => String(a?.emailAddress?.address ?? "").trim().toLowerCase();

/** Own mailboxes and every address on their domains count as internal. */
export function internalMatcher(ownMailboxes: readonly string[]): (email: string) => boolean {
  const own = new Set(ownMailboxes.map((m) => m.trim().toLowerCase()).filter(Boolean));
  const domains = new Set([...own].map((m) => m.split("@")[1]).filter((d): d is string => Boolean(d)));
  return (email) => own.has(email) || domains.has(email.split("@")[1] ?? "");
}

/** Only header fields are read; body and attachments are never requested. */
export function parseGraphMessage(msg: GraphMessage, folder: MailFolder, isInternal: (email: string) => boolean): MailParse {
  if (!msg.id) return { type: "skip", reason: "no_stable_id" };
  if (msg["@removed"]) return { type: "removed", providerId: msg.id };
  if (msg.isDraft) return { type: "skip", reason: "draft" };
  const inbound = folder === "inbox";
  const when = new Date(String((inbound ? msg.receivedDateTime : msg.sentDateTime ?? msg.receivedDateTime) ?? ""));
  if (Number.isNaN(when.getTime())) return { type: "skip", reason: "bad_date" };
  const raw = inbound ? [address(msg.from)] : [...(msg.toRecipients ?? []), ...(msg.ccRecipients ?? [])].map(address);
  const present = raw.filter(Boolean);
  const counterparts = [...new Set(present.filter((a) => !isInternal(a)))];
  if (counterparts.length === 0) return { type: "skip", reason: present.length ? "internal" : "no_counterpart" };
  const subject = String(msg.subject ?? "").replace(/\s+/g, " ").trim().slice(0, 300) || null;
  // The RFC message id is the same in every folder and mailbox that holds this message; the Outlook id is not.
  const messageId = String(msg.internetMessageId ?? "").trim().toLowerCase();
  const dedupeKey = messageId && messageId.length <= 580 ? `mail:${messageId}` : null;
  return { type: "candidate", candidate: { providerId: msg.id, dedupeKey, occurredAt: when, direction: inbound ? "inbound" : "outbound", status: inbound ? "received" : "sent", subject, webLink: safeOutlookLink(msg.webLink), hasAttachments: msg.hasAttachments === true, counterparts } };
}

export type TelavoxCallType = "missed" | "incoming" | "outgoing";
/** Missed first: a call that is listed both as missed and as incoming keeps its missed status. */
export const TELAVOX_CALL_TYPES: readonly TelavoxCallType[] = ["missed", "incoming", "outgoing"];
export type TelavoxCallRecord = { isoDateTime?: string | null; dateTime?: string | null; duration?: number | null; phoneNumber?: string | null; recordedCallKey?: string | null; callId?: string | null };
export type CallCandidate = { providerId: string; occurredAt: Date; direction: "inbound" | "outbound"; status: "answered" | "missed"; phone: string; durationSeconds: number | null; recordingRef: string | null };
export type CallParse = { type: "candidate"; candidate: CallCandidate } | { type: "skip"; reason: "no_stable_id" | "bad_date" | "no_counterpart" };

export function parseTelavoxCall(rec: TelavoxCallRecord, callType: TelavoxCallType): CallParse {
  const id = String(rec.callId ?? "").trim();
  if (!id) return { type: "skip", reason: "no_stable_id" };
  const when = new Date(String(rec.isoDateTime ?? ""));
  if (Number.isNaN(when.getTime())) return { type: "skip", reason: "bad_date" };
  const phone = String(rec.phoneNumber ?? "").trim();
  if (!phone) return { type: "skip", reason: "no_counterpart" };
  const duration = typeof rec.duration === "number" && Number.isFinite(rec.duration) && rec.duration >= 0 ? Math.round(rec.duration) : null;
  const ref = String(rec.recordedCallKey ?? "").trim();
  return { type: "candidate", candidate: { providerId: id, occurredAt: when, direction: callType === "outgoing" ? "outbound" : "inbound", status: callType === "missed" ? "missed" : "answered", phone, durationSeconds: duration, recordingRef: callType !== "missed" && ref ? ref : null } };
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

/** One bounded window of call history. The provider keeps four months; nothing older is ever asked for. */
export function telavoxWindow(cursor: string | null | undefined, start: Date, now: Date): { fromDate: string; toDate: string; nextCursor: string; caughtUp: boolean } {
  const floor = now.getTime() - TELAVOX_HISTORY_MAX_DAYS * DAY_MS;
  const wanted = cursor && /^\d{4}-\d{2}-\d{2}$/.test(cursor) ? Date.parse(`${cursor}T00:00:00Z`) : start.getTime();
  const from = new Date(Math.min(now.getTime(), Math.max(floor, wanted)));
  const to = new Date(Math.min(now.getTime(), from.getTime() + TELAVOX_WINDOW_DAYS * DAY_MS));
  const caughtUp = day(to) === day(now);
  // The next run starts one day before the end of this window, so calls near the boundary are seen twice and deduplicated.
  return { fromDate: day(from), toDate: day(to), nextCursor: day(new Date(to.getTime() - DAY_MS)), caughtUp };
}

export type SyncSource = { id: string; provider: "outlook" | "telavox"; account: string; folder: string; verified_at: string | null; identity_e164?: string | null; identity_verified_at?: string | null; credential_fingerprint?: string | null; cursor: string | null; last_success_at: string | null; next_attempt_at: string | null; backfill_from: string | null; backfill_done_at: string | null };
export type SyncSettings = { sync_enabled: boolean; mail_allowlist: string[]; retention_days: number | null; telavox_line_e164: string | null; telavox_line_confirmed_at: string | null; recording_policy_confirmed_at: string | null };

/** Fail closed: every missing precondition keeps a source from running. Mirrors the database check. */
export function sourceBlockers(settings: SyncSettings | null | undefined, source: Pick<SyncSource, "provider" | "account" | "verified_at" | "identity_verified_at">, env: { telavoxToken: boolean }): string[] {
  if (!settings) return ["settings_missing"];
  const b: string[] = [];
  if (!settings.sync_enabled) b.push("sync_disabled");
  if (settings.retention_days == null) b.push("retention_missing");
  if (!source.verified_at) b.push("source_unverified");
  if (source.provider === "outlook" && !settings.mail_allowlist.includes(source.account)) b.push("mailbox_not_allowlisted");
  if (source.provider === "telavox") {
    if (!settings.telavox_line_confirmed_at || settings.telavox_line_e164 !== source.account) b.push("telavox_line_unconfirmed");
    if (!source.identity_verified_at) b.push("telavox_identity_unproven");
    if (!env.telavoxToken) b.push("secret_missing");
  }
  return b;
}

/** Where a first (or reset) run starts: the authorised backfill date, else just before the last success, else the moment of verification. */
export function windowStart(source: Pick<SyncSource, "verified_at" | "last_success_at" | "backfill_from" | "backfill_done_at">, now: Date): Date {
  if (source.backfill_from && !source.backfill_done_at) return new Date(`${source.backfill_from}T00:00:00Z`);
  const anchor = source.last_success_at ?? source.verified_at;
  const at = anchor ? Date.parse(anchor) : now.getTime();
  return new Date((Number.isFinite(at) ? at : now.getTime()) - OVERLAP_MS);
}

export const isDue = (source: Pick<SyncSource, "next_attempt_at">, now: Date) => !source.next_attempt_at || Date.parse(source.next_attempt_at) <= now.getTime();

export const BLOCKER_TEXT: Record<string, string> = {
  settings_missing: "Er is nog geen beleid vastgelegd.",
  sync_disabled: "Automatisch koppelen staat uit.",
  retention_missing: "Er is nog geen bewaartermijn vastgelegd.",
  source_unverified: "De verbinding is nog niet gecontroleerd.",
  mailbox_not_allowlisted: "Deze mailbox staat niet op de toegelaten lijst.",
  telavox_line_unconfirmed: "De zakelijke Telavox-lijn is nog niet bevestigd.",
  secret_missing: "De Telavox-sleutel is nog niet ingesteld.",
  telavox_identity_unproven: "Telavox kan zelf niet aantonen bij welke lijn de sleutel hoort. Zolang dat bewijs er niet is, blijft Telavox dicht: geen gesprekken en geen opnames.",
  telavox_line_mismatch: "De sleutel hoort volgens Telavox bij een andere lijn dan de bevestigde zakelijke lijn.",
  telavox_credential_changed: "De Telavox-sleutel is gewijzigd. Controleer de verbinding opnieuw.",
  blocked: "De bron voldeed bij het bewaren niet meer aan de voorwaarden.",
  store_failed: "Bewaren is mislukt; er is niets verplaatst.",
  bad_response: "Onverwacht antwoord van de aanbieder; er is niets bewaard.",
  window_too_large: "Te veel gesprekken in één periode; er is niets bewaard.",
  not_connected: "Deze mailbox is nog niet gekoppeld.",
  reconnect_required: "De mailbox moet opnieuw gekoppeld worden.",
  mailbox_mismatch: "De gekoppelde mailbox is een ander adres dan verwacht.",
  home_only: "Telavox is alleen voor het eerste bedrijf gekoppeld.",
  cursor_reset: "De voortgang bij de aanbieder was verlopen; de volgende controle begint opnieuw met overlap.",
  cursor_invalid: "Onverwacht antwoord van Outlook; de voortgang is niet verplaatst.",
  network: "De aanbieder was niet bereikbaar.",
};
export const blockerText = (code: string) => BLOCKER_TEXT[code] ?? (/^http_\d+$/.test(code) ? `De aanbieder antwoordde met fout ${code.slice(5)}.` : "Onbekende fout.");

/**
 * Reads a provider response without ever holding more than `max` bytes: a declared length over the limit is refused
 * before the body is touched, and a body that grows past the limit is cancelled mid-stream.
 */
export async function readCapped(res: Response, max: number): Promise<Uint8Array | "too_large" | "empty"> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) { await res.body?.cancel().catch(() => undefined); return "too_large"; }
  const reader = res.body?.getReader();
  if (!reader) return "empty";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel().catch(() => undefined); return "too_large"; }
    chunks.push(value);
  }
  if (total === 0) return "empty";
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}

/** What the automatic mail link covers, shown to the admin so "all mail" is never implied. */
export const MAIL_COVERAGE_TEXT = "Alleen de mappen Postvak IN en Verzonden items van de toegelaten mailboxen worden gevolgd. Een mail die vóór de controle naar een andere map is verplaatst (door een regel, naar het archief of naar 'Uitgevoerd'), komt niet in de tijdlijn; een mail die er al in staat, blijft staan.";
