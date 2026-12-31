import { companyProfile } from "./company-profile";
import { documentLayout } from "./document-layout";
import { peppolIdFromVat, type InvoiceCustomer, type InvoiceLine } from './invoice';
import type { InvoicePdfData } from './invoice-pdf';
import { deliverInvoice,invoiceMail,customerDocumentMail,OKIOKI_INVOICE_EMAIL } from './invoice-delivery';
import { creditAllocationTotals, creditReference, type CreditInfo } from './credit-note-document';
import { invoiceService, staleDraftReason } from './service-date';
import { ownSettings } from "@/lib/tenant-settings";
const SENDER_PEPPOL_ID='0208:0840931404';
const PEPPYRUS_BASE = () => process.env['PEPPYRUS_LIVE'] === 'true' ? 'https://api.peppyrus.be/v1' : 'https://api.test.peppyrus.be/v1';
/** The Peppol address this Peppyrus account sends from (isSender), e.g. 9925:BE0840931404; falls back to the 0208 constant. Never throws. */
async function peppyrusSenderId(key: string): Promise<string> {
  try {
    const res = await fetch(`${PEPPYRUS_BASE()}/organization/peppol`, { headers: { 'X-Api-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) return SENDER_PEPPOL_ID;
    const org = await res.json() as any;
    const list: any[] = Array.isArray(org?.participants) ? org.participants : [org?.participants].filter(Boolean);
    return String(list.find(p => p?.isSender)?.participantId ?? SENDER_PEPPOL_ID);
  } catch { return SENDER_PEPPOL_ID; }
}
const b64 = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };

export async function pdfData(supabase: any, inv: any): Promise<InvoicePdfData> {
  const [{ data: s, error: settingsError }, { data: wo, error: workOrderError }] = await Promise.all([
    ownSettings(supabase.from("settings").select("*")).single(),
    inv.work_order_id ? supabase.from("work_orders").select("number").eq("id", inv.work_order_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
  ]);
  if (settingsError || !s) throw new Error("Bedrijfsinstellingen konden niet gelezen worden");
  if (workOrderError) throw new Error("De gekoppelde werkbon kon niet gelezen worden");
  let extra: { title: string; reference: string; credit?: CreditInfo } | null = null;
  if (inv.kind === "creditnota") {
    // Oorsprong: een factuur uit deze app, of de uitdrukkelijk gekoppelde geïmporteerde factuur (nummer en datum bij het koppelen bewaard).
    let originNumber: string | undefined, originDate: string | undefined;
    if (inv.credit_for) {
      const { data: orig, error } = await supabase.from("invoices").select("number, issue_date").eq("id", inv.credit_for).maybeSingle();
      if (error || !orig?.number) throw new Error("De oorspronkelijke factuur van deze creditnota kon niet gelezen worden");
      originNumber = orig.number; originDate = orig.issue_date ?? undefined;
    } else if (inv.credit_for_fin_invoice_id) {
      if (!inv.credit_origin_number) throw new Error("De gekoppelde oorspronkelijke factuur heeft geen nummer");
      originNumber = inv.credit_origin_number; originDate = inv.credit_origin_date ?? undefined;
    }
    // Alleen geregistreerde afletteringen bepalen wat verrekend of terugbetaald heet; een leesfout stopt het document.
    const { data: allocations, error: allocationError } = await supabase.from("credit_note_allocations").select("allocation_type, amount").eq("credit_note_id", inv.id).is("reversed_at", null);
    if (allocationError) throw new Error("De verrekening van deze creditnota kon niet gelezen worden");
    const credit: CreditInfo = { ...creditAllocationTotals(allocations ?? []), ...(originNumber ? { originNumber } : {}), ...(originDate ? { originDate } : {}) };
    extra = { title: "CREDITNOTA", reference: creditReference({ originNumber, originDate, fallback: inv.contract_reference }), credit };
  } else if (inv.contract_reference) {
    extra = { title: 'FACTUUR', reference: inv.contract_reference };
  } else if (!wo) {
    extra = { title: 'FACTUUR', reference: 'Directe factuur' };
  }
  const service = invoiceService(inv);
  return {
    number: inv.number, issueDate: inv.issue_date, dueDate: inv.due_date, workOrderNumber: wo?.number ?? 0,
    customer: inv.customer as InvoiceCustomer, lines: inv.lines as InvoiceLine[], vatRate: Number(inv.vat_rate),
    net: Number(inv.net), vat: Number(inv.vat), total: Number(inv.total), paidAmount: Number(inv.paid_amount),
    company: { name: s?.company_name ?? "Riory bv", vat: s?.company_vat ?? "BE0840931404", iban: s?.company_iban ?? null, bic: s?.company_bic ?? null, profile: companyProfile(s) },
    terms: s?.terms_text ?? null, note: inv.note ?? null, layout: documentLayout(s?.document_layout),
    ...(extra ?? {}),
    ...(service ? { service } : {}),
  };
}

// ---- Mail via the dedicated invoice mailbox ----
async function sendMail(tenantId: string | null | undefined, to: string, number: string, contentBytes: string, format: "pdf" | "ubl", label = "Factuur", payload?: unknown) {
  const { resolveTenantId } = await import("./tenant.server");
  const { sendFromTenantMailbox } = await import("./tenant-mailbox.server");
  await sendFromTenantMailbox(await resolveTenantId({ tenantId }), payload ?? invoiceMail(to, number, contentBytes, format, label));
}

export async function sendOne(supabase: any, inv: any) {
  if (inv.status === "verzonden") return { id: inv.id, ok: true as const, via: inv.sent_via };
  // Geen enkel kanaal mag een nooit uitgereikt document van vorig jaar alsnog met de oude datum versturen; het concept zelf blijft ongewijzigd.
  const stale = staleDraftReason(inv);
  if (stale) return { id: inv.id, ok: false as const, error: stale };
  if (inv.contract_id && inv.auto_send_started_at && !inv.pdf_sent_at) return { id: inv.id, ok: false as const, error: 'Verzending onzeker: controleer Verzonden items in Outlook vóór opnieuw verzenden.' };
  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await supabase.from("invoices")
    .update({ delivery_lock_until: new Date(Date.now() + 300000).toISOString() })
    .eq("id", inv.id).neq("status", "verzonden")
    .or(`delivery_lock_until.is.null,delivery_lock_until.lt.${now}`).select("*").maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!claimed) return { id: inv.id, ok: false as const, error: "Deze factuur wordt al verzonden; probeer later opnieuw" };
  inv = claimed;
  try {
    const d = await pdfData(supabase, inv);
    const { data: s } = await ownSettings(supabase.from("settings").select("peppol_active")).maybeSingle();
    // Het eerste bedrijf gebruikt de koppeling op serverniveau; een ander bedrijf verstuurt via zijn eigen Peppol-koppeling (echte omgeving), of anders alleen zijn klantmail.
    const home = await (await import("@/lib/tenant.server")).isHomeTenant(inv.tenant_id);
    const peppolActive = home ? Boolean(s?.peppol_active) : true;
    const label = inv.kind === "creditnota" ? "Creditnota" : "Factuur";
    const { createInvoicePdf } = await import("@/lib/invoice-pdf");
    const pdf = b64(await createInvoicePdf(d));
    const { invoiceUbl } = await import("@/lib/invoice-ubl");
    const receiverId = peppolIdFromVat(d.customer.vatNumber);
    const peppyrusKey = process.env['PEPPYRUS_API_KEY'];
    const ownLink = home ? null : await (await import("./tenant-peppol.server")).livePeppolLinkForTenant(inv.tenant_id);
    const senderId = !home ? (ownLink?.senderId ?? peppolIdFromVat(d.company.vat) ?? "") : peppolActive && receiverId && !inv.peppol_sent_at && peppyrusKey ? await peppyrusSenderId(peppyrusKey) : SENDER_PEPPOL_ID;
    const ubl = b64(new TextEncoder().encode(invoiceUbl(d, { senderId, receiverId, pdfBase64: pdf, creditNote: inv.kind === "creditnota" })));
    // Zonder klantmailadres kan het document alleen nog via Peppol vertrekken; lukt dat niet, dan blijft het onverzonden.
    const peppolRoute = Boolean(receiverId) && (home ? peppolActive : Boolean(ownLink));
    await deliverInvoice({
      peppolRoute,
      customer: d.customer, pdfSent: Boolean(inv.pdf_sent_at), okiokiSent: Boolean(inv.okioki_sent_at), peppolActive,
      sendWithCc: async (to) => {
        if (inv.contract_id) {
          const {error}=await supabase.from('invoices').update({auto_send_started_at:new Date().toISOString()}).eq('id',inv.id);
          if(error) throw error;
        }
        const { prepareDocument } = await import('./document-tracking.server');
        const tracking = await prepareDocument(inv.kind === 'creditnota' ? 'creditnota' : 'factuur', inv.id, `${label} ${d.number}`, to, pdf, inv.tenant_id);
        const payload = customerDocumentMail({ to, kind: inv.kind, number: d.number, total: d.total, paidAmount: d.paidAmount, credit: d.credit, pdf, ubl, docUrl: tracking.url, okioki: !peppolActive, profile: d.company.profile });
        await tracking.send(() => sendMail(inv.tenant_id, to, d.number, pdf, "pdf", label, payload));
      },
      sendUbl: (to) => sendMail(inv.tenant_id, to, d.number, ubl, "ubl", label),
      record: async (leg) => {
        const { error } = await supabase.from("invoices").update({ [leg === "pdf" ? "pdf_sent_at" : "okioki_sent_at"]: new Date().toISOString() }).eq("id", inv.id);
        if (error) throw new Error(error.message);
      },
    });
    // Peppol leg: only for Belgian VAT customers, once (peppol_sent_at), and never blocks the mail that already went out.
    let peppolNote: string | null = null;
    if (ownLink && receiverId && !inv.peppol_sent_at) {
      try {
        const { PEPPOL_INVOICE_PROCESS, PEPPOL_INVOICE_DOCUMENT, PEPPOL_CREDIT_NOTE_DOCUMENT } = await import('./peppol-test-invoice');
        await (await import('./tenant-peppol.server')).sendPeppolDocument(ownLink, { recipient: receiverId, processType: PEPPOL_INVOICE_PROCESS, documentType: inv.kind === 'creditnota' ? PEPPOL_CREDIT_NOTE_DOCUMENT : PEPPOL_INVOICE_DOCUMENT, fileContent: ubl });
        await supabase.from('invoices').update({ peppol_sent_at: new Date().toISOString() }).eq('id', inv.id);
        inv.peppol_sent_at = new Date().toISOString();
      } catch (e) { peppolNote = `Mail verstuurd, maar Peppol mislukt: ${e instanceof Error ? e.message : String(e)}`; }
    } else if (home && peppolActive && receiverId && !inv.peppol_sent_at) {
      try {
        if (!peppyrusKey) throw new Error('Peppyrus-sleutel ontbreekt');
        const credit = inv.kind === 'creditnota';
        const res = await fetch(`${PEPPYRUS_BASE()}/message`, {
          method: 'POST', signal: AbortSignal.timeout(30000),
          headers: { 'X-Api-Key': peppyrusKey, Accept: 'application/json', 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sender: senderId, recipient: receiverId,
            processType: 'cenbii-procid-ubl::urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
            documentType: credit
              ? 'busdox-docid-qns::urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2::CreditNote##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1'
              : 'busdox-docid-qns::urn:oasis:names:specification:ubl:schema:xsd:Invoice-2::Invoice##urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0::2.1',
            fileContent: ubl,
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
        await supabase.from('invoices').update({ peppol_sent_at: new Date().toISOString() }).eq('id', inv.id);
        inv.peppol_sent_at = new Date().toISOString();
      } catch (e) { peppolNote = `Mail verstuurd, maar Peppol mislukt: ${e instanceof Error ? e.message : String(e)}`; }
    }
    if (!d.customer.email && !inv.peppol_sent_at) throw new Error(peppolNote ? peppolNote.replace('Mail verstuurd, maar Peppol', 'Peppol') : 'Geen facturatie- of klantmailadres: vul dit eerst in');
    const via = peppolActive ? (inv.peppol_sent_at ? "peppol" : "email") : "okioki";
    const to = !d.customer.email ? `Peppol ${receiverId}` : peppolActive ? d.customer.email : `${d.customer.email}; cc ${OKIOKI_INVOICE_EMAIL}`;
    const { error } = await supabase.from("invoices").update({ status: "verzonden", sent_via: via, sent_to: to, sent_at: new Date().toISOString(), send_error: null, delivery_lock_until: null }).eq("id", inv.id);
    if (error) throw new Error(error.message);
    return { id: inv.id, ok: true as const, via };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await supabase.from("invoices").update({ status: "fout", send_error: msg, delivery_lock_until: null }).eq("id", inv.id);
    return { id: inv.id, ok: false as const, error: msg };
  }
}

/** Only called after admin authorization, using the caller's RLS-scoped client. */
export async function getInvoicePdfAttachment(supabase: any, invoiceId: string) {
  const { data: inv, error } = await supabase.from('invoices').select('*').eq('id', invoiceId).single();
  if (error || !inv) throw new Error('Factuur niet gevonden');
  const { createInvoicePdf } = await import('@/lib/invoice-pdf');
  return { number: inv.number as string, base64: b64(await createInvoicePdf(await pdfData(supabase, inv))) };
}

