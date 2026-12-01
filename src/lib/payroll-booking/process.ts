/**
 * The booking flow for one payroll invoice, independent of where data lives: the database and file
 * storage sit behind BookingStore, so the same flow runs in the owner's session, in the unattended
 * run and in tests. Switched off = no writes at all. The only source is the supplier's original
 * PDF embedded in the stored Peppol document: it is re-read and re-hashed on every run, never
 * copied, replaced or uploaded by hand. The database re-checks everything before it books.
 */
import type { JLine } from "../boekhouding";
import { looksLikeAnnex, parseAnnex, type AnnexPage, type ParsedAnnex } from "./annex";
import { evaluate, type ChartAccount, type Evaluation, type InvoiceFacts, type Ledger, type Reason, type Settings } from "./rules";
import { embeddedPdfs, ublFacts } from "./ubl";

/** What ties a booking to its exact source: the stored Peppol document, the PDF inside it, the payroll period and the page count. */
export type SourceRef = { ublSha256: string; annexSha256: string; period: string; pages: number };
export type BookingRow = { status: "te_controleren" | "geboekt"; period: string | null; annexSha256: string | null; ublSha256: string | null; reasons: Reason[] };
export type StoredInvoice = InvoiceFacts & { ublPath: string | null; supplierName: string; receivedDate: string | null };
export type PostResult = { status: string; replay?: boolean; reasons?: Reason[] };
export type BookingStore = {
  /** Who acts: the signed-in owner, or the unattended run (service-only database functions, no user). */
  mode: "eigenaar" | "automaat";
  company(): Promise<{ id: string } | null>;
  settings(companyId: string): Promise<Settings>;
  chart(companyId: string): Promise<ChartAccount[]>;
  invoice(id: string): Promise<StoredInvoice | null>;
  /** Peppol invoices of the trusted supplier that still wait: for the owner everything not booked, for the unattended run only invoices never looked at and inside its start date. */
  candidates(companyId: string): Promise<string[]>;
  booking(invoiceId: string): Promise<BookingRow | null>;
  ledger(companyId: string, invoice: StoredInvoice, period: string | null): Promise<Ledger>;
  readFile(path: string): Promise<Uint8Array | null>;
  /** The database functions; they throw the database's message on refusal. Amounts never come from a browser. */
  post(companyId: string, invoiceId: string, source: SourceRef, divers: JLine[], aankoop: JLine[]): Promise<PostResult>;
  markReview(companyId: string, invoiceId: string, source: SourceRef | null, reasons: Reason[]): Promise<PostResult>;
  pdfPages(bytes: Uint8Array): Promise<AnnexPage[]>;
};
export type ProcessResult =
  | { status: "uitgeschakeld" }
  | { status: "overgeslagen" }
  | { status: "geboekt"; replay: boolean }
  | { status: "te_controleren"; reasons: Reason[] };

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

export type Assessment = {
  companyId: string; invoice: StoredInvoice; booking: BookingRow | null; settings: Settings; evaluation: Evaluation;
  source: SourceRef | null; /** Lines seen in the journals, for the owner's mapping proposal. */ seen: { code: string; label: string }[];
};

/** Reads everything again from the stored original and decides. Writes nothing. */
export async function assess(store: BookingStore, invoiceId: string): Promise<Assessment> {
  const company = await store.company();
  if (!company) throw new Error("Geen toegang tot dit bedrijf");
  const invoice = await store.invoice(invoiceId);
  if (!invoice) throw new Error("Factuur niet gevonden");
  const [settings, chart, booking] = await Promise.all([store.settings(company.id), store.chart(company.id), store.booking(invoiceId)]);
  const extra: Reason[] = [];
  const ublBytes = invoice.ublPath ? await store.readFile(invoice.ublPath) : null;
  const xml = ublBytes ? new TextDecoder().decode(ublBytes) : null;
  let annex: ParsedAnnex | null = null, source: SourceRef | null = null;
  if (xml && ublBytes) {
    // Only a PDF embedded in the stored Peppol original counts. A rendered copy, an upload, a mail attachment or a file name is never a source.
    const embedded = embeddedPdfs(xml);
    const only = embedded.length === 1 ? embedded[0] : undefined;
    if (only) {
      let bytes: Uint8Array | null = null;
      try { bytes = fromBase64(only); } catch { bytes = null; }
      const parsed = bytes ? await store.pdfPages(bytes).then(parseAnnex).catch(() => null) : null;
      if (!bytes || !parsed) extra.push({ code: "bijlage_onleesbaar", message: "De ingesloten PDF van het sociaal secretariaat is niet leesbaar." });
      else if (looksLikeAnnex(parsed)) {
        annex = parsed;
        const [ublSha256, annexSha256] = await Promise.all([sha256Hex(ublBytes), sha256Hex(bytes)]);
        if (annex.period) source = { ublSha256, annexSha256, period: annex.period, pages: annex.pageCount };
        if ((booking?.ublSha256 && booking.ublSha256 !== ublSha256) || (booking?.annexSha256 && booking.annexSha256 !== annexSha256))
          extra.push({ code: "bron_gewijzigd", message: "Het bewaarde Peppol-document is niet meer hetzelfde bestand als bij de vorige controle." });
      }
    }
  }
  const ledger = await store.ledger(company.id, invoice, annex?.period ?? null);
  if (source && ledger.booked.some((b) => b.invoiceId !== invoice.id && b.annexSha256 === source?.annexSha256)) extra.push({ code: "bijlage_al_gebruikt", message: "Deze PDF is al bij een andere factuur geboekt." });
  const evaluation = evaluate({ invoice, ubl: xml ? ublFacts(xml) : null, annex, settings, chart, ledger, extraReasons: extra });
  const seen = [...(annex?.rows ?? [])].map((r) => ({ code: r.code, label: r.label })).filter((r, i, all) => all.findIndex((o) => o.code === r.code && o.label === r.label) === i);
  return { companyId: company.id, invoice, booking, settings, evaluation, source, seen };
}

/** The unattended run only touches invoices dated and received on or after its start date, and only once that date has come. */
export function insideUnattendedWindow(settings: Settings, invoice: { invoiceDate: string | null; receivedDate: string | null }, today: string): boolean {
  const from = settings.unattendedFrom;
  return settings.enabled && settings.unattended && !!from && today >= from && !!invoice.invoiceDate && invoice.invoiceDate >= from && !!invoice.receivedDate && invoice.receivedDate >= from;
}

/** Books one invoice or sends it to review. Repeating it returns the earlier booking; switched off does nothing. */
export async function processInvoice(store: BookingStore, invoiceId: string, today: string = new Date().toISOString().slice(0, 10)): Promise<ProcessResult> {
  const company = await store.company();
  if (!company) throw new Error("Geen toegang tot dit bedrijf");
  const settings = await store.settings(company.id);
  if (!settings.enabled) return { status: "uitgeschakeld" };
  if (store.mode === "automaat") {
    const invoice = await store.invoice(invoiceId);
    if (!settings.unattended) return { status: "uitgeschakeld" };
    if (!invoice || !insideUnattendedWindow(settings, invoice, today)) return { status: "overgeslagen" };
  }
  if ((await store.booking(invoiceId))?.status === "geboekt") return { status: "geboekt", replay: true };
  try {
    return await decide(store, invoiceId);
  } catch (e) {
    // A parallel run may have booked it in the meantime; that is a repeat, not a failure.
    if ((await store.booking(invoiceId))?.status === "geboekt") return { status: "geboekt", replay: true };
    throw e;
  }
}
async function decide(store: BookingStore, invoiceId: string): Promise<ProcessResult> {
  const a = await assess(store, invoiceId);
  if (a.evaluation.status === "klaar" && a.source) {
    const r = await store.post(a.companyId, invoiceId, a.source, a.evaluation.divers, a.evaluation.aankoop);
    return r.status === "geboekt" ? { status: "geboekt", replay: r.replay === true } : { status: "te_controleren", reasons: r.reasons ?? [] };
  }
  const reasons = a.evaluation.status === "te_controleren" ? a.evaluation.reasons : [{ code: "onvolledig", message: "De gegevens zijn onvolledig." }];
  const r = await store.markReview(a.companyId, invoiceId, a.source, reasons);
  return r.status === "geboekt" ? { status: "geboekt", replay: true } : { status: "te_controleren", reasons };
}

export type RunResult = { status: "uitgeschakeld" } | { status: "klaar"; booked: number; review: number; skipped: number; errors: string[] };
/** Every waiting invoice of the trusted supplier, one by one; one failure never stops the others. */
export async function processAll(store: BookingStore, today: string = new Date().toISOString().slice(0, 10)): Promise<RunResult> {
  const company = await store.company();
  if (!company) { if (store.mode === "automaat") return { status: "uitgeschakeld" }; throw new Error("Geen toegang tot dit bedrijf"); }
  const settings = await store.settings(company.id);
  if (!settings.enabled || (store.mode === "automaat" && (!settings.unattended || !settings.unattendedFrom || today < settings.unattendedFrom))) return { status: "uitgeschakeld" };
  let booked = 0, review = 0, skipped = 0; const errors: string[] = [];
  for (const id of await store.candidates(company.id)) {
    try {
      const r = await processInvoice(store, id, today);
      if (r.status === "geboekt") booked++; else if (r.status === "te_controleren") review++; else skipped++;
    } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }
  return { status: "klaar", booked, review, skipped, errors };
}
