/**
 * Which mails and attachments the payroll intake may touch. The mailbox is untrusted input:
 * everything is refused unless it matches the owner's explicit configuration.
 */
export type IntakeSettings = { enabled: boolean; mailbox: string; approvedSenders: string[]; subjectFamily: string; customerReference: string };
export type IntakeMessage = { mailbox: string; from: string; subject: string; authenticationResults: string | null; hasAttachments: boolean };
export type AttachmentKind = "order_list" | "payslip";

export const DEFAULT_INTAKE: IntakeSettings = { enabled: false, mailbox: "info@riory.be", approvedSenders: [], subjectFamily: "Loondocumenten", customerReference: "" };
const lower = (v: string) => v.trim().toLowerCase();

export type MessageVerdict = { accept: true; trusted: boolean; note: string | null } | { accept: false; reason: string };

export function judgeMessage(message: IntakeMessage, settings: IntakeSettings): MessageVerdict {
  if (!settings.enabled) return { accept: false, reason: "intake_disabled" };
  if (settings.approvedSenders.length === 0 || !settings.customerReference.trim()) return { accept: false, reason: "not_configured" };
  // The mailbox is what the connection itself reports (/me), never a label on the message.
  if (lower(message.mailbox) !== lower(settings.mailbox)) return { accept: false, reason: "wrong_mailbox" };
  if (!settings.approvedSenders.map(lower).includes(lower(message.from))) return { accept: false, reason: "sender_not_approved" };
  const subject = message.subject.trim();
  // A forwarded or answered copy is not the original delivery.
  if (/^(fw|fwd|tr|re|aw|doorgestuurd)\s*:/i.test(subject)) return { accept: false, reason: "forwarded_or_reply" };
  if (!subject.toLowerCase().startsWith(settings.subjectFamily.toLowerCase()) || !subject.toLowerCase().includes(settings.customerReference.trim().toLowerCase())) return { accept: false, reason: "subject_not_matching" };
  if (!message.hasAttachments) return { accept: false, reason: "no_attachments" };
  const domain = lower(message.from).split("@")[1] ?? "";
  const auth = message.authenticationResults?.toLowerCase() ?? null;
  if (auth === null) return { accept: true, trusted: false, note: "auth_metadata_missing" };
  const pass = (key: string) => new RegExp(`\\b${key}=pass\\b`).test(auth);
  const aligned = auth.includes(`header.from=${domain}`) || auth.includes(`header.d=${domain}`);
  if (/\b(dmarc|spf|dkim)=fail\b/.test(auth) || !aligned) return { accept: false, reason: "authentication_failed" };
  if (pass("dmarc") || (pass("spf") && pass("dkim"))) return { accept: true, trusted: true, note: null };
  return { accept: true, trusted: false, note: "auth_not_conclusive" };
}

export type AttachmentInput = { name: string; contentType: string; size: number; isInline: boolean; head: Uint8Array };
export const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;

/** Only the two file families, only real PDFs. Loonstaat, ZIP, HTML, images and links are ignored. */
export function attachmentKind(a: AttachmentInput): AttachmentKind | null {
  if (a.isInline || a.size <= 0 || a.size > MAX_ATTACHMENT_BYTES) return null;
  if (lower(a.contentType).split(";")[0] !== "application/pdf") return null;
  if (!(a.head[0] === 0x25 && a.head[1] === 0x50 && a.head[2] === 0x44 && a.head[3] === 0x46 && a.head[4] === 0x2d)) return null; // %PDF-
  if (/^Opdrachtenlijst_[A-Za-z0-9_.\- ]{1,120}\.pdf$/i.test(a.name)) return "order_list";
  if (/^Loonbrief_[A-Za-z0-9_.\- ]{1,120}\.pdf$/i.test(a.name)) return "payslip";
  return null;
}

/** What a person may see about a failed run: a code, never mail text, names, numbers or amounts. */
export function sanitizedError(error: unknown): string {
  const text = error instanceof Error ? error.message : "";
  const known = /^(mailbox_mismatch|mailbox_unreachable|reconnect_required|intake_disabled|not_configured|storage_failed|database_failed|pdf_unreadable)$/.exec(text);
  return known?.[1] ?? "unexpected_error";
}
