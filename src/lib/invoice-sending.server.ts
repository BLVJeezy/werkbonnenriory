import { companyProfile } from "./company-profile";
import { documentLayout } from "./document-layout";
import { peppolIdFromVat, type InvoiceCustomer, type InvoiceLine } from './invoice';
import type { InvoicePdfData } from './invoice-pdf';
import { deliverInvoice,invoiceMail,customerDocumentMail,OKIOKI_INVOICE_EMAIL } from './invoice-delivery';
import { creditAllocationTotals, creditReference, type CreditInfo } from './credit-note-document';
import { invoiceService } from './service-date';
import { CHECK_ISSUED, customerIssued, DeliveryRejected, issueBlock, IssueBlocked, isRejection } from './invoice-issue';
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
async function sendMail(tenantId: string | null | undefined, to: string, number: string, contentBytes: string, format: "pdf" | "ubl", label = "Factuur", payload?: unknown, beforeSend?: () => Promise<void>) {
  const { resolveTenantId } = await import("./tenant.server");
  const { sendFromTenantMailbox } = await import("./tenant-mailbox.server");
  await sendFromTenantMailbox(await resolveTenantId({ tenantId }), payload ?? invoiceMail(to, number, contentBytes, format, label), beforeSend);
}

export async function sendOne(supabase: any, inv: any) {
  if (inv.status === "verzonden" && customerIssued(inv)) return { id: inv.id, ok: true as const, via: inv.sent_via };
  // Een document dat de klant nog nooit kreeg, vertrekt alleen op zijn factuurdatum en alleen als er geen onzekere verzending openstaat.
  const early = issueBlock(inv);
  if (early) return { id: inv.id, ok: false as const, error: early.text };
  const now = new Date().toISOString();
  const lock = new Date(Date.now() + 300000).toISOString();
  const { data: claimed, error: claimError } = await supabase.from("invoices")
    .update({ delivery_lock_until: lock })
    .eq("id", inv.id).neq("status", "verzonden")
    .or(`delivery_lock_until.is.null,delivery_lock_until.lt.${now}`).select("*").maybeSingle();
  if (claimError) throw new Error(claimError.message);
  if (!claimed) return { id: inv.id, ok: false as const, error: "Deze factuur wordt al verzonden; probeer later opnieuw" };
  inv = claimed;
  let started = false, mailAttempted = false, issued = customerIssued(inv);
  /** Vlak vóór de eerste aanbieding aan de klant: datum opnieuw nakijken en de poging vastleggen, zodat een onzekere uitkomst nooit blind herhaald wordt. */
  const beginIssue = async () => {
    if (issued) return;
    const block = issueBlock(inv);
    if (block) throw new IssueBlocked(block.text);
    const { data: fresh, error } = await supabase.from("invoices").update({ auto_send_started_at: new Date().toISOString() })
      .eq("id", inv.id).eq("delivery_lock_until", lock).eq("issue_date", inv.issue_date).neq("status", "verzonden").is("auto_send_started_at", null).is("pdf_sent_at", null).is("peppol_sent_at", null).select("id").maybeSingle();
    if (error) throw new IssueBlocked(`De verzending kon niet veilig gestart worden: ${error.message}`);
    if (!fresh) throw new IssueBlocked("Deze factuur is intussen gewijzigd of verzonden; vernieuw de lijst");
    started = true;
  };
  try {
    if (!issued) {
      const block = issueBlock(inv);
      if (block) throw new IssueBlocked(block.text);
      // Een eerdere poging zonder vastgelegde uitkomst telt als onzeker, tot de beheerder ze nakeek.
      let earlier = supabase.from("document_deliveries").select("created_at").eq("document_id", inv.id).in("document_type", ["factuur", "creditnota"]).neq("status", "failed");
      if (inv.issue_review_at) earlier = earlier.gt("created_at", inv.issue_review_at);
      const { data: attempts, error } = await earlier.order("created_at", { ascending: false }).limit(1);
      if (error) throw new IssueBlocked("Eerdere verzendingen konden niet gelezen worden; er is niets verstuurd");
      if (attempts?.[0]) {
        const { error: markError } = await supabase.from("invoices").update({ auto_send_started_at: attempts[0].created_at }).eq("id", inv.id);
        if (markError) throw new IssueBlocked(markError.message);
        throw new IssueBlocked(issueBlock({ ...inv, auto_send_started_at: attempts[0].created_at })?.text ?? CHECK_ISSUED);
      }
    }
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
        mailAttempted = true;
        const { prepareDocument } = await import('./document-tracking.server');
        const tracking = await prepareDocument(inv.kind === 'creditnota' ? 'creditnota' : 'factuur', inv.id, `${label} ${d.number}`, to, pdf, inv.tenant_id);
        const payload = customerDocumentMail({ to, kind: inv.kind, number: d.number, total: d.total, paidAmount: d.paidAmount, credit: d.credit, pdf, ubl, docUrl: tracking.url, okioki: !peppolActive && !inv.okioki_sent_at, profile: d.company.profile });
        await tracking.send(async () => {
          try { await sendMail(inv.tenant_id, to, d.number, pdf, "pdf", label, payload, beginIssue); }
          // Vóór de aanbieding liep iets mis (bv. mailbox niet gekoppeld): zeker niets vertrokken.
          catch (e) { throw started || e instanceof DeliveryRejected ? e : new DeliveryRejected(e instanceof Error ? e.message : String(e)); }
        });
      },
      sendUbl: (to) => sendMail(inv.tenant_id, to, d.number, ubl, "ubl", label),
      record: async (leg) => {
        const { error } = await supabase.from("invoices").update({ [leg === "pdf" ? "pdf_sent_at" : "okioki_sent_at"]: new Date().toISOString() }).eq("id", inv.id);
        if (error) throw new Error(error.message);
        if (leg === "pdf") issued = true;
      },
    });
    // Peppol leg: only for Belgian VAT customers, once (peppol_sent_at), and never blocks the mail that already went out.
    let peppolNote: string | null = null, peppolError: unknown = null;
    const peppolAccepted = async () => {
      const at = new Date().toISOString();
      const { error } = await supabase.from('invoices').update({ peppol_sent_at: at }).eq('id', inv.id);
      if (error) throw new Error(`Aanvaard door Peppol, maar niet opgeslagen: ${error.message}`);
      inv.peppol_sent_at = at; issued = true;
    };
    const peppolFailed = (e: unknown) => {
      if (e instanceof IssueBlocked) throw e;
      peppolError = e; peppolNote = `Mail verstuurd, maar Peppol mislukt: ${e instanceof Error ? e.message : String(e)}`;
    };
    if (ownLink && receiverId && !inv.peppol_sent_at) {
      try {
        const { PEPPOL_INVOICE_PROCESS, PEPPOL_INVOICE_DOCUMENT, PEPPOL_CREDIT_NOTE_DOCUMENT } = await import('./peppol-test-invoice');
        const { sendPeppolDocument } = await import('./tenant-peppol.server');
        await beginIssue();
        await sendPeppolDocument(ownLink, { recipient: receiverId, processType: PEPPOL_INVOICE_PROCESS, documentType: inv.kind === 'creditnota' ? PEPPOL_CREDIT_NOTE_DOCUMENT : PEPPOL_INVOICE_DOCUMENT, fileContent: ubl });
        await peppolAccepted();
      } catch (e) { peppolFailed(e); }
    } else if (home && peppolActive && receiverId && !inv.peppol_sent_at) {
      try {
        if (!peppyrusKey) throw new DeliveryRejected('Peppyrus-sleutel ontbreekt');
        await beginIssue();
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
        if (!res.ok) { const message = `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`; throw isRejection(res.status) ? new DeliveryRejected(message) : new Error(message); }
        await peppolAccepted();
      } catch (e) { peppolFailed(e); }
    }
    if (!d.customer.email && !inv.peppol_sent_at) {
      const message = (peppolNote as string | null)?.replace('Mail verstuurd, maar Peppol', 'Peppol') ?? 'Geen facturatie- of klantmailadres: vul dit eerst in';
      throw peppolError && !(peppolError instanceof DeliveryRejected) ? new Error(message) : new DeliveryRejected(message);
    }
    const via = peppolActive ? (inv.peppol_sent_at ? "peppol" : "email") : "okioki";
    const to = !d.customer.email ? `Peppol ${receiverId}` : peppolActive ? d.customer.email : `${d.customer.email}; cc ${OKIOKI_INVOICE_EMAIL}`;
    const { error } = await supabase.from("invoices").update({ status: "verzonden", sent_via: via, sent_to: to, sent_at: new Date().toISOString(), send_error: null, delivery_lock_until: null }).eq("id", inv.id);
    if (error) throw new Error(error.message);
    return { id: inv.id, ok: true as const, via };
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e);
    if (e instanceof IssueBlocked) {
      // Niets aangeboden: het document en zijn status blijven zoals ze waren.
      await supabase.from("invoices").update({ delivery_lock_until: null }).eq("id", inv.id);
      return { id: inv.id, ok: false as const, error: raw };
    }
    const uncertain = started && !issued && !(e instanceof DeliveryRejected);
    const msg = uncertain ? `${CHECK_ISSUED}. Uitkomst onzeker: ${raw}` : raw;
    // Een contractfactuur wordt elke vijf minuten verwerkt: na één mislukte mailpoging blijft de markering staan, zoals vroeger, zodat de cron niet blijft proberen.
    const hold = Boolean(inv.contract_id) && mailAttempted && !issued;
    const marker = hold ? { auto_send_started_at: new Date().toISOString() } : started && !issued && !uncertain ? { auto_send_started_at: null } : {};
    await supabase.from("invoices").update({ status: "fout", send_error: msg, delivery_lock_until: null, ...marker }).eq("id", inv.id);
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

