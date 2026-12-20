import { describe, expect, it } from "vitest";
import {
  BACKFILL_MAX_DAYS, GRAPH_PREFER, MAIL_SELECT, RECORDING_MIME_TYPES, TELAVOX_BASE_URL, backoffMs, graphPathFromLink, initialDeltaPath, internalMatcher, isCursorFor, isDue, parseGraphMessage, parseTelavoxCall, readCapped, retryable,
  safeOutlookLink, sourceBlockers, telavoxWindow, windowStart, type SyncSettings,
} from "./communication-sync";
import { formatDuration, mergeTimeline, statusLabel } from "./communication-timeline";
import type { TimelineItem } from "./communication-timeline.functions";

const internal = internalMatcher(["info@riory.be", "afspraak@riory.be"]);
const settings: SyncSettings = { sync_enabled: true, mail_allowlist: ["info@riory.be"], retention_days: 365, telavox_line_e164: "+3289123456", telavox_line_confirmed_at: "2026-12-01T00:00:00Z", recording_policy_confirmed_at: null };

describe("Outlook: alleen kopgegevens, alleen de eigen map", () => {
  it("vraagt nooit inhoud of bijlagen op", () => {
    expect(MAIL_SELECT.split(",")).not.toContain("body");
    expect(MAIL_SELECT).not.toMatch(/body|bodyPreview|uniqueBody|attachments/);
    expect(GRAPH_PREFER).toContain('IdType="ImmutableId"');
  });
  it("begint een eerste controle bij een vast tijdstip in de eigen map", () => {
    const path = initialDeltaPath("sentitems", new Date("2026-12-01T10:00:00.123Z"));
    expect(path.startsWith("/me/mailFolders/sentitems/messages/delta?$select=")).toBe(true);
    expect(decodeURIComponent(path)).toContain("$filter=receivedDateTime ge 2026-12-01T10:00:00Z");
  });
  it("aanvaardt alleen een vervolglink naar de delta van dezelfde map bij Microsoft", () => {
    expect(graphPathFromLink("https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?$deltatoken=abc", "inbox")).toBe("/me/mailFolders/inbox/messages/delta?$deltatoken=abc");
    expect(graphPathFromLink("https://graph.microsoft.com/v1.0/me/mailFolders('inbox')/messages/delta?$skiptoken=x", "inbox")).toBe("/me/mailFolders('inbox')/messages/delta?$skiptoken=x");
    expect(isCursorFor("/me/mailFolders('inbox')/messages/delta?$skiptoken=x", "inbox")).toBe(true);
    expect(() => graphPathFromLink("https://graph.microsoft.com/v1.0/me/mailFolders('sentitems')/messages/delta?$skiptoken=x", "inbox")).toThrow("cursor_invalid");
    for (const bad of ["https://graph.microsoft.com/v1.0/me/mailFolders/sentitems/messages/delta?$deltatoken=a", "https://evil.example/v1.0/me/mailFolders/inbox/messages/delta?x=1", "http://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages/delta?x=1", "https://graph.microsoft.com/v1.0/users/ander@x.be/mailFolders/inbox/messages/delta?x=1", "https://graph.microsoft.com/v1.0/me/messages?x=1", "geen url", null])
      expect(() => graphPathFromLink(bad, "inbox")).toThrow("cursor_invalid");
    expect(isCursorFor("/me/mailFolders/inbox/messages/delta?$deltatoken=abc", "inbox")).toBe(true);
    expect(isCursorFor("/me/mailFolders/inbox/messages/delta?$deltatoken=abc", "sentitems")).toBe(false);
    expect(isCursorFor("2026-12-01", "inbox")).toBe(false);
  });
  it("laat alleen een echte Outlook-link door", () => {
    expect(safeOutlookLink("https://outlook.office365.com/owa/?ItemID=AAA")).toBe("https://outlook.office365.com/owa/?ItemID=AAA");
    expect(safeOutlookLink("https://outlook.office365.com.evil.be/owa")).toBeNull();
    expect(safeOutlookLink("javascript:alert(1)")).toBeNull();
    expect(safeOutlookLink(undefined)).toBeNull();
  });
  it("leest een ontvangen mail als inkomend met de afzender als tegenpartij", () => {
    const parsed = parseGraphMessage({ id: "m1", subject: "  Vraag   over\nlek ", from: { emailAddress: { address: "Klant@Example.be" } }, receivedDateTime: "2026-12-01T10:00:00Z", webLink: "https://outlook.office365.com/owa/?ItemID=1", hasAttachments: true }, "inbox", internal);
    expect(parsed).toEqual({ type: "candidate", candidate: { providerId: "m1", dedupeKey: null, occurredAt: new Date("2026-12-01T10:00:00Z"), direction: "inbound", status: "received", subject: "Vraag over lek", webLink: "https://outlook.office365.com/owa/?ItemID=1", hasAttachments: true, counterparts: ["klant@example.be"] } });
  });
  it("leest een verzonden mail als uitgaand en telt interne ontvangers niet mee", () => {
    const parsed = parseGraphMessage({ id: "s1", toRecipients: [{ emailAddress: { address: "klant@example.be" } }], ccRecipients: [{ emailAddress: { address: "yordi@riory.be" } }], sentDateTime: "2026-12-01T11:00:00Z" }, "sentitems", internal);
    expect(parsed).toMatchObject({ type: "candidate", candidate: { direction: "outbound", status: "sent", counterparts: ["klant@example.be"], subject: null, webLink: null } });
  });
  it("slaat interne mail, concepten, mails zonder vast kenmerk of datum over", () => {
    expect(parseGraphMessage({ id: "i1", from: { emailAddress: { address: "afspraak@riory.be" } }, receivedDateTime: "2026-12-01T10:00:00Z" }, "inbox", internal)).toEqual({ type: "skip", reason: "internal" });
    expect(parseGraphMessage({ id: "d1", isDraft: true }, "sentitems", internal)).toEqual({ type: "skip", reason: "draft" });
    expect(parseGraphMessage({ subject: "x" }, "inbox", internal)).toEqual({ type: "skip", reason: "no_stable_id" });
    expect(parseGraphMessage({ id: "b1", from: { emailAddress: { address: "k@x.be" } } }, "inbox", internal)).toEqual({ type: "skip", reason: "bad_date" });
    expect(parseGraphMessage({ id: "n1", receivedDateTime: "2026-12-01T10:00:00Z" }, "inbox", internal)).toEqual({ type: "skip", reason: "no_counterpart" });
  });
  it("herkent een bij Outlook verwijderde mail", () => {
    expect(parseGraphMessage({ id: "m1", "@removed": { reason: "deleted" } }, "inbox", internal)).toEqual({ type: "removed", providerId: "m1" });
  });
});

describe("Telavox: gesprekken van de bevestigde lijn", () => {
  it("leest richting en status uit de opgevraagde soort", () => {
    const rec = { isoDateTime: "2026-12-02T09:00:00+01:00", duration: 65, phoneNumber: "0470123456", recordedCallKey: "rec-1", callId: "c1" };
    expect(parseTelavoxCall(rec, "incoming")).toEqual({ type: "candidate", candidate: { providerId: "c1", occurredAt: new Date("2026-12-02T08:00:00Z"), direction: "inbound", status: "answered", phone: "0470123456", durationSeconds: 65, recordingRef: "rec-1" } });
    expect(parseTelavoxCall(rec, "outgoing")).toMatchObject({ candidate: { direction: "outbound", status: "answered" } });
    expect(parseTelavoxCall(rec, "missed")).toMatchObject({ candidate: { direction: "inbound", status: "missed", recordingRef: null } });
  });
  it("slaat een gesprek zonder vast kenmerk, datum of nummer over", () => {
    expect(parseTelavoxCall({ isoDateTime: "2026-12-02T09:00:00Z", phoneNumber: "0470" }, "incoming")).toEqual({ type: "skip", reason: "no_stable_id" });
    expect(parseTelavoxCall({ callId: "c", phoneNumber: "0470" }, "incoming")).toEqual({ type: "skip", reason: "bad_date" });
    expect(parseTelavoxCall({ callId: "c", isoDateTime: "2026-12-02T09:00:00Z" }, "incoming")).toEqual({ type: "skip", reason: "no_counterpart" });
  });
  it("vraagt begrensde vensters met een dag overlap en nooit ouder dan vier maanden", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    expect(telavoxWindow(null, new Date("2026-12-19T12:00:00Z"), now)).toEqual({ fromDate: "2026-12-19", toDate: "2026-12-20", nextCursor: "2026-12-19", caughtUp: true });
    expect(telavoxWindow("2026-11-01", now, now)).toEqual({ fromDate: "2026-11-01", toDate: "2026-11-08", nextCursor: "2026-11-07", caughtUp: false });
    expect(telavoxWindow("2020-01-01", now, now).fromDate).toBe("2026-08-22");
    expect(telavoxWindow("niet-een-datum", new Date("2026-12-20T00:00:00Z"), now).fromDate).toBe("2026-12-20");
  });
});

describe("gesloten falen, herhalen en wachten", () => {
  const src = { provider: "outlook" as const, account: "info@riory.be", verified_at: "2026-12-01T00:00:00Z" };
  it("laat een bron pas lopen als alles in orde is", () => {
    expect(sourceBlockers(settings, src, { telavoxToken: false })).toEqual([]);
    expect(sourceBlockers(null, src, { telavoxToken: true })).toEqual(["settings_missing"]);
    expect(sourceBlockers({ ...settings, sync_enabled: false, retention_days: null, mail_allowlist: [] }, { ...src, verified_at: null }, { telavoxToken: true })).toEqual(["sync_disabled", "retention_missing", "source_unverified", "mailbox_not_allowlisted"]);
    expect(sourceBlockers(settings, { ...src, account: "prive@gmail.com" }, { telavoxToken: true })).toEqual(["mailbox_not_allowlisted"]);
  });
  it("laat Telavox niet lopen zonder sleutel of bevestigde zakelijke lijn", () => {
    const tel = { provider: "telavox" as const, account: "+3289123456", verified_at: "2026-12-01T00:00:00Z", identity_verified_at: "2026-12-01T00:00:00Z" };
    expect(sourceBlockers(settings, tel, { telavoxToken: true })).toEqual([]);
    expect(sourceBlockers(settings, tel, { telavoxToken: false })).toEqual(["secret_missing"]);
    expect(sourceBlockers({ ...settings, telavox_line_confirmed_at: null }, tel, { telavoxToken: true })).toEqual(["telavox_line_unconfirmed"]);
    expect(sourceBlockers(settings, { ...tel, account: "+32470000000" }, { telavoxToken: true })).toEqual(["telavox_line_unconfirmed"]);
    expect(sourceBlockers(settings, { ...tel, identity_verified_at: null }, { telavoxToken: true })).toEqual(["telavox_identity_unproven"]);
  });
  it("herhaalt alleen 429 en serverfouten, met groeiende wachttijd en Retry-After als minimum", () => {
    expect([429, 500, 503].every(retryable)).toBe(true);
    expect([400, 401, 403, 404, 410].some(retryable)).toBe(false);
    expect(backoffMs(0, null, () => 0)).toBe(1000);
    expect(backoffMs(3, null, () => 0)).toBe(8000);
    expect(backoffMs(0, 30, () => 0)).toBe(30000);
    expect(backoffMs(10, 600, () => 0.99)).toBe(60000);
    expect(backoffMs(1, null, () => 0.5)).toBe(2250);
  });
  it("begint zonder toestemming nooit vóór de controle van de bron, en met toestemming op de gekozen datum", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    expect(windowStart({ verified_at: "2026-12-10T08:00:00Z", last_success_at: null, backfill_from: null, backfill_done_at: null }, now).toISOString()).toBe("2026-12-10T07:45:00.000Z");
    expect(windowStart({ verified_at: "2026-12-10T08:00:00Z", last_success_at: "2026-12-19T08:00:00Z", backfill_from: "2026-06-01", backfill_done_at: "2026-12-11T00:00:00Z" }, now).toISOString()).toBe("2026-12-19T07:45:00.000Z");
    expect(windowStart({ verified_at: "2026-12-10T08:00:00Z", last_success_at: null, backfill_from: "2026-06-01", backfill_done_at: null }, now).toISOString()).toBe("2026-06-01T00:00:00.000Z");
  });
  it("wacht tot de volgende poging", () => {
    const now = new Date("2026-12-20T12:00:00Z");
    expect(isDue({ next_attempt_at: null }, now)).toBe(true);
    expect(isDue({ next_attempt_at: "2026-12-20T13:00:00Z" }, now)).toBe(false);
    expect(isDue({ next_attempt_at: "2026-12-20T11:00:00Z" }, now)).toBe(true);
  });
});

describe("tijdlijn", () => {
  const item = (o: Partial<TimelineItem>): TimelineItem => ({ id: "x", kind: "mail", direction: "inbound", status: "received", occurredAt: "2026-12-01T10:00:00Z", subject: null, webLink: null, hasAttachments: false, counterpart: "", durationSeconds: null, recordingState: "none", removedAtProvider: false, account: null, ...o });
  const items = mergeTimeline([item({ id: "m" }), item({ id: "s", direction: "outbound", status: "sent", occurredAt: "2026-12-03T10:00:00Z" }), item({ id: "c", kind: "call", status: "answered", recordingState: "available", occurredAt: "2026-12-02T10:00:00Z" }), item({ id: "g", kind: "call", status: "missed", occurredAt: "2026-12-04T10:00:00Z" })],
    [{ id: "h", direction: "outbound", counterpart_phone_e164: "+32470123456", duration_seconds: null, recorded_at: null, created_at: "2026-12-05T10:00:00Z" }]);
  it("zet automatische en handmatige items samen, nieuwste eerst", () => {
    expect(items.map((i) => i.id)).toEqual(["manual-h", "g", "s", "c", "m"]);
    expect(items[0]).toMatchObject({ manual: true, direction: "outbound" });
  });
  it("past de filters ook op handmatige opnames toe", () => {
    const manual = [{ id: "h", direction: "outbound" as const, counterpart_phone_e164: "+32470123456", duration_seconds: null, recorded_at: null, created_at: "2026-12-05T10:00:00Z" }];
    expect(mergeTimeline([], manual, { kind: "mail" })).toEqual([]);
    expect(mergeTimeline([], manual, { kind: "missed" })).toEqual([]);
    expect(mergeTimeline([], manual, { kind: "recording" }).map((i) => i.id)).toEqual(["manual-h"]);
    expect(mergeTimeline([], manual, { direction: "inbound" })).toEqual([]);
    expect(mergeTimeline([], manual, { direction: "outbound" }).map((i) => i.id)).toEqual(["manual-h"]);
  });
  it("houdt een oudere handmatige opname achter zolang er nog oudere pagina's komen", () => {
    const auto = [item({ id: "n", occurredAt: "2026-12-10T10:00:00Z" }), item({ id: "o", occurredAt: "2026-12-08T10:00:00Z" })];
    const manual = [{ id: "new", direction: "inbound" as const, counterpart_phone_e164: null, duration_seconds: null, recorded_at: "2026-12-09T10:00:00+01:00", created_at: "2026-12-09T10:00:00Z" }, { id: "old", direction: "inbound" as const, counterpart_phone_e164: null, duration_seconds: null, recorded_at: null, created_at: "2026-12-01T10:00:00Z" }];
    expect(mergeTimeline(auto, manual, { hasMore: true }).map((i) => i.id)).toEqual(["n", "manual-new", "o"]);
    expect(mergeTimeline(auto, manual, { hasMore: false }).map((i) => i.id)).toEqual(["n", "manual-new", "o", "manual-old"]);
  });
  it("benoemt status en duur", () => {
    expect(statusLabel(item({ status: "sent" }))).toBe("Mail verzonden");
    expect(statusLabel(item({ kind: "call", status: "missed" }))).toBe("Gemiste oproep");
    expect(statusLabel(item({ kind: "call", status: "answered", direction: "outbound" }))).toBe("Uitgaand gesprek");
    expect(formatDuration(65)).toBe("1 min 05 s"); expect(formatDuration(9)).toBe("9 s"); expect(formatDuration(null)).toBeNull();
  });
});

describe("opname begrensd inlezen", () => {
  const stream = (chunks: number[], onCancel = () => {}) => { let i = 0; return new ReadableStream<Uint8Array>({ pull(c) { if (i < chunks.length) c.enqueue(new Uint8Array(chunks[i++]!)); else c.close(); }, cancel: onCancel }); };
  it("weigert een te grote opgegeven lengte nog vóór er iets gelezen wordt", async () => {
    let pulled = false; let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull(c) { pulled = true; c.enqueue(new Uint8Array(4)); }, cancel() { cancelled = true; } }, { highWaterMark: 0 });
    expect(await readCapped(new Response(body, { headers: { "content-length": "101" } }), 100)).toBe("too_large");
    expect(pulled).toBe(false); expect(cancelled).toBe(true);
  });
  it("breekt af zodra de stroom de grens overschrijdt, ook zonder of met een te lage opgegeven lengte", async () => {
    let cancelled = 0;
    expect(await readCapped(new Response(stream([60, 60, 60, 60], () => { cancelled++; })), 100)).toBe("too_large");
    expect(await readCapped(new Response(stream([60, 60], () => { cancelled++; }), { headers: { "content-length": "10" } }), 100)).toBe("too_large");
    expect(cancelled).toBe(2);
  });
  it("geeft een opname binnen de grens volledig terug en meldt een lege", async () => {
    const out = await readCapped(new Response(stream([40, 60])), 100);
    expect(out).toBeInstanceOf(Uint8Array); expect((out as Uint8Array).byteLength).toBe(100);
    expect(await readCapped(new Response(stream([])), 100)).toBe("empty");
    expect(await readCapped(new Response(null), 100)).toBe("empty");
  });
});

describe("vaste berichtsleutel en gedocumenteerde adressen", () => {
  it("maakt van het vaste bericht-id een sleutel die in elke map en mailbox gelijk is", () => {
    const base = { id: "x", from: { emailAddress: { address: "klant@example.be" } }, receivedDateTime: "2026-12-01T10:00:00Z" };
    const key = (m: object, folder: "inbox" | "sentitems" = "inbox") => { const p = parseGraphMessage({ ...base, ...m }, folder, internalMatcher(["info@riory.be"])); return p.type === "candidate" ? p.candidate.dedupeKey : "geen"; };
    expect(key({ internetMessageId: " <ABC@Klant.test> " })).toBe("mail:<abc@klant.test>");
    expect(key({ id: "other-immutable-id", internetMessageId: "<abc@klant.test>" })).toBe("mail:<abc@klant.test>");
    expect(key({})).toBeNull(); expect(key({ internetMessageId: "x".repeat(600) })).toBeNull();
    expect(MAIL_SELECT.split(",")).toContain("internetMessageId"); expect(MAIL_SELECT.split(",").some((f) => /^(body|uniqueBody|bodyPreview|attachments)$/i.test(f))).toBe(false);
  });
  it("gebruikt het adres uit de officiële Telavox-specificatie en alleen het gedocumenteerde audioformaat", () => {
    expect(TELAVOX_BASE_URL).toBe("https://home.telavox.se/api/capi"); expect(RECORDING_MIME_TYPES).toEqual(["audio/mpeg"]);
    expect(BACKFILL_MAX_DAYS).toEqual({ outlook: 90, telavox: 120 });
  });
});
