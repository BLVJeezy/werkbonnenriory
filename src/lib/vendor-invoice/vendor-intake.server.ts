/**
 * Runs the Lovable invoice intake against a mail source. Off unless the owner enabled it; not
 * wired to a scheduler. The mailbox is only read. Receipts, links and mail bodies are never
 * opened. A draft lands in Aankoopfacturen as 'te controleren' through the existing intake:
 * never booked, never paid, never in a payment file.
 */
import { sha256Hex } from "@/lib/payroll/iban";
import { extractPages } from "@/lib/payroll/pdf-pages.server";
import { normalizePurchaseInvoice } from "@/lib/purchase-invoice";
import { invoiceAttachment, isPdf, judgeVendorMail, readVendorInvoice, toPurchaseDocument, type VendorIntakeSettings } from "./rules";

export const VENDOR_BUCKET = "aankoopfacturen";
export const MAX_BACKFILL_DAYS = 400, OVERLAP_HOURS = 72, MAX_MESSAGES = 30;

type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
export type VendorClient = {
  rpc: Rpc;
  storage: { from: (bucket: string) => {
    upload: (path: string, body: Uint8Array, options: { contentType: string; upsert: boolean }) => PromiseLike<{ error: { message: string } | null }>;
    remove: (paths: string[]) => PromiseLike<unknown>;
  } };
};
export type VendorMessage = { id: string; from: string; subject: string; receivedAt: string; hasAttachments: boolean; authenticationResults: string | null };
export type VendorFile = { id: string; name: string; contentType: string; size: number; isInline: boolean; bytes: () => Promise<Uint8Array> };
export type VendorMailSource = {
  mailbox: () => Promise<string>;
  /** Messages from the approved senders received since the given moment, oldest first, immutable IDs. */
  messages: (since: string, senders: string[], limit: number) => Promise<VendorMessage[]>;
  attachments: (messageId: string) => Promise<VendorFile[]>;
};
export type VendorRun = { state: string; messages: number; accepted: number; imported: number; duplicates: number; held: number; skipped: Record<string, number> };

const KNOWN = /^(mailbox_mismatch|mailbox_unreachable|reconnect_required|intake_disabled|not_configured|database_failed|storage_failed)$/;
type State = { settings: VendorIntakeSettings & { checkpoint: string | null } };

export async function runVendorInvoiceIntake(client: VendorClient, source: VendorMailSource, now = new Date()): Promise<VendorRun> {
  const run: VendorRun = { state: "ok", messages: 0, accepted: 0, imported: 0, duplicates: 0, held: 0, skipped: {} };
  const skip = (reason: string) => { run.skipped[reason] = (run.skipped[reason] ?? 0) + 1; };
  const loaded = await client.rpc("vendor_intake_state");
  if (loaded.error || !loaded.data) return { ...run, state: "database_failed" };
  const settings = (loaded.data as State).settings;
  if (!settings.enabled) return { ...run, state: "intake_disabled" };
  let checkpoint: string | null = null;
  try {
    let mailbox: string;
    try { mailbox = (await source.mailbox()).trim().toLowerCase(); } catch { throw new Error("mailbox_unreachable"); }
    if (mailbox !== settings.mailbox.trim().toLowerCase()) throw new Error("mailbox_mismatch");
    const floor = Math.max(now.getTime() - MAX_BACKFILL_DAYS * 86_400_000, settings.backfillFrom ? Date.parse(`${settings.backfillFrom}T00:00:00Z`) : now.getTime() - 35 * 86_400_000);
    const since = new Date(Math.max(floor, settings.checkpoint ? Date.parse(settings.checkpoint) - OVERLAP_HOURS * 3_600_000 : floor)).toISOString();
    for (const message of await source.messages(since, settings.approvedSenders, MAX_MESSAGES)) {
      run.messages++;
      const verdict = judgeVendorMail({ mailbox, from: message.from, subject: message.subject, hasAttachments: message.hasAttachments, authenticationResults: message.authenticationResults }, settings);
      if (!verdict.accept) { skip(verdict.reason); continue; }
      run.accepted++;
      for (const file of await source.attachments(message.id)) {
        const fileNumber = invoiceAttachment(file);
        if (!fileNumber) { skip("attachment_ignored"); continue; } // receipts and everything else: never downloaded
        const key = `${message.id}:${file.id}`;
        const seen = await client.rpc("vendor_intake_seen", { p_attachment_key: key });
        if (seen.error) throw new Error("database_failed");
        if (seen.data === true) { skip("already_seen"); continue; }
        const bytes = await file.bytes();
        const sha = await sha256Hex(bytes);
        const item = { attachment_key: key, message_id: message.id, sha256: sha, invoice_number: fileNumber };
        const record = async (extra: Record<string, unknown>, document: Record<string, unknown> | null) => {
          const res = await client.rpc("vendor_intake_record", { p_item: { ...item, ...extra }, p_document: document });
          if (res.error) throw new Error("database_failed");
          return res.data as { status: string };
        };
        if (bytes.length > 10 * 1024 * 1024 || !isPdf(bytes.slice(0, 5))) { await record({ reason: "not_a_pdf" }, null); run.held++; continue; }
        let pages;
        try { pages = await extractPages(bytes); } catch { await record({ reason: "pdf_unreadable" }, null); run.held++; continue; }
        const read = readVendorInvoice(pages, settings, fileNumber);
        if (!read.ok) { await record({ reason: read.reason }, null); run.held++; continue; }
        const parsed = normalizePurchaseInvoice(toPurchaseDocument(read.invoice));
        // The path is the content hash, so a retry or a second copy never stores the file twice.
        const path = `mail/lovable-${sha}.pdf`;
        const up = await client.storage.from(VENDOR_BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: false });
        const stored = !up.error;
        if (up.error && !/exist|duplicate|409/i.test(up.error.message)) throw new Error("storage_failed");
        const done = await record({ hints: read.invoice.hints }, {
          supplier_name: parsed.supplierName, supplier_vat: null, supplier_iban: null, supplier_bic: null, invoice_number: read.invoice.invoiceNumber,
          invoice_date: read.invoice.invoiceDate, due_date: read.invoice.dueDate, lines: parsed.lines, net: read.invoice.netCents / 100, vat: read.invoice.vatCents / 100, total: read.invoice.totalCents / 100,
          payment_ref: null, source: "mail", pdf_path: path, email_message_id: message.id, upload_hash: sha, kind: "factuur",
        });
        if (done.status === "imported") run.imported++;
        else { if (done.status === "duplicate") run.duplicates++; else run.held++; if (stored) await client.storage.from(VENDOR_BUCKET).remove([path]); }
      }
      if (!checkpoint || message.receivedAt > checkpoint) checkpoint = message.receivedAt;
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : "";
    run.state = KNOWN.exec(text)?.[1] ?? "unexpected_error";
  }
  await client.rpc("vendor_intake_finish_run", { p_state: `${run.state}:${run.messages}:${run.imported}:${run.duplicates}:${run.held}`, p_checkpoint: checkpoint });
  return run;
}

type Graph = (path: string) => Promise<Response>;
/**
 * Microsoft Graph as the source, read-only (User.Read + Mail.Read). It uses its own connection slot of
 * yordi@riory.be (vendor-connection.server.ts); the Info and Boekhouding connections are never reused.
 */
export function graphVendorSource(graph: Graph): VendorMailSource {
  const json = async (path: string) => {
    const res = await graph(path);
    if (res.status === 401 || res.status === 403) throw new Error("reconnect_required");
    if (!res.ok) throw new Error("mailbox_unreachable");
    return res.json() as Promise<Record<string, unknown>>;
  };
  return {
    async mailbox() { const me = await json("/me?$select=mail,userPrincipalName"); return String(me["mail"] || me["userPrincipalName"] || ""); },
    async messages(since, senders, limit) {
      const from = senders.map((s) => `from/emailAddress/address eq '${s.replace(/'/g, "''")}'`).join(" or ");
      const filter = `receivedDateTime ge ${since} and hasAttachments eq true and (${from})`;
      const page = await json(`/me/mailFolders/inbox/messages?$top=${limit}&$orderby=receivedDateTime asc&$filter=${encodeURIComponent(filter)}&$select=id,subject,from,receivedDateTime,hasAttachments,internetMessageHeaders`);
      return ((page["value"] ?? []) as Record<string, unknown>[]).map((m) => ({
        id: String(m["id"]), from: (m["from"] as { emailAddress?: { address?: string } } | undefined)?.emailAddress?.address ?? "", subject: String(m["subject"] ?? ""),
        receivedAt: String(m["receivedDateTime"]), hasAttachments: m["hasAttachments"] === true,
        authenticationResults: ((m["internetMessageHeaders"] ?? []) as { name?: string; value?: string }[]).find((h) => h.name?.toLowerCase() === "authentication-results")?.value ?? null,
      }));
    },
    async attachments(messageId) {
      const page = await json(`/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`);
      return ((page["value"] ?? []) as Record<string, unknown>[]).map((a) => ({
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
