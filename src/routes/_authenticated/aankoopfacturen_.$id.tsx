import { SearchableSelect } from "@/components/SearchableSelect";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { PAYMENT_METHODS, deductibleVat, supplierVatWarning } from "@/lib/supplier-rules";
import { euro } from "@/lib/billing";
import { normalizePurchaseInvoice, fillMissingVatRates, lineTotals, purchaseInvoiceWarnings, setPurchaseLineDiscount, setPurchaseDocumentDiscount, applyPurchaseLines, editPurchaseLine, purchaseLineFromFormula, purchaseLineNetIsManual, purchaseLineSums, purchaseTotalsDeviation, type PurchaseLine } from "@/lib/purchase-invoice";
import { bookPurchaseInvoice, listExpenseAccounts, suggestPurchaseAccounts } from "@/lib/purchase-booking.functions";
import { lineAccountChoices } from "@/lib/purchase-booking";
import { paymentCommunication, paymentMethodLock, supplierBankWarnings, creditorBank } from "@/lib/purchase-booking";
import { bankOfIban, nextBic } from "@/lib/iban-bic";
import { attachPurchasePdf, setPurchaseInvoiceStatus, updatePurchaseInvoice } from "@/lib/purchase-invoices.functions";
import { PdfPreview } from "@/components/PdfPreview";
import { PayrollPostedNotice } from "@/components/payroll-booking/PostedNotice";
import { readLoanSchedule, createLoanFromSchedule, type LoanDraft } from "@/lib/loans.functions";
import { MarkPurchasePaid, UndoPurchasePaid } from '@/components/MarkPurchasePaid';
import { PurchaseDepreciation, brusselsToday, depreciationStore, loadLinkedPlans } from "@/components/PurchaseDepreciation";
import { arrangePurchaseDepreciation, depreciationDraftErrors, depreciationRuleFor, type DeprDraft } from "@/lib/purchase-depreciation";

export const Route = createFileRoute("/_authenticated/aankoopfacturen_/$id")({
  head: () => ({ meta: [{ title: "Aankoopfactuur controleren — Riory Werkbonnen" }, { name: "description", content: "Aankoopfactuur naast het originele document controleren en boeken." }, { property: "og:title", content: "Aankoopfactuur controleren — Riory Werkbonnen" }, { property: "og:description", content: "Aankoopfactuur naast het originele document controleren en boeken." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
  component: Controle,
});

/** Purchase VAT always lands on the recoverable-VAT account, the same one the journal posting uses. */
const VAT_ACCOUNT = { number: "411000", name: "Terug te vorderen btw" };

type Row = {
  id: string; supplier_name: string; supplier_vat: string | null; supplier_iban: string | null; supplier_bic: string | null;
  invoice_number: string | null; invoice_date: string | null; due_date: string | null;
  lines: PurchaseLine[]; net: number; vat: number; total: number; payment_ref: string | null;
  status: string; pdf_path: string | null; kind: "factuur" | "creditnota"; paid_at: string | null; bank_payment_ref?: string | null;
  payment_method: string; supplier_vat_rule: string; vat_deductible_percent: number; supplier_id: string | null;
};

function Controle() {
  const { id } = Route.useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const update = useServerFn(updatePurchaseInvoice);
  const setStatus = useServerFn(setPurchaseInvoiceStatus);
  const uploadPdf = useServerFn(attachPurchasePdf);
  const getAccounts = useServerFn(listExpenseAccounts);
  const suggest = useServerFn(suggestPurchaseAccounts);
  const book = useServerFn(bookPurchaseInvoice);
  const { data: accounts = [] } = useQuery({ queryKey: ["expense-accounts"], queryFn: () => getAccounts() });
  const { data: suppliers = [] } = useQuery({ queryKey: ["suppliers"], queryFn: async () => (await supabase.from("suppliers").select("*").order("name")).data ?? [] });
  const { data: queue = [] } = useQuery({ queryKey: ["purchase_queue"], queryFn: async () => (await supabase.from("purchase_invoices").select("id").eq("status", "te_controleren").order("created_at", { ascending: false })).data ?? [] });
  const [edit, setEdit] = useState<Row | null>(null);
  // An account already saved on a line (e.g. a 45x payable on a payroll invoice) is not in the cost/investment list; it must still be shown.
  const missing = accounts.length ? [...new Set((edit?.lines ?? []).flatMap((l) => (l.account && !accounts.some((a) => a.number === l.account) ? [l.account] : [])))].sort() : [];
  const { data: missingNames = [] } = useQuery({ queryKey: ["line-account-names", missing.join(",")], enabled: missing.length > 0, queryFn: async () => (await supabase.from("fin_accounts").select("number,name").in("number", missing)).data ?? [] });
  const lineAccounts = lineAccountChoices(accounts, missing, missingNames);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBase64, setPdfBase64] = useState<string | null>(null);
  const [sources, setSources] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [allDiscount, setAllDiscount] = useState(0);
  const [allDiscountMode, setAllDiscountMode] = useState<"percent" | "amount">("percent");
  const [discountModes, setDiscountModes] = useState<Record<number, "percent" | "amount">>({});
  const readLoan = useServerFn(readLoanSchedule);
  const createLoan = useServerFn(createLoanFromSchedule);
  const [loan, setLoan] = useState<LoanDraft | null>(null);
  const { data: loans = [], refetch: refetchLoans } = useQuery({ queryKey: ["purchase-loans", id], queryFn: async () => ((await supabase.from("fin_loans").select("id,name,credit_number,account_long,account_short").eq("purchase_invoice_id", id)).data ?? []) as { id: string; name: string; credit_number: string | null; account_long: string | null; account_short: string | null }[] });
  async function uploadLoan(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer()); let bin = "";
      for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
      setLoan(await readLoan({ data: { purchaseId: id, base64: btoa(bin), mime: file.type } }));
    } catch (e) { toast.error(e instanceof Error ? e.message : "Uitlezen mislukt"); }
    setBusy(false);
  }
  async function saveLoan() {
    if (!loan) return;
    setBusy(true);
    try {
      const r = await createLoan({ data: { purchaseId: id, draft: loan } });
      toast.success(`Lening aangemaakt met rekeningen ${r.long} en ${r.short}`);
      setLoan(null); await refetchLoans();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Lening aanmaken mislukt"); }
    setBusy(false);
  }
  const [assetLine, setAssetLine] = useState<number | null>(null);
  const [asset, setAsset] = useState({ name: "", account: "230000", start: "", life: "60", residual: "0" });
  const { data: assets = [], refetch: refetchAssets } = useQuery({ queryKey: ["purchase-assets", id], queryFn: () => loadLinkedPlans(id) });
  const [deprDrafts, setDeprDrafts] = useState<Record<number, DeprDraft>>({});
  const locked = edit?.status === "betaald" || edit?.status === "betaling_klaargezet";
  async function capitalize() {
    if (!edit || assetLine == null) return;
    const life = Number(asset.life), residual = Number(asset.residual.replace(",", "."));
    if (!asset.name.trim() || !asset.start || !Number.isInteger(life) || life < 1 || life > 600 || !(residual >= 0)) return void toast.error("Vul naam, startdatum, levensduur (maanden) en restwaarde in");
    setBusy(true);
    try {
      if (!locked) await save();
      const { error } = await supabase.rpc("fin_capitalize_purchase_line", { _purchase: edit.id, _line_index: assetLine, _asset_account: asset.account, _life: life, _start: asset.start, _name: asset.name.trim(), _residual: residual });
      if (error) throw new Error(error.message);
      toast.success("Afschrijving aangemaakt; het schema staat bij Investeringen");
      setAssetLine(null); await refetchAssets(); await load();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Afschrijving mislukt"); }
    setBusy(false);
  }

  async function load() {
    const { data: r } = await supabase.from("purchase_invoices").select("*").eq("id", id).single();
    if (!r) { toast.error("Factuur niet gevonden"); return; }
    const row = { ...r, kind: r.kind === "creditnota" ? "creditnota" : "factuur", lines: fillMissingVatRates((r.lines ?? []) as PurchaseLine[], Number(r.net), Number(r.vat)) } as Row;
    if (row.status === "te_controleren") {
      const corrected = normalizePurchaseInvoice({ lines: row.lines, net: row.net, vat: row.vat, total: row.total });
      row.net = corrected.net; row.vat = corrected.vat; row.total = corrected.total;
    }
    row.supplier_bic = nextBic(row.supplier_iban, row.supplier_bic, row.supplier_iban);
    setEdit(row); setSources({}); setDiscountModes({}); setAllDiscount(0); setDeprDrafts({});
    setPdfUrl((old) => { if (old) URL.revokeObjectURL(old); return null; });
    setPdfBase64(null);
    if (row.pdf_path) {
      // Blob + PdfPreview i.p.v. rechtstreekse storage-URL: Chrome blokkeert PDF's in een cross-origin iframe.
      const { data: blob } = await supabase.storage.from("aankoopfacturen").download(row.pdf_path);
      if (blob) {
        setPdfUrl(URL.createObjectURL(blob));
        const buf = await blob.arrayBuffer();
        let bin = ""; const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
        setPdfBase64(btoa(bin));
      }
    }
    if (row.status !== "betaald" && row.lines.some((l) => !l.account)) {
      try {
        const s = await suggest({ data: { supplierId: row.supplier_id, supplierName: row.supplier_name, lines: row.lines } });
        setEdit((e) => e && e.id === row.id ? { ...e, lines: e.lines.map((l, i) => l.account ? l : { ...l, account: s[i]?.account ?? null }) } : e);
        setSources(Object.fromEntries(s.map((x, i) => [i, x.source ?? ""])));
      } catch { /* suggestions are optional */ }
    }
  }
  useEffect(() => { void load(); }, [id]);

  // Next = the next invoice still to check after this one, wrapping to the first.
  const others = queue.filter((q) => q.id !== id);
  const idx = queue.findIndex((q) => q.id === id);
  const nextId = (idx >= 0 ? queue.slice(idx + 1).find((q) => q.id !== id) : null)?.id ?? others[0]?.id ?? null;

  async function save(opts: { approve?: boolean; next?: boolean; bookLines?: boolean } = {}) {
    if (!edit) return;
    const linked = assets.flatMap((a) => (a.purchase_line_index == null ? [] : [a.purchase_line_index]));
    const deprErrors = edit.kind === "factuur" ? depreciationDraftErrors(edit.lines, deprDrafts, linked) : [];
    if (deprErrors.length) return void toast.error(deprErrors.join(" · "));
    setBusy(true);
    try {
      const res = await update({ data: {
        id: edit.id, kind: edit.kind, paymentMethod: edit.payment_method, supplierId: edit.supplier_id, supplierName: edit.supplier_name, supplierVat: edit.supplier_vat, supplierIban: edit.supplier_iban, supplierBic: edit.supplier_bic,
        invoiceNumber: edit.invoice_number, invoiceDate: edit.invoice_date, dueDate: edit.due_date,
        lines: edit.lines, net: Number(edit.net), vat: Number(edit.vat), total: Number(edit.total), paymentRef: paymentCommunication(edit.payment_ref, edit.invoice_number),
      } });
      if (res?.supplierSyncError) toast.warning(`Factuur opgeslagen, maar de leverancierslijst is niet bijgewerkt: ${res.supplierSyncError}`);
      if (opts.bookLines) await book({ data: { id: edit.id, lines: edit.lines } });
      if (opts.approve) await setStatus({ data: { ids: [edit.id], status: "goedgekeurd" } });
      await qc.invalidateQueries({ queryKey: ["purchase_invoices"] });
      await qc.invalidateQueries({ queryKey: ["purchase_queue"] });
      if (res?.supplierSynced) await qc.invalidateQueries({ queryKey: ["suppliers"] });
      toast.success(opts.bookLines ? "Opgeslagen en geboekt" : "Opgeslagen");
      if (edit.kind === "factuur" && Object.values(deprDrafts).some((d) => d.on)) {
        // Same flow as the check itself: link the plan to the line through the existing route, then book only what may be booked.
        try {
          const r = await arrangePurchaseDepreciation(depreciationStore, { purchaseId: edit.id, lines: edit.lines, drafts: deprDrafts, linked, activeAccounts: new Set(accounts.map((a) => a.number)), today: brusselsToday() });
          if (r.created) toast.success(`Afschrijvingsplan gekoppeld${r.posted ? `; ${r.posted} verstreken ${r.posted === 1 ? "maand" : "maanden"} geboekt` : "; nog niets in het dagboek geboekt"}`);
          for (const n of r.notes) toast.warning(n, { duration: 12000 });
        } catch (e) { toast.error(e instanceof Error ? e.message : "Afschrijving regelen mislukt", { duration: 12000 }); }
        setDeprDrafts({}); await refetchAssets(); await qc.invalidateQueries({ queryKey: ["purchase-depr-ledger", edit.id] });
      }
      if (opts.next) {
        if (nextId) nav({ to: "/aankoopfacturen/$id", params: { id: nextId } });
        else { toast.info("Alle facturen zijn gecontroleerd"); nav({ to: "/aankoopfacturen" }); }
      }
    } catch (e) { toast.error(e instanceof Error ? e.message : "Opslaan mislukt"); }
    setBusy(false);
  }

  async function voegPdfToe(file: File | undefined) {
    if (!file || !edit) return;
    if (file.size > 10000000) { toast.error("Kies een PDF van maximaal 10 MB"); return; }
    setBusy(true);
    try {
      const base64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = rej; r.readAsDataURL(file); });
      await uploadPdf({ data: { id: edit.id, base64 } });
      await load(); toast.success("Origineel PDF toegevoegd");
    } catch (e) { toast.error(e instanceof Error ? e.message : "PDF toevoegen mislukt"); }
    setBusy(false);
  }

  if (!edit) return <p className="p-4 text-muted-foreground">Factuur laden…</p>;

  const sup = suppliers.find((x) => x.id === edit.supplier_id) ?? null;
  const bank = creditorBank(edit, sup);
  const derived = bankOfIban(edit.supplier_iban ?? sup?.iban ?? null);
  const shownBic = edit.supplier_bic ?? sup?.bic ?? "";
  const shownRef = paymentCommunication(edit.payment_ref, edit.invoice_number) ?? "";
  const warnings = [...new Set([...supplierBankWarnings(sup ? bank : null, edit.payment_method, edit.status), ...purchaseInvoiceWarnings({
    supplierName: edit.supplier_name, supplierVat: edit.supplier_vat, supplierIban: edit.supplier_iban, supplierBic: edit.supplier_bic,
    invoiceNumber: edit.invoice_number, invoiceDate: edit.invoice_date, dueDate: edit.due_date,
    lines: edit.lines, net: Number(edit.net), vat: Number(edit.vat), total: Number(edit.total), paymentRef: edit.payment_ref,
  }, edit.payment_method, edit.status)])];
  const isPaid = edit.status === "betaald";
  const signedTotal = edit.kind === "creditnota" ? -Math.abs(Number(edit.total)) : Number(edit.total);
  // Every line change goes through one path, so netto, btw and totaal follow at once.
  const setLines = (lines: PurchaseLine[]) => setEdit(applyPurchaseLines(edit, lines));
  const upd = (i: number, patch: Partial<PurchaseLine>) => setLines(edit.lines.map((x, n) => (n === i ? editPurchaseLine(x, patch) : x)));
  const lineSums = purchaseLineSums(edit.lines);
  const deviation = purchaseTotalsDeviation(edit);
  const isImage = edit.pdf_path && !edit.pdf_path.toLowerCase().endsWith(".pdf");
  const canBook = !edit.lines.some((l) => !l.account);
  function discountLines(index: number | null, value: number, mode: "percent" | "amount") {
    if (!edit) return;
    const targets = edit.lines.filter((l, i) => (index === null ? l.amount >= 0 : i === index));
    if (targets.some((l) => l.vatRate == null)) { toast.error("Vul eerst het btw-tarief in voor de lijnen met korting"); return; }
    try {
      const lines = index === null ? setPurchaseDocumentDiscount(edit.lines, value, mode) : edit.lines.map((l, i) => i === index ? setPurchaseLineDiscount(l, value, mode) : l);
      setEdit(applyPurchaseLines(edit, lines));
    } catch (e) { toast.error(e instanceof Error ? e.message : "Korting niet toegepast"); }
  }

  return (
    <div className="flex min-h-0 flex-col gap-3 md:h-[calc(100dvh-7rem)]">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm"><Link to="/aankoopfacturen">← Lijst</Link></Button>
        <h1 className="min-w-0 basis-full break-words text-lg font-black uppercase sm:basis-auto sm:text-xl">{edit.supplier_name} <span className="font-mono text-base">{edit.invoice_number ?? ""}</span></h1>
        {queue.length > 0 && <span className="text-sm text-muted-foreground">{queue.length} te controleren</span>}
        {!isPaid && edit.kind === 'factuur' && <MarkPurchasePaid id={edit.id} staged={edit.status === 'betaling_klaargezet'} disabled={busy} onSaved={async () => { await Promise.all([qc.invalidateQueries({ queryKey: ['purchase_invoices'] }), qc.invalidateQueries({ queryKey: ['purchase_queue'] })]); await load(); }} />}
        {isPaid && <UndoPurchasePaid id={edit.id} bankLinked={!!edit.bank_payment_ref} disabled={busy} onSaved={async () => { await Promise.all([qc.invalidateQueries({ queryKey: ['purchase_invoices'] }), qc.invalidateQueries({ queryKey: ['purchase_queue'] })]); await load(); }} />}
        {nextId && <Button variant="ghost" size="sm" className="ml-auto" onClick={() => nav({ to: "/aankoopfacturen/$id", params: { id: nextId } })}>Overslaan →</Button>}
      </div>
      <PayrollPostedNotice purchaseInvoiceId={edit.id} />
      <div className="grid min-h-0 min-w-0 flex-1 gap-4 md:grid-cols-2">
        <div className="flex h-[45dvh] min-w-0 flex-col gap-2 md:h-auto md:min-h-0">
          {pdfUrl
            ? (isImage
              ? <img alt="Origineel aankoopdocument" src={pdfUrl} className="min-h-0 flex-1 border object-contain" />
              : <div className="min-h-0 flex-1 overflow-y-auto border">{pdfBase64 ? <PdfPreview base64={pdfBase64} /> : <p className="p-4 text-sm text-muted-foreground">Document laden…</p>}</div>)
            : <div className="flex flex-1 items-center justify-center border border-dashed p-4 text-sm text-destructive">Het originele document ontbreekt.</div>}
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="purchase-pdf" className="text-xs">{edit.pdf_path ? "Ander PDF" : "Origineel PDF toevoegen"}</Label>
            <Input id="purchase-pdf" className="h-8 min-w-0 max-w-60" type="file" accept="application/pdf,.pdf" disabled={busy} onChange={(e) => { void voegPdfToe(e.target.files?.[0]); e.target.value = ""; }} />
            {pdfUrl && <Button asChild variant="outline" size="sm"><a href={pdfUrl} target="_blank" rel="noreferrer">In nieuw venster</a></Button>}
          </div>
        </div>

        <div className="min-h-0 min-w-0 md:overflow-y-auto md:pr-2">
          <fieldset disabled={locked} className="min-w-0 space-y-3">
            {isPaid && <div className="rounded-md border-2 border-accent bg-accent p-3 font-black text-accent-foreground">✓ BETAALD{edit.paid_at ? ` op ${new Date(edit.paid_at).toLocaleDateString("nl-BE")}` : ""}</div>}
            {!isPaid && paymentMethodLock(edit.payment_method, edit.status) && <div className="rounded-md border-2 border-destructive p-2 text-sm font-bold text-destructive">{paymentMethodLock(edit.payment_method, edit.status)}</div>}
            {warnings.length > 0 && <ul className="space-y-1 rounded-md border border-destructive bg-destructive/10 p-2 text-sm">{warnings.map((w) => <li key={w}>⚠ {w}</li>)}</ul>}

            <div className="space-y-1">
              <Label htmlFor="purchase-supplier">Leverancier</Label>
              <SearchableSelect id="purchase-supplier" className={`h-10 w-full rounded-md border bg-background px-3 ${!sup ? "border-destructive" : ""}`} value={edit.supplier_id ?? ""} onChange={(e) => { const s2 = suppliers.find((x) => x.id === e.target.value); if (s2) { const iban = s2.iban ?? edit.supplier_iban; setEdit({ ...edit, supplier_id: s2.id, supplier_name: s2.name, supplier_vat: s2.vat_number, supplier_iban: iban, supplier_bic: s2.bic ?? nextBic(edit.supplier_iban, edit.supplier_bic, iban), payment_method: s2.payment_method }); } }}>
                {!sup && <option value="">— Kies uit leverancierslijst (uitgelezen: {edit.supplier_name}) —</option>}
                {suppliers.map((x) => <option key={x.id} value={x.id}>{x.name}{x.vat_number ? ` (${x.vat_number})` : ""}</option>)}
              </SearchableSelect>
              {!sup && <p className="text-xs text-muted-foreground">Staat de leverancier er niet tussen? <Link to="/leveranciers" className="underline">Voeg ze toe in de leverancierslijst</Link>.</p>}
            </div>

            <details className="rounded-md border p-2">
              <summary className="cursor-pointer text-sm font-bold">Leveranciersgegevens{sup ? `: ${edit.supplier_vat ?? sup.vat_number ?? "geen btw-nr."} · ${bank.iban ?? "geen IBAN"} · ${bank.bic ?? "geen BIC"}` : ""}</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="space-y-1"><Label>Btw-nummer</Label><Input value={edit.supplier_vat ?? sup?.vat_number ?? ""} onChange={(e) => setEdit({ ...edit, supplier_vat: e.target.value || null })} /></div>
                <div className="space-y-1"><Label>IBAN</Label><Input value={edit.supplier_iban ?? sup?.iban ?? ""} onChange={(e) => { const v = e.target.value || null; setEdit({ ...edit, supplier_iban: v, supplier_bic: nextBic(edit.supplier_iban, edit.supplier_bic, v) }); }} /></div>
                <div className="space-y-1"><Label>BIC</Label><Input placeholder="Bijv. GKCCBEBB" value={shownBic} onChange={(e) => setEdit({ ...edit, supplier_bic: e.target.value.toUpperCase().replace(/\s/g, "") || null })} />
                  {shownBic && shownBic === derived.bic && <p className="text-xs text-muted-foreground">uit IBAN — {derived.bank}</p>}
                </div>
                <div className="space-y-1"><Label htmlFor="purchase-payment">Betaalwijze</Label><SearchableSelect id="purchase-payment" className="h-10 w-full rounded-md border bg-background px-3" value={edit.payment_method} onChange={(e) => setEdit({ ...edit, payment_method: e.target.value })}>{Object.entries(PAYMENT_METHODS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SearchableSelect></div>
                <p className="text-xs text-muted-foreground sm:col-span-2">Bewerkte gegevens worden automatisch ook in de leverancierslijst bewaard.</p>
              </div>
            </details>

            <div className="flex items-center gap-2">
              <Checkbox id="purchase-credit" checked={edit.kind === "creditnota"} onCheckedChange={(c) => setEdit({ ...edit, kind: c === true ? "creditnota" : "factuur" })} />
              <Label htmlFor="purchase-credit">Dit is een creditnota</Label>
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <div className="space-y-1"><Label>Factuurnummer</Label><Input value={edit.invoice_number ?? ""} onChange={(e) => setEdit({ ...edit, invoice_number: e.target.value || null })} /></div>
              <div className="space-y-1"><Label>Factuurdatum</Label><Input type="date" value={edit.invoice_date ?? ""} onChange={(e) => setEdit({ ...edit, invoice_date: e.target.value || null })} /></div>
              <div className="space-y-1"><Label>Vervaldag</Label><Input type="date" value={edit.due_date ?? ""} onChange={(e) => setEdit({ ...edit, due_date: e.target.value || null })} /></div>
              <div className="space-y-1 sm:col-span-3"><Label>Betalingskenmerk</Label><Input value={shownRef} onChange={(e) => setEdit({ ...edit, payment_ref: e.target.value || null })} />
                <p className="text-xs text-muted-foreground">{!edit.payment_ref?.trim() && edit.invoice_number?.trim() ? "Geen kenmerk op het document; het factuurnummer wordt als mededeling gebruikt." : "Dit wordt de mededeling bij de overboeking."}</p></div>
            </div>

            <div className="space-y-2">
              <Label>Lijnen en boeking</Label>
              <div className="flex flex-wrap items-end gap-2">
                <Field label={allDiscountMode === "percent" ? "Korting alle lijnen %" : "Korting totaal € ex btw"}><Input type="number" min="0" max={allDiscountMode === "percent" ? 100 : undefined} step="0.01" className="h-8 w-24" aria-label="Korting alle lijnen" value={allDiscount} onChange={(e) => setAllDiscount(Number(e.target.value))} /></Field>
                <DiscountMode value={allDiscountMode} onChange={setAllDiscountMode} label="Soort korting alle lijnen" />
                <Button type="button" variant="outline" size="sm" onClick={() => discountLines(null, allDiscount, allDiscountMode)}>Korting toepassen</Button>
              </div>
              {edit.lines.map((l, i) => {
                const t = lineTotals(l);
                const mode = discountModes[i] ?? (l.discountPercent != null ? "percent" : l.discountAmount != null ? "amount" : "percent");
                return (
                <div key={i} className="space-y-1 rounded-md border p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input className="min-w-0 flex-1" placeholder="Omschrijving" value={l.description} onChange={(e) => upd(i, { description: e.target.value })} />
                    <Button type="button" size="sm" variant="ghost" aria-label="Lijn verwijderen" onClick={() => setLines(edit.lines.filter((_, n) => n !== i))}>✕</Button>
                  </div>
                  <div className="flex flex-wrap items-end gap-x-2 gap-y-1">
                    <Field label="Aantal"><Input type="number" step="any" className="h-8 w-16" aria-label="Aantal" value={l.quantity} onChange={(e) => upd(i, { quantity: Number(e.target.value) })} /></Field>
                    <Field label="Prijs/st"><Input type="number" step="0.01" className="h-8 w-24" aria-label="Prijs per stuk" value={l.unitPrice} onChange={(e) => upd(i, { unitPrice: Number(e.target.value) })} /></Field>
                    <Field label={mode === "percent" ? "Korting %" : "Korting € ex btw"}><Input type="number" min="0" max={mode === "percent" ? 100 : undefined} step="0.01" className="h-8 w-24" aria-label={mode === "percent" ? "Korting procent" : "Korting bedrag"} value={mode === "percent" ? l.discountPercent ?? (l.discountAmount != null && (l.discountBase ?? 0) > 0 ? Math.round(l.discountAmount / Number(l.discountBase) * 10000) / 100 : "") : l.discountAmount ?? ""} onChange={(e) => discountLines(i, Number(e.target.value), mode)} /></Field>
                    <DiscountMode value={mode} onChange={(v) => setDiscountModes(s => ({ ...s, [i]: v }))} label={`Soort korting lijn ${i + 1}`} />
                    <Field label="Btw %"><Input type="number" step="0.1" className="h-8 w-16" aria-label="Btw-tarief" placeholder="—" value={l.vatRate ?? ""} onChange={(e) => upd(i, { vatRate: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
                    <Field label="Ex btw"><Input type="number" step="0.01" className="h-8 w-24" aria-label="Bedrag exclusief btw" value={l.amount} onChange={(e) => upd(i, { amount: Number(e.target.value) })} /></Field>
                    <Field label="Btw"><p className="h-8 px-1 font-mono text-sm leading-8">{euro(t.vat)}</p></Field>
                    <Field label="Incl btw"><p className="h-8 px-1 font-mono text-sm font-bold leading-8">{euro(t.total)}</p></Field>
                  </div>
                  {purchaseLineNetIsManual(l) && (
                    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                      <span>Ex btw is hier een eigen bedrag en volgt aantal × prijs niet.</span>
                      <button type="button" className="font-bold underline" onClick={() => setLines(edit.lines.map((x, n) => (n === i ? purchaseLineFromFormula(x) : x)))}>Herbereken uit aantal × prijs</button>
                    </p>
                  )}
                  {l.vatRate == null && <p className="text-xs text-destructive">Geen btw-tarief ingevuld: voor deze lijn wordt geen btw geteld.</p>}
                  <div className="flex min-w-0 items-center gap-2">
                    <SearchableSelect aria-label="Grootboekrekening" className={`h-9 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm ${!l.account ? "border-destructive" : ""}`} value={l.account ?? ""} onChange={(e) => upd(i, { account: e.target.value || null })}>
                      <option value="">— Kies rekening —</option>
                      {lineAccounts.map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}
                    </SearchableSelect>
                    {sources[i] && <span className="text-xs text-muted-foreground">{sources[i] === "geleerd" ? "geleerd" : "AI-voorstel"}</span>}
                  </div>
                </div>
                );
              })}
              <div className="flex items-center justify-between rounded-md border bg-muted/50 p-2 text-sm">
                <span>Btw {euro(Number(edit.vat))} → <span className="font-mono">{VAT_ACCOUNT.number}</span> {VAT_ACCOUNT.name}</span>
                <span className="text-xs text-muted-foreground">automatisch</span>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => setLines([...edit.lines, { description: "", quantity: 1, unit: "st", unitPrice: 0, amount: 0 }])}>+ Lijn toevoegen</Button>
              <p className="text-xs text-muted-foreground">Ex btw = aantal × prijs − korting, btw per lijn op de cent afgerond. Netto, btw en totaal hieronder schuiven bij elke wijziging van een lijn meteen mee; omschrijving en rekening veranderen geen bedragen.</p>
            </div>

            <div className="grid grid-cols-1 gap-2 text-sm min-[380px]:grid-cols-3">
              <div><Label>Netto</Label><Input type="number" step="0.01" value={edit.net} onChange={(e) => setEdit({ ...edit, net: Number(e.target.value) })} /></div>
              <div><Label>Btw</Label><Input type="number" step="0.01" value={edit.vat} onChange={(e) => setEdit({ ...edit, vat: Number(e.target.value) })} /></div>
              <div><Label>Totaal</Label><Input type="number" step="0.01" value={edit.total} onChange={(e) => setEdit({ ...edit, total: Number(e.target.value) })} /></div>
            </div>
            <div className="rounded-md border bg-muted/50 p-2 text-xs" data-testid="purchase-line-sums">
              <p>Som van de lijnen: netto <span className="font-mono">{euro(lineSums.net)}</span> · btw <span className="font-mono">{euro(lineSums.vat)}</span> · totaal <span className="font-mono">{euro(lineSums.total)}</span></p>
              {deviation && (
                <p className="mt-1 flex flex-wrap items-center gap-x-2 font-bold">
                  <span>Het document wijkt af van de lijnen (netto {euro(deviation.net)}, btw {euro(deviation.vat)}, totaal {euro(deviation.total)}). Dat verschil uit het document of uit je eigen invoer blijft bewaard bij wijzigingen en bij opslaan.</span>
                  <button type="button" className="underline" onClick={() => setEdit({ ...edit, ...lineSums })}>Totalen gelijkzetten aan de lijnen</button>
                </p>
              )}
            </div>
            <p className="text-xs text-muted-foreground">Aftrekbare btw: {euro(deductibleVat(Number(edit.vat), Number(edit.vat_deductible_percent)))} ({edit.vat_deductible_percent}%){supplierVatWarning(Number(edit.net), Number(edit.vat), edit.supplier_vat_rule) ? ` — ${supplierVatWarning(Number(edit.net), Number(edit.vat), edit.supplier_vat_rule)}` : ""}</p>
            <div className="flex items-center justify-between rounded-md border-2 border-primary p-2">
              <span className="font-black uppercase">{edit.kind === "creditnota" ? "Te ontvangen" : "Te betalen"}</span>
              <span className="font-mono text-xl font-black">{euro(isPaid ? 0 : signedTotal)}</span>
            </div>
          </fieldset>
          {edit.kind === "factuur" && (
            <div className="mt-3 space-y-2 rounded-md border p-2">
              <p className="text-sm font-bold">Lening</p>
              {loans.map((l) => <p key={l.id} className="text-xs text-primary">{l.name} · krediet {l.credit_number} · rekeningen {l.account_long} / {l.account_short} · staat bij Leningen</p>)}
              {!loan ? (
                <Button asChild type="button" size="sm" variant="outline" disabled={busy}>
                  <label className="cursor-pointer">{busy ? "Bezig…" : "Aflossingstabel toevoegen"}<input type="file" accept="application/pdf,image/jpeg,image/png" className="hidden" onChange={(e) => { void uploadLoan(e.target.files?.[0]); e.target.value = ""; }} /></label>
                </Button>
              ) : (
                <div className="grid gap-2 rounded-md border bg-muted/50 p-2 sm:grid-cols-2">
                  <Field label="Naam lening"><Input className="h-8" value={loan.name} onChange={(e) => setLoan({ ...loan, name: e.target.value })} /></Field>
                  <Field label="Kredietnummer"><Input className="h-8" value={loan.creditNumber} onChange={(e) => setLoan({ ...loan, creditNumber: e.target.value })} /></Field>
                  <Field label="Kapitaal €"><Input type="number" step="0.01" className="h-8" value={loan.principal} onChange={(e) => setLoan({ ...loan, principal: Number(e.target.value) })} /></Field>
                  <Field label="Rentevoet % per jaar"><Input type="number" step="0.0001" className="h-8" value={loan.annualRate} onChange={(e) => setLoan({ ...loan, annualRate: Number(e.target.value) })} /></Field>
                  <Field label="Startdatum"><Input type="date" className="h-8" value={loan.startDate} onChange={(e) => setLoan({ ...loan, startDate: e.target.value })} /></Field>
                  <p className="self-end text-xs text-muted-foreground">{loan.rows.length} vervaldagen · kapitaal {euro(loan.rows.reduce((t, r) => t + r.capital, 0))} · interest {euro(loan.rows.reduce((t, r) => t + r.interest, 0))}</p>
                  <div className="max-h-48 overflow-auto font-mono text-xs sm:col-span-2">{loan.rows.map((r, i) => <div key={i} className="flex justify-between gap-2"><span>{r.dueDate}</span><span>kapitaal {euro(r.capital)} · interest {euro(r.interest)}</span></div>)}</div>
                  <p className="text-xs text-muted-foreground sm:col-span-2">Er worden twee nieuwe rekeningen aangemaakt: Financiering {loan.creditNumber || "…"} (&gt; 1 jaar, 173…) en (binnen het jaar, 423…).</p>
                  <div className="flex gap-2 sm:col-span-2">
                    <Button type="button" size="sm" disabled={busy} onClick={saveLoan}>Lening aanmaken</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setLoan(null)}>Annuleren</Button>
                  </div>
                </div>
              )}
            </div>
          )}
          {edit.kind === "factuur" && (
            <div className="mt-3 space-y-2 rounded-md border p-2">
              <p className="text-sm font-bold">Afschrijving</p>
              <PurchaseDepreciation purchaseId={edit.id} lines={edit.lines} fallbackName={`${edit.supplier_name} ${edit.invoice_number ?? ""}`.trim()} invoiceDate={edit.invoice_date} locked={!!locked} plans={assets} drafts={deprDrafts} onDrafts={setDeprDrafts} accounts={accounts} onChanged={() => { void refetchAssets(); }} />
              {edit.lines.map((l, i) => assets.some((a) => a.purchase_line_index === i) || (!locked && depreciationRuleFor(l.account))
                ? null
                : assetLine === i
                  ? <div key={i} className="grid gap-2 rounded-md border bg-muted/50 p-2 sm:grid-cols-2">
                      <Field label="Naam investering"><Input className="h-8" value={asset.name} onChange={(e) => setAsset({ ...asset, name: e.target.value })} /></Field>
                      <Field label="Investeringsrekening"><SearchableSelect aria-label="Investeringsrekening" className="h-8 w-full rounded-md border bg-background px-2 text-sm" value={asset.account} onChange={(e) => setAsset({ ...asset, account: e.target.value })}>{accounts.filter((a) => a.number.startsWith("2")).map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}</SearchableSelect></Field>
                      <Field label="Start (factuurdatum)"><Input type="date" className="h-8" value={asset.start} onChange={(e) => setAsset({ ...asset, start: e.target.value })} /></Field>
                      <Field label="Levensduur (maanden)"><Input type="number" className="h-8" value={asset.life} onChange={(e) => setAsset({ ...asset, life: e.target.value })} /></Field>
                      <Field label="Restwaarde €"><Input className="h-8" value={asset.residual} onChange={(e) => setAsset({ ...asset, residual: e.target.value })} /></Field>
                      <div className="flex items-end gap-2">
                        <Button type="button" size="sm" disabled={busy} onClick={capitalize}>Afschrijving maken</Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setAssetLine(null)}>Annuleren</Button>
                      </div>
                      <p className="text-xs text-muted-foreground sm:col-span-2">{l.description} · {euro(Number(l.amount))} ex btw, per dag afgeschreven vanaf de startdatum.</p>
                    </div>
                  : <Button key={i} type="button" size="sm" variant="outline" className="mr-2" onClick={() => { setAssetLine(i); setAsset({ name: l.description || `${edit.supplier_name} ${edit.invoice_number ?? ""}`.trim(), account: l.account?.startsWith("2") ? l.account : "230000", start: edit.invoice_date ?? "", life: "60", residual: "0" }); }}>Afschrijving maken{edit.lines.length > 1 ? `: ${(l.description || `lijn ${i + 1}`).slice(0, 40)}` : ""}</Button>)}
            </div>
          )}
          {!locked && (
            <div className="sticky bottom-0 z-10 mt-3 flex flex-wrap gap-2 border-t bg-background py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
              <Button disabled={busy || !sup || !canBook} title={!sup ? "Kies eerst een leverancier" : !canBook ? "Kies voor elke lijn een rekening" : undefined} onClick={() => save({ approve: true, bookLines: true, next: true })}>Opslaan en volgende →</Button>
              <Button variant="outline" disabled={busy} onClick={() => save()}>Opslaan</Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Tiny labelled box so one purchase line reads like the document it came from. */
function DiscountMode({ value, onChange, label }: { value: "percent" | "amount"; onChange: (v: "percent" | "amount") => void; label: string }) {
  return <ToggleGroup type="single" variant="outline" size="sm" value={value} aria-label={label} onValueChange={v => { if (v === "percent" || v === "amount") onChange(v); }}>
    <ToggleGroupItem value="percent" aria-label={`${label} percentage`} title="Percentage">%</ToggleGroupItem>
    <ToggleGroupItem value="amount" aria-label={`${label} bedrag`} title="Bedrag exclusief btw">€</ToggleGroupItem>
  </ToggleGroup>;
}

/** Tiny labelled box so one purchase line reads like the document it came from. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      {children}
    </div>
  );
}
