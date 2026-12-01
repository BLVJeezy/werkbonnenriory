/**
 * Intake of payroll documents from the Info mailbox. Off by default and not wired to any
 * scheduler or button: it only runs when a caller hands it a mail source, and it refuses unless
 * the owner switched the intake on. The mailbox is read, never changed: no moves, no flags, no
 * replies, no forwarding. Bodies and links are never opened.
 */
import { attachmentKind, judgeMessage, sanitizedError, type IntakeSettings } from "./intake-rules";
import { importPayrollFile, type PayrollClient } from "./payroll.server";

export const PAYROLL_MAIL_SCOPES = ["openid", "profile", "email", "offline_access", "User.Read", "Mail.Read"];
export const BACKFILL_DAYS = 45, OVERLAP_HOURS = 48, MAX_MESSAGES = 40;

export type MailAttachment = { id: string; name: string; contentType: string; size: number; isInline: boolean; bytes: () => Promise<Uint8Array> };
export type MailMessage = { id: string; from: string; subject: string; receivedAt: string; hasAttachments: boolean; authenticationResults: string | null };
export type PayrollMailSource = {
  /** The address the connection itself reports for the signed-in mailbox. */
  mailbox: () => Promise<string>;
  /** Inbox messages received since the given moment, oldest first, with immutable IDs. */
  messages: (since: string, limit: number) => Promise<MailMessage[]>;
  attachments: (messageId: string) => Promise<MailAttachment[]>;
};

export type IntakeRun = { state: string; messages: number; accepted: number; files: number; skipped: Record<string, number> };

export async function runPayrollIntake(client: PayrollClient, source: PayrollMailSource, now = new Date()): Promise<IntakeRun> {
  const run: IntakeRun = { state: "ok", messages: 0, accepted: 0, files: 0, skipped: {} };
  const skip = (reason: string) => { run.skipped[reason] = (run.skipped[reason] ?? 0) + 1; };
  const record = async (state: string, checkpoint: string | null) => { await client.rpc("payroll_record_run", { p_state: state, p_checkpoint: checkpoint }); };
  const loaded = await client.rpc("payroll_intake_settings");
  if (loaded.error || !loaded.data) return { ...run, state: "database_failed" };
  const raw = loaded.data as IntakeSettings & { checkpoint: string | null };
  const settings: IntakeSettings = { enabled: raw.enabled, mailbox: raw.mailbox, approvedSenders: raw.approvedSenders, subjectFamily: raw.subjectFamily, customerReference: raw.customerReference };
  if (!settings.enabled) return { ...run, state: "intake_disabled" };
  let checkpoint: string | null = null;
  try {
    let mailbox: string;
    try { mailbox = (await source.mailbox()).trim().toLowerCase(); } catch { throw new Error("mailbox_unreachable"); }
    if (mailbox !== settings.mailbox.trim().toLowerCase()) throw new Error("mailbox_mismatch");
    const floor = now.getTime() - BACKFILL_DAYS * 86_400_000;
    const since = new Date(Math.max(floor, raw.checkpoint ? Date.parse(raw.checkpoint) - OVERLAP_HOURS * 3_600_000 : floor)).toISOString();
    for (const message of await source.messages(since, MAX_MESSAGES)) {
      run.messages++;
      const verdict = judgeMessage({ mailbox, from: message.from, subject: message.subject, authenticationResults: message.authenticationResults, hasAttachments: message.hasAttachments }, settings);
      if (!verdict.accept) { skip(verdict.reason); continue; }
      run.accepted++;
      for (const attachment of await source.attachments(message.id)) {
        // Decide on name, type and size first; only then fetch the bytes.
        if (!/^(Opdrachtenlijst|Loonbrief)_/i.test(attachment.name)) { skip("attachment_ignored"); continue; }
        const bytes = await attachment.bytes();
        if (!attachmentKind({ name: attachment.name, contentType: attachment.contentType, size: bytes.length, isInline: attachment.isInline, head: bytes.slice(0, 5) })) { skip("attachment_ignored"); continue; }
        const result = await importPayrollFile(client, { name: attachment.name, contentType: attachment.contentType, bytes, source: "mail", trusted: verdict.trusted, messageId: message.id, attachmentId: attachment.id, receivedAt: message.receivedAt });
        if (result.outcome === "refused") skip("attachment_ignored"); else run.files++;
      }
      // Only moves forward once every attachment of the message is recorded.
      if (!checkpoint || message.receivedAt > checkpoint) checkpoint = message.receivedAt;
    }
  } catch (error) {
    run.state = sanitizedError(error);
  }
  await record(`${run.state}:${run.messages}:${run.accepted}:${run.files}`, checkpoint);
  return run;
}

type Graph = (path: string) => Promise<Response>;
/**
 * Microsoft Graph as a mail source, read-only. Not used anywhere yet: it needs a dedicated
 * read-only connection of the Info mailbox, which does not exist in this project today.
 */
export function graphPayrollSource(graph: Graph): PayrollMailSource {
  const json = async (path: string) => {
    const res = await graph(path);
    if (res.status === 401 || res.status === 403) throw new Error("reconnect_required");
    if (!res.ok) throw new Error("mailbox_unreachable");
    return res.json() as Promise<Record<string, unknown>>;
  };
  return {
    async mailbox() { const me = await json("/me?$select=mail,userPrincipalName"); return String(me["mail"] || me["userPrincipalName"] || ""); },
    async messages(since, limit) {
      const page = await json(`/me/mailFolders/inbox/messages?$top=${limit}&$orderby=receivedDateTime asc&$filter=${encodeURIComponent(`receivedDateTime ge ${since} and hasAttachments eq true`)}&$select=id,subject,from,receivedDateTime,hasAttachments,internetMessageHeaders`);
      return ((page["value"] ?? []) as Record<string, unknown>[]).map((m) => {
        const headers = (m["internetMessageHeaders"] ?? []) as { name?: string; value?: string }[];
        const auth = headers.find((h) => h.name?.toLowerCase() === "authentication-results")?.value ?? null;
        const from = (m["from"] as { emailAddress?: { address?: string } } | undefined)?.emailAddress?.address ?? "";
        return { id: String(m["id"]), from, subject: String(m["subject"] ?? ""), receivedAt: String(m["receivedDateTime"]), hasAttachments: m["hasAttachments"] === true, authenticationResults: auth };
      });
    },
    async attachments(messageId) {
      const page = await json(`/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`);
      return ((page["value"] ?? []) as Record<string, unknown>[]).filter((a) => a["@odata.type"] === undefined || a["@odata.type"] === "#microsoft.graph.fileAttachment").map((a) => ({
        id: String(a["id"]), name: String(a["name"] ?? ""), contentType: String(a["contentType"] ?? ""), size: Number(a["size"] ?? 0), isInline: a["isInline"] === true,
        bytes: async () => {
          const res = await graph(`/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(String(a["id"]))}/$value`);
          if (!res.ok) throw new Error("mailbox_unreachable");
          return new Uint8Array(await res.arrayBuffer());
        },
      }));
    },
  };
}
