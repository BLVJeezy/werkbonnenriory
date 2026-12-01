/**
 * The booking flow for one payroll invoice, independent of where data lives: the database and file
 * storage sit behind BookingStore, so the same flow runs for the admin's session and in tests.
 * Switched off = no writes at all. A stored annex is re-read and its content hash re-checked on
 * every run; the database function re-checks everything again before it books both journals.
 */
import type { PdfPage } from "../payroll/order-list";
import { looksLikeAnnex, parseAnnex, type ParsedAnnex } from "./annex";
import { evaluate, type ChartAccount, type Evaluation, type InvoiceFacts, type Ledger, type Reason, type Settings } from "./rules";
import { embeddedPdfs, ublFacts } from "./ubl";

export type BookingRow = { status: "te_controleren" | "geboekt"; period: string | null; annexDocumentId: string | null; annexSha256: string | null; annexPath: string | null; reasons: Reason[] };
export type StoredInvoice = InvoiceFacts & { ublPath: string | null; supplierName: string };
export type BookingStore = {
  company(): Promise<{ id: string } | null>;
  settings(companyId: string): Promise<Settings>;
  chart(companyId: string): Promise<ChartAccount[]>;
  invoice(id: string): Promise<StoredInvoice | null>;
  /** Peppol invoices of the trusted supplier that are not booked by this feature yet. */
  candidates(companyId: string): Promise<string[]>;
  booking(invoiceId: string): Promise<BookingRow | null>;
  ledger(companyId: string, invoice: StoredInvoice, period: string | null): Promise<Ledger>;
  readFile(path: string): Promise<Uint8Array | null>;
  /** Content-addressed and never overwritten: an existing file at the path is left as it is. */
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  /** Calls a database function with the caller's own rights; throws the database's message on refusal. */
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
  pdfPages(bytes: Uint8Array): Promise<PdfPage[]>;
};
export type ProcessResult =
  | { status: "uitgeschakeld" }
  | { status: "geboekt"; replay: boolean }
  | { status: "te_controleren"; reasons: Reason[] };

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const readAnnex = async (store: BookingStore, bytes: Uint8Array): Promise<ParsedAnnex | null> => {
  try { return parseAnnex(await store.pdfPages(bytes)); } catch { return null; }
};

/** Stores the original annex under its content hash and records hash, document number and period with the invoice. */
export async function storeAnnex(store: BookingStore, companyId: string, invoiceId: string, bytes: Uint8Array): Promise<{ ok: true; annex: ParsedAnnex } | { ok: false; message: string }> {
  const annex = await readAnnex(store, bytes);
  if (!annex) return { ok: false, message: "Het bestand is geen leesbare PDF." };
  if (!looksLikeAnnex(annex)) return { ok: false, message: "Dit is niet de boekhoudbijlage: het Divers dagboek, het Aankoopdagboek of het documentnummer ontbreekt." };
  if (!annex.period) return { ok: false, message: "De loonperiode staat niet eenduidig op de bijlage." };
  const sha = await sha256Hex(bytes), path = `loonbijlage/${sha}.pdf`;
  await store.writeFile(path, bytes);
  await store.rpc("payroll_booking_attach_annex", { _company: companyId, _invoice: invoiceId, _sha256: sha, _path: path, _document_id: annex.documentId, _period: `${annex.period}-01` });
  return { ok: true, annex };
}

export type Assessment = { companyId: string; invoice: StoredInvoice; booking: BookingRow | null; settings: Settings; evaluation: Evaluation };

/** Reads everything again from the stored originals and decides. Writes only when `attachEmbedded` finds the annex inside the Peppol document. */
export async function assess(store: BookingStore, invoiceId: string, opts: { attachEmbedded: boolean }): Promise<Assessment> {
  const company = await store.company();
  if (!company) throw new Error("Geen toegang tot dit bedrijf");
  const invoice = await store.invoice(invoiceId);
  if (!invoice) throw new Error("Factuur niet gevonden");
  const [settings, chart] = await Promise.all([store.settings(company.id), store.chart(company.id)]);
  let booking = await store.booking(invoiceId);
  const extra: Reason[] = [];
  const ublBytes = invoice.ublPath ? await store.readFile(invoice.ublPath) : null;
  const xml = ublBytes ? new TextDecoder().decode(ublBytes) : null;
  let annex: ParsedAnnex | null = null;
  if (booking?.annexPath && booking.annexSha256) {
    const bytes = await store.readFile(booking.annexPath);
    if (!bytes || (await sha256Hex(bytes)) !== booking.annexSha256) extra.push({ code: "bijlage_gewijzigd", message: "De bewaarde bijlage ontbreekt of is niet meer het originele bestand." });
    else {
      annex = await readAnnex(store, bytes);
      if (annex && (annex.documentId !== booking.annexDocumentId || annex.period !== booking.period)) extra.push({ code: "bijlage_gewijzigd", message: "Documentnummer of loonperiode van de bijlage verschilt van wat is vastgelegd." });
    }
  } else if (xml) {
    const found: { bytes: Uint8Array; annex: ParsedAnnex }[] = [];
    for (const b64 of embeddedPdfs(xml)) {
      let bytes: Uint8Array; try { bytes = fromBase64(b64); } catch { continue; }
      const a = await readAnnex(store, bytes);
      if (a && looksLikeAnnex(a)) found.push({ bytes, annex: a });
    }
    if (found.length > 1) extra.push({ code: "bijlage_meerdere", message: "Het Peppol-document bevat meer dan één boekhoudbijlage." });
    const only = found.length === 1 ? found[0] : undefined;
    if (only) {
      annex = only.annex;
      if (opts.attachEmbedded && only.annex.period) {
        const stored = await storeAnnex(store, company.id, invoiceId, only.bytes);
        if (stored.ok) booking = await store.booking(invoiceId);
      }
    }
  }
  const ledger = await store.ledger(company.id, invoice, annex?.period ?? null);
  const evaluation = evaluate({ invoice, ubl: xml ? ublFacts(xml) : null, annex, settings, chart, ledger, extraReasons: extra });
  return { companyId: company.id, invoice, booking, settings, evaluation };
}

/** Books one invoice or sends it to review. Repeating it returns the earlier booking; switched off does nothing. */
export async function processInvoice(store: BookingStore, invoiceId: string): Promise<ProcessResult> {
  const company = await store.company();
  if (!company) throw new Error("Geen toegang tot dit bedrijf");
  if (!(await store.settings(company.id)).enabled) return { status: "uitgeschakeld" };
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
  const a = await assess(store, invoiceId, { attachEmbedded: true });
  if (a.evaluation.status === "klaar") {
    const r = (await store.rpc("payroll_booking_post", { _company: a.companyId, _invoice: invoiceId, _divers: a.evaluation.divers, _aankoop: a.evaluation.aankoop })) as { status: string; replay?: boolean; reasons?: Reason[] };
    return r.status === "geboekt" ? { status: "geboekt", replay: r.replay === true } : { status: "te_controleren", reasons: r.reasons ?? [] };
  }
  const r = (await store.rpc("payroll_booking_mark_review", { _company: a.companyId, _invoice: invoiceId, _reasons: a.evaluation.reasons })) as { status: string };
  return r.status === "geboekt" ? { status: "geboekt", replay: true } : { status: "te_controleren", reasons: a.evaluation.reasons };
}

/** Every waiting invoice of the trusted supplier, one by one; one failure never stops the others. */
export async function processAll(store: BookingStore): Promise<{ status: "uitgeschakeld" } | { status: "klaar"; booked: number; review: number; errors: string[] }> {
  const company = await store.company();
  if (!company) throw new Error("Geen toegang tot dit bedrijf");
  if (!(await store.settings(company.id)).enabled) return { status: "uitgeschakeld" };
  let booked = 0, review = 0; const errors: string[] = [];
  for (const id of await store.candidates(company.id)) {
    try { const r = await processInvoice(store, id); if (r.status === "geboekt") booked++; else if (r.status === "te_controleren") review++; }
    catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }
  return { status: "klaar", booked, review, errors };
}
