import { SearchableSelect } from "@/components/SearchableSelect";
import { OpenEye, useOpens } from "@/components/OpenEye";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { euro, VAT_RATES } from "@/lib/billing";
import { formatAddress } from "@/lib/address";
import type { InvoiceCustomer, InvoiceLine } from "@/lib/invoice";
import { discountLabel, quoteExecution, quoteLine, quoteOptionsTotals, quoteTotals, QUOTE_STATUS, titleTotal } from "@/lib/quote";
import { splitLineText } from "@/lib/line-text";
import { assignQuoteCrew, convertQuoteToTask, createQuote, deleteQuote, quotePdf, sendQuote, updateQuote } from "@/lib/quotes.functions";
import { quoteDistance } from "@/lib/distance.functions";
import { vatRateForCustomer } from "@/lib/vat-number";
import { useVatExempt } from "@/lib/use-vat-exempt";
import { DocumentReport } from '@/components/DocumentReport';
import { allCustomers } from '@/lib/customers';
import { CustomerPicker } from '@/components/CustomerPicker';
import { SearchSelect } from '@/components/SearchSelect';
import { InsurancePhotoPicker } from '@/components/InsurancePhotoPicker';
import { suggestInsuranceQuote } from '@/lib/insurance-quote-ai.functions';
import { ProductPhotoGallery } from '@/components/ProductPhotos';
import { quoteProductValues } from '@/lib/product-photos';
import { QuoteSectionsManager, quoteSectionsQuery } from '@/components/QuoteSectionsManager';
import { keepGroupsTogether, moveGroup, moveLine } from '@/lib/quote-line-order';
import { PdfPreview } from '@/components/PdfPreview';
import { REPEAT_PRESETS, repeatLabel, type RepeatUnit } from "@/lib/recurrence";
import { frequencyKey, frequencyLabel, parseFrequency, splitByFrequency } from '@/lib/contract-frequency';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ownSettings } from "@/lib/tenant-settings";

export const Route = createFileRoute("/_authenticated/offertes")({
  validateSearch: (s: Record<string, unknown>): { bewerk?: string } => (typeof s["bewerk"] === "string" ? { bewerk: s["bewerk"] } : {}),
  head: () => ({ meta: [{ title: "Offertes — Riory Werkbonnen" }, { name: "description", content: "Riory-offertes maken, versturen ter ondertekening en omzetten in taken." }, { property: "og:title", content: "Offertes — Riory Werkbonnen" }, { property: "og:description", content: "Riory-offertes maken, versturen ter ondertekening en omzetten in taken." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
  component: Offertes,
});

type Line = { group?: string | undefined; title: string; detail: string; quantity: string; unit: string; unitPrice: string; discount: string; optional: boolean; photoPaths?: string[]; freq?: string };
const emptyLine: Line = { title: "", detail: "", quantity: "1", unit: "st", unitPrice: "", discount: "0", optional: false };
/** What the customer will read under this line in the PDF and on the signing page; "" without a real discount. */
const lineDiscountText = (l: Line) => discountLabel(quoteLine("", Number(l.quantity) || 1, l.unit || "st", Number(l.unitPrice.replace(",", ".")) || 0, Number(l.discount.replace(",", ".")) || 0), euro);
/** The stored line text keeps its old shape: product name on the first line, long description below it. */
const lineText = (l: Line) => [l.title.trim(), l.detail.trim()].filter(Boolean).join("\n");

function Offertes() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { bewerk } = Route.useSearch();
  const create = useServerFn(createQuote);
  const update = useServerFn(updateQuote);
  const send = useServerFn(sendQuote);
  const remove = useServerFn(deleteQuote);
  const getPdf = useServerFn(quotePdf);
  const convert = useServerFn(convertQuoteToTask);
  const assignCrew = useServerFn(assignQuoteCrew);
  const calcKm = useServerFn(quoteDistance);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [editCustomer, setEditCustomer] = useState<InvoiceCustomer | null>(null);
  const [customerId, setCustomerId] = useState("");
  const exempt = useVatExempt();
  const [chosenVatRate, setVatRate] = useState("21");
  // Kleineondernemersregeling: een offerte bevat nooit btw.
  const vatRate = exempt ? "0" : chosenVatRate;
  const [intro, setIntro] = useState("");
  const [lines, setLines] = useState<Line[]>([{ ...emptyLine }]);
  const [kmOn, setKmOn] = useState(false);
  const [km, setKm] = useState<number | null>(null);
  const [kmBusy, setKmBusy] = useState(false);
  const [siteOn, setSiteOn] = useState(false);
  const [siteStreet, setSiteStreet] = useState("");
  const [siteHouseNumber, setSiteHouseNumber] = useState("");
  const [sitePostalCode, setSitePostalCode] = useState("");
  const [siteCity, setSiteCity] = useState("");
  const [kind, setKind] = useState<"offerte" | "verzekering" | "contract">("offerte");
  const [contractEvery, setContractEvery] = useState("6");
  const [contractUnit, setContractUnit] = useState<RepeatUnit>("maand");
  const [contractStartDate, setContractStartDate] = useState("");
  const [contractEndDate, setContractEndDate] = useState("");
  const [editCustomerId, setEditCustomerId] = useState<string | null>(null);
  const [damageCause, setDamageCause] = useState("");
  const [damageFindings, setDamageFindings] = useState("");
  const [photoPaths, setPhotoPaths] = useState<string[]>([]);
  const [aiNotes, setAiNotes] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const suggest = useServerFn(suggestInsuranceQuote);
  const bestek = kind === "verzekering";

  const opensQ = useOpens(["offerte"]);
  const { data: quotes = [] } = useQuery({
    queryKey: ["quotes"],
    queryFn: async () => (await supabase.from("quotes").select("*").order("created_at", { ascending: false })).data ?? [],
  });
  const { data: customers = [] } = useQuery({
    queryKey: ["customers"],
    queryFn: () => allCustomers(supabase),
  });
  // Uitvoeringsstatus van de taken die uit goedgekeurde offertes ontstonden.
  const quoteTaskIds = quotes.map((q) => q.work_order_id).filter(Boolean) as string[];
  const { data: quoteTasks = [] } = useQuery({
    queryKey: ["quote_tasks", quoteTaskIds.join(",")],
    enabled: quoteTaskIds.length > 0,
    queryFn: async () => (await supabase.from("work_orders").select("id, status, scheduled_date, signed_at").in("id", quoteTaskIds)).data ?? [],
  });
  const taskById = new Map(quoteTasks.map((t) => [t.id, t]));
  const { data: crews = [] } = useQuery({
    queryKey: ["quote_crews"],
    queryFn: async () => (await supabase.from("technicians").select("id, name").order("name")).data ?? [],
  });
  const { data: products = [] } = useQuery({
    queryKey: ["products"],
    queryFn: async () => (await supabase.from("products").select("*").order("name")).data ?? [],
  });
  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: async () => (await ownSettings(supabase.from("settings").select("km_rate, base_address")).single()).data,
  });
  const { data: sections = [] } = useQuery(quoteSectionsQuery);
  const [showSections, setShowSections] = useState(false);
  const [customTitle, setCustomTitle] = useState("");
  const kmRate = Number(settings?.km_rate ?? 0);
  function toggleSection(name: string, on: boolean) {
    if (!on) {
      if (lines.some((l) => l.group === name && lineText(l)) && !confirm(`Titel "${name}" en de lijnen eronder verwijderen?`)) return;
      setLines((ls) => { const rest = ls.filter((l) => l.group !== name); return rest.length ? rest : [{ ...emptyLine }]; });
      return;
    }
    const sec = sections.find((x) => x.name === name);
    const added: Line[] = (sec?.items ?? []).flatMap((it) => {
      const p = products.find((x) => x.id === it.product_id);
      return p ? [{ ...emptyLine, ...quoteProductValues(p), quantity: String(it.quantity), group: name }] : [];
    });
    if (added.length) toast.success(`${added.length} product${added.length === 1 ? "" : "en"} toegevoegd onder "${name}"`);
    else toast.warning(`"${name}" heeft nog geen vaste producten. Voeg ze toe via Titels beheren.`);
    // Een nieuwe titel komt onderaan; de volgorde die je zelf koos blijft staan.
    setLines((ls) => keepGroupsTogether([...ls.filter((l) => lineText(l) || l.group), ...(added.length ? added : [{ ...emptyLine, group: name }])]));
  }
  function addCustomTitle() {
    const name = customTitle.trim();
    if (!name) return;
    if (lines.some((l) => l.group === name)) { toast.warning(`Titel "${name}" staat al op de offerte`); return; }
    setLines((ls) => [...ls.filter((l) => lineText(l) || l.group), { ...emptyLine, group: name }]);
    setCustomTitle("");
  }
  const refresh = () => qc.invalidateQueries({ queryKey: ["quotes"] });
  /** Een eigen frequentie hoort alleen bij een contractvoorstel; anders volgt de lijn het voorstel. */
  const lineRepeat = (l: Line) => { const f = kind === "contract" ? parseFrequency(l.freq) : null; return f ? { repeatEvery: f.every, repeatUnit: f.unit } : {}; };
  const frequencyOptions = (current: string | undefined) => {
    const own = parseFrequency(current);
    return <>
      <option value="">Zoals het contract ({repeatLabel(Number(contractEvery) || 6, contractUnit)})</option>
      {REPEAT_PRESETS.map((p) => <option key={p.label} value={`${p.every}-${p.unit}`}>{p.label}</option>)}
      {own && !REPEAT_PRESETS.some((p) => p.every === own.every && p.unit === own.unit) && <option value={frequencyKey(own)}>{frequencyLabel(own)}</option>}
    </>;
  };
  const freqSelect = "h-9 max-w-full rounded-md border bg-background px-2 text-sm text-foreground";

  const parsedLines: InvoiceLine[] = [
    ...keepGroupsTogether(lines)
      .filter((l) => lineText(l))
      .map((l) => ({ ...quoteLine(lineText(l), Number(l.quantity) || 1, l.unit || "st", Number(l.unitPrice.replace(",", ".")) || 0, Number(l.discount.replace(",", ".")) || 0), optional: l.optional, photoPaths: l.photoPaths ?? [], ...(l.group ? { group: l.group } : {}), ...lineRepeat(l) })),
    ...(kmOn && km ? [quoteLine(`Verplaatsing heen en terug (${km} km)`, km, "km", kmRate)] : []),
  ];
  const totals = quoteTotals(parsedLines, Number(vatRate));
  const contractFrequency = { every: Number(contractEvery) || 6, unit: contractUnit };
  const frequencyGroups = kind === "contract" ? splitByFrequency(parsedLines.filter((l) => !l.optional), contractFrequency) : [];
  const optionsTotals = quoteOptionsTotals(parsedLines, Number(vatRate));

  const siteAddressText = () => formatAddress({ street: siteStreet || null, house_number: siteHouseNumber || null, postal_code: sitePostalCode || null, city: siteCity || null });

  async function toggleKm(on: boolean) {
    setKmOn(on);
    if (!on) { setKm(null); return; }
    const site = siteOn ? siteAddressText() : null;
    const c = (editCustomer ?? customers.find((x) => x.id === customerId) ?? null) as Record<string, string | null | undefined> | null;
    const address = site ?? (c
      ? formatAddress({
          street: c["street"] ?? null,
          house_number: c["house_number"] ?? c["houseNumber"] ?? null,
          postal_code: c["postal_code"] ?? c["postalCode"] ?? null,
          city: c["city"] ?? null,
        })
      : null);
    if (!address) { toast.error(siteOn ? "Vul het werfadres in" : "De klant heeft geen adres"); setKmOn(false); return; }
    setKmBusy(true);
    try {
      const r = await calcKm({ data: { address } });
      if (r.km == null) { toast.error("Afstand niet gevonden voor dit adres"); setKmOn(false); }
      else setKm(r.km);
    } catch { toast.error("Afstand berekenen mislukt"); setKmOn(false); }
    setKmBusy(false);
  }

  function setLine(i: number, patch: Partial<Line>) {
    setLines((ls) => ls.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  }
  function pickProduct(i: number, productId: string) {
    const p = products.find((x) => x.id === productId);
    if (p) {
      setLine(i, quoteProductValues(p));
    }
  }

  function openEdit(q: (typeof quotes)[number]) {
    setEditId(q.id);
    setEditCustomer(q.customer as InvoiceCustomer);
    setVatRate(String(q.vat_rate));
    setIntro(q.intro ?? "");
    setKind(q.kind === "verzekering" ? "verzekering" : q.kind === "contract" ? "contract" : "offerte");
    setContractEvery(String(q.contract_repeat_every ?? 6));
    setContractUnit((q.contract_repeat_unit as RepeatUnit) || "maand");
    setContractStartDate(q.contract_start_date ?? "");
    setContractEndDate(q.contract_end_date ?? "");
    setEditCustomerId(q.customer_id ?? null);
    setDamageCause(q.damage_cause ?? "");
    setDamageFindings(q.damage_findings ?? "");
    setPhotoPaths(q.photo_paths ?? []);
    setSiteOn(!!q.use_site_address);
    setSiteStreet(q.site_street ?? "");
    setSiteHouseNumber(q.site_house_number ?? "");
    setSitePostalCode(q.site_postal_code ?? "");
    setSiteCity(q.site_city ?? "");
    const all = q.lines as InvoiceLine[];
    const kmLine = all.find((l) => l.unit === "km");
    setKmOn(!!kmLine);
    setKm(kmLine ? kmLine.quantity : null);
    const ls = all.filter((l) => l.unit !== "km").map((l) => {
      const t = splitLineText(l.description);
      return { group: l.group ?? undefined, title: t.title, detail: t.detail ?? "", quantity: String(l.quantity), unit: l.unit, unitPrice: String(l.originalUnitPrice ?? l.unitPrice), discount: String(l.discount ?? 0), optional: !!l.optional, photoPaths: l.photoPaths ?? [], freq: l.repeatEvery && l.repeatUnit ? `${l.repeatEvery}-${l.repeatUnit}` : "" };
    });
    setLines(ls.length ? keepGroupsTogether(ls) : [{ ...emptyLine }]);
    setShowForm(true);
  }
  function closeForm() {
    setShowForm(false);
    setEditId(null);
    setEditCustomer(null);
    setCustomerId("");
    setIntro("");
    setLines([{ ...emptyLine }]);
    setKmOn(false);
    setKm(null);
    setSiteOn(false); setSiteStreet(""); setSiteHouseNumber(""); setSitePostalCode(""); setSiteCity("");
    setKind("offerte"); setEditCustomerId(null); setDamageCause(""); setDamageFindings(""); setPhotoPaths([]); setAiNotes("");
    if (bewerk) navigate({ to: "/offertes", search: {}, replace: true });
  }

  // Open the quote for editing when arriving from a task (?bewerk=<id>)
  useEffect(() => {
    if (!bewerk || editId === bewerk) return;
    const q = quotes.find((x) => x.id === bewerk);
    if (q) openEdit(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bewerk, quotes]);

  const [previewPdf, setPreviewPdf] = useState<string | null>(null);
  async function preview(id: string) {
    const r = await getPdf({ data: { quoteId: id } });
    setPreviewPdf(r.base64);
  }

  async function maak(e: React.FormEvent) {
    e.preventDefault();
    let customer: InvoiceCustomer | null = editCustomer;
    if (!editId) {
      const c = customers.find((x) => x.id === customerId);
      if (!c) { toast.error("Kies een klant"); return; }
      customer = {
        name: c.name, address: formatAddress(c) || null, siteAddress: null, vatNumber: c.vat_number, email: c.billing_email || c.email,
        street: c.street, houseNumber: c.house_number, postalCode: c.postal_code, city: c.city,
      };
    }
    if (!parsedLines.length) { toast.error("Voeg minstens één lijn toe"); return; }
    if (!customer) { toast.error("Kies een klant"); return; }
    const siteAddress = siteOn ? siteAddressText() : null;
    if (siteOn && !siteAddress) { toast.error("Vul het werfadres in of vink het uit"); return; }
    if (siteAddress) customer = { ...customer, siteAddress };
    setBusy(true);
    const extra = {
      kind, customerId: editId ? editCustomerId : customerId, damageCause, damageFindings, photoPaths,
      useSiteAddress: siteOn, siteStreet, siteHouseNumber, sitePostalCode, siteCity,
      ...(kind === "contract" ? { contractRepeatEvery: Number(contractEvery) || 6, contractRepeatUnit: contractUnit, contractStartDate: contractStartDate || null, contractEndDate: contractEndDate || null } : {}),
    };
    try {
      const saved = editId
        ? await update({ data: { quoteId: editId, customer, lines: parsedLines, vatRate: Number(vatRate), intro, ...extra } })
        : await create({ data: { customer, lines: parsedLines, vatRate: Number(vatRate), intro, ...extra } });
      const label = bestek ? "Bestek" : kind === "contract" ? "Contractofferte" : "Offerte";
      toast.success(`${label} ${editId ? "bijgewerkt" : "aangemaakt"}`);
      const id = saved.id as string;
      closeForm();
      refresh();
      await preview(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Opslaan mislukt");
    }
    setBusy(false);
  }

  async function aiVoorstel() {
    setAiBusy(true);
    try {
      const r = await suggest({ data: { notes: aiNotes, photoPaths: photoPaths.slice(0, 8) } });
      if (!r.draft) { toast.error(r.error ?? "Geen voorstel"); return; }
      const d = r.draft;
      if (d.intro) setIntro(d.intro);
      setDamageCause(d.cause);
      setDamageFindings(d.findings);
      const keep = lines.filter((l) => lineText(l));
      setLines([...keep, ...d.lines.map((l) => {
        const t = splitLineText(l.description);
        return { title: t.title, detail: t.detail ?? "", quantity: String(l.quantity || 1), unit: l.unit || "st", unitPrice: "", discount: "0", optional: false };
      })]);
      toast.success("Voorstel ingevuld — kijk alles na en vul de prijzen in");
    } catch (e) { toast.error(e instanceof Error ? e.message : "AI-voorstel mislukt"); }
    finally { setAiBusy(false); }
  }

  async function verstuur(id: string) {
    if (!confirm("Offerte nu mailen naar de klant? De mail bevat een link om digitaal te ondertekenen.")) return;
    setBusy(true);
    try {
      await send({ data: { quoteId: id } });
      toast.success("Offerte verzonden");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Verzenden mislukt"); }
    setBusy(false);
    refresh();
  }

  async function download(id: string) {
    const r = await getPdf({ data: { quoteId: id } });
    const bytes = Uint8Array.from(atob(r.base64), (ch) => ch.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url; a.download = `Offerte-${r.number}.pdf`; a.click();
    URL.revokeObjectURL(url);
  }

  async function naarTaak(id: string) {
    setBusy(true);
    try {
      const r = await convert({ data: { quoteId: id } });
      toast.success("Taak aangemaakt vanuit de offerte");
      navigate({ to: "/werkbonnen/$id", params: { id: r.workOrderId } });
    } catch (e) { toast.error(e instanceof Error ? e.message : "Omzetten mislukt"); setBusy(false); }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 border-b border-border/80 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-[1.75rem]">Offertes</h1>
          <p className="text-sm text-muted-foreground">Maak offertes, verzekeringsbestekken en onderhoudscontracten en volg de uitvoering op.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <Button variant={showForm ? "secondary" : "default"} onClick={() => (showForm ? closeForm() : setShowForm(true))}>{showForm ? "Sluiten" : "+ Offerte maken"}</Button>
          <Button variant="ghost" onClick={() => setShowSections((v) => !v)}>{showSections ? "Titels sluiten" : "Titels beheren"}</Button>
        </div>
      </div>

      {showSections && <QuoteSectionsManager products={products} />}

      {showForm && (
        <form onSubmit={maak} className="space-y-3 rounded-md border bg-card p-4">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Soort">
            {([["offerte", "Gewone offerte"], ["contract", "Onderhoudscontract"], ["verzekering", "Bestek brandverzekering"]] as const).map(([k, label]) => (
              <Button key={k} type="button" size="sm" variant={kind === k ? "default" : "outline"} aria-pressed={kind === k} onClick={() => setKind(k)}>{label}</Button>
            ))}
          </div>
          {kind === "contract" && (
            <div className="grid grid-cols-1 gap-3 rounded-md border bg-muted/30 p-3 sm:grid-cols-3">
              <div className="space-y-1">
                <Label htmlFor="q-ct-freq">Frequentie</Label>
                <SearchableSelect id="q-ct-freq" className="h-10 w-full rounded-md border bg-background px-2" value={`${contractEvery}-${contractUnit}`} onChange={(e) => { const [ev, u] = e.target.value.split("-"); if (ev && u) { setContractEvery(ev); setContractUnit(u as RepeatUnit); } }}>
                  {REPEAT_PRESETS.map((p) => <option key={p.label} value={`${p.every}-${p.unit}`}>{p.label}</option>)}
                </SearchableSelect>
              </div>
              <div className="space-y-1">
                <Label htmlFor="q-ct-start">Eerste beurt (optioneel)</Label>
                <Input id="q-ct-start" type="date" value={contractStartDate} onChange={(e) => setContractStartDate(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="q-ct-end">Einde contract (optioneel)</Label>
                <Input id="q-ct-end" type="date" value={contractEndDate} onChange={(e) => setContractEndDate(e.target.value)} />
              </div>
              <p className="text-xs text-muted-foreground sm:col-span-3">Dit is de frequentie van het contract. Bij elke titel of lijn kun je hieronder een andere frequentie kiezen; na akkoord wordt elke frequentie apart ingepland en per beurt gefactureerd.</p>
              {frequencyGroups.length > 1 && (
                <ul className="text-sm sm:col-span-3" aria-label="Frequenties in dit voorstel">
                  {frequencyGroups.map((g) => <li key={frequencyKey(g)}><span className="font-bold">{frequencyLabel(g)}</span>: {g.lines.length} lijn{g.lines.length === 1 ? "" : "en"} · {euro(g.lines.reduce((s, x) => s + x.amount, 0))} per beurt excl. btw</li>)}
                </ul>
              )}
              <p className="text-xs text-muted-foreground sm:col-span-3">De PDF wordt automatisch opgemaakt als waterdichte onderhoudsovereenkomst in Riory-huisstijl met opzegvergoedingen en algemene voorwaarden. Bij ondertekening door de klant wordt het contract automatisch aangemaakt.</p>
            </div>
          )}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label>Klant</Label>
              {editId ? (
                <p className="flex h-10 items-center rounded-md border bg-muted px-2 font-bold">{editCustomer?.name}</p>
              ) : (
                <CustomerPicker customers={customers} value={customerId} placeholder="Kies klant…" onChange={(id) => {
                  setCustomerId(id);
                  setKm(null);
                  if (kmOn) setKmOn(false);
                  const c = customers.find((x) => x.id === id);
                  if (c) setVatRate(String(vatRateForCustomer(c.vat_number ?? "", Number(vatRate), undefined, { postalCode: c.postal_code, vrijBeroep: !!c.vrij_beroep, defaultRate: c.default_vat_rate })));
                }} />
              )}
            </div>
            <div className="space-y-1">
              <Label>Btw</Label>
              {exempt ? <p className="flex h-10 items-center text-sm text-muted-foreground">Vrijgesteld van btw</p> : <SearchableSelect className="h-10 w-full rounded-md border bg-background px-2" value={vatRate} onChange={(e) => setVatRate(e.target.value)}>
                {VAT_RATES.map((r) => <option key={r} value={r}>{r}%</option>)}
              </SearchableSelect>}
            </div>
          </div>
          <div className="space-y-2 rounded-md border bg-muted/30 p-3">
            <label className="flex items-center gap-2 text-sm font-bold">
              <input type="checkbox" checked={siteOn} onChange={(e) => { setSiteOn(e.target.checked); if (kmOn) { setKmOn(false); setKm(null); } }} />
              Ander werfadres (werken gebeuren niet op het klantadres)
            </label>
            {siteOn && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <Input placeholder="Straat" className="sm:col-span-2" value={siteStreet} onChange={(e) => setSiteStreet(e.target.value)} aria-label="Werfadres straat" />
                <Input placeholder="Nr." value={siteHouseNumber} onChange={(e) => setSiteHouseNumber(e.target.value)} aria-label="Werfadres nummer" />
                <Input placeholder="Postcode" value={sitePostalCode} onChange={(e) => setSitePostalCode(e.target.value)} aria-label="Werfadres postcode" />
                <Input placeholder="Plaats" className="sm:col-span-2" value={siteCity} onChange={(e) => setSiteCity(e.target.value)} aria-label="Werfadres plaats" />
                <p className="text-xs text-muted-foreground sm:col-span-4">Kilometers worden naar dit werfadres berekend en de taak krijgt dit adres bij goedkeuring.</p>
              </div>
            )}
          </div>
          {bestek && (
            <div className="space-y-3 rounded-md border border-primary/40 bg-muted/40 p-3">
              <div className="space-y-1">
                <Label>Foto’s van de schade</Label>
                <InsurancePhotoPicker customerId={editId ? editCustomerId : customerId || null} value={photoPaths} onChange={setPhotoPaths} />
              </div>
              <div className="space-y-1">
                <Label>Notities voor de AI (wat is er gebeurd, wat zag je ter plaatse)</Label>
                <Textarea rows={3} placeholder="bv. Brand in keuken op 12/10 door frietketel. Plafond zwart van roet, kasten verbrand, muren rookschade in living…" value={aiNotes} onChange={(e) => setAiNotes(e.target.value)} />
                <Button type="button" size="sm" variant="outline" disabled={aiBusy || (!aiNotes.trim() && !photoPaths.length)} onClick={() => void aiVoorstel()}>{aiBusy ? "AI schrijft voorstel…" : "AI-voorstel maken"}</Button>
                <p className="text-xs text-muted-foreground">De AI vult oorzaak, vaststellingen en posten in op basis van je notities en de eerste 8 gekozen foto’s. Prijzen vul je zelf in. Kijk alles na: de verzekeraar beslist zelf over de dekking.</p>
              </div>
              <div className="space-y-1">
                <Label>Oorzaak van de schade</Label>
                <Textarea rows={3} value={damageCause} onChange={(e) => setDamageCause(e.target.value)} />
              </div>
              <div className="space-y-1">
                <Label>Vaststellingen</Label>
                <Textarea rows={5} value={damageFindings} onChange={(e) => setDamageFindings(e.target.value)} />
              </div>
            </div>
          )}
          <div className="space-y-2">
            <div className="space-y-1 rounded-md border bg-muted/40 p-2">
              <p className="text-sm font-bold">Titels (aanvinken om toe te voegen)</p>
              {sections.map((sec) => (
                <label key={sec.id} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={lines.some((l) => l.group === sec.name)} onChange={(e) => toggleSection(sec.name, e.target.checked)} />
                  {sec.name}{sec.items.length > 0 && <span className="text-muted-foreground">({sec.items.length} product{sec.items.length === 1 ? "" : "en"})</span>}
                </label>
              ))}
              <div className="flex items-center gap-2 pt-1">
                <Input placeholder="Eigen titel, bv. Werkzaamheden zolder…" className="h-8 flex-1 text-sm" value={customTitle} onChange={(e) => setCustomTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomTitle(); } }} aria-label="Eigen titel" />
                <Button type="button" size="sm" variant="outline" onClick={addCustomTitle}>+ Titel</Button>
              </div>
              <p className="text-xs text-muted-foreground">Een eigen titel wordt niet bewaard en staat alleen op deze offerte.</p>
            </div>
            <Label>{bestek ? "Posten" : "Lijnen"}</Label>
            {lines.map((l, i) => (
              <div key={i} className="space-y-1.5">
              {l.group && l.group !== lines[i - 1]?.group && (
                <div className="mt-2 flex items-center gap-2 rounded-md bg-primary px-3 py-1.5 text-primary-foreground">
                  <span className="min-w-0 flex-1 break-words text-sm font-black uppercase">{l.group}</span>
                  <span className="whitespace-nowrap font-mono text-sm font-bold" aria-label={`Totaal titel ${l.group}`} title="Totaal van deze titel excl. btw, zonder opties">{euro(titleTotal(parsedLines, l.group))}</span>
                  {kind === "contract" && (() => {
                    const own = lines.filter((x) => x.group === l.group).map((x) => x.freq ?? "");
                    const shared = own.every((f) => f === own[0]) ? own[0] ?? "" : "__mixed";
                    return (
                      <select aria-label={`Frequentie titel ${l.group}`} className={freqSelect} value={shared} onChange={(e) => { const v = e.target.value; if (v !== "__mixed") setLines((ls) => ls.map((x) => (x.group === l.group ? { ...x, freq: v } : x))); }}>
                        {shared === "__mixed" && <option value="__mixed">Verschillend per lijn</option>}
                        {frequencyOptions(shared)}
                      </select>
                    );
                  })()}
                  <Button type="button" size="sm" variant="secondary" aria-label={`Titel ${l.group} omhoog`} title="Titel omhoog" disabled={moveGroup(lines, l.group, -1) === lines} onClick={() => setLines((ls) => moveGroup(ls, l.group as string, -1))}>↑</Button>
                  <Button type="button" size="sm" variant="secondary" aria-label={`Titel ${l.group} omlaag`} title="Titel omlaag" disabled={moveGroup(lines, l.group, 1) === lines} onClick={() => setLines((ls) => moveGroup(ls, l.group as string, 1))}>↓</Button>
                  <Button type="button" size="sm" variant="secondary" onClick={() => setLines((ls) => { const last = ls.map((x) => x.group).lastIndexOf(l.group); const n = [...ls]; n.splice(last + 1, 0, { ...emptyLine, group: l.group }); return n; })}>+ Lijn</Button>
                </div>
              )}
              <div className={`space-y-1.5 rounded-md border p-2 ${l.group ? "ml-3" : ""}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Input placeholder="Product of post" className="min-w-40 flex-1 basis-full font-bold sm:basis-0" value={l.title} onChange={(e) => setLine(i, { title: e.target.value })} aria-label="Productnaam" />
                  <SearchSelect className="basis-full sm:w-64 sm:basis-auto" placeholder="Product kiezen…" searchPlaceholder="Zoek product of alias…" value="" onChange={(id) => pickProduct(i, id)} options={products.map(p => ({ value: p.id, label: p.name, search: `${p.alias ?? ''} ${p.description ?? ''}` }))} />
                  <Input type="number" step="any" min="0" className="w-20" value={l.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label="Aantal" />
                  <Input className="w-16" value={l.unit} onChange={(e) => setLine(i, { unit: e.target.value })} aria-label="Eenheid" />
                  <Input type="number" step="0.01" min="0" placeholder="Prijs" className="w-28" value={l.unitPrice} onChange={(e) => setLine(i, { unitPrice: e.target.value })} aria-label="Prijs" />
                  <div className="flex items-center gap-1"><Label htmlFor={`quote-discount-${i}`} className="text-xs">Korting</Label><Input id={`quote-discount-${i}`} type="number" min="0" max="100" step="0.01" className="w-20" value={l.discount} onChange={e => setLine(i, { discount: e.target.value })} aria-label={`Korting lijn ${i + 1}`} /><span className="text-sm">%</span></div>
                  <span className="font-mono text-sm" aria-label={`Bedrag lijn ${i + 1}`}>{euro(quoteLine('', Number(l.quantity) || 1, l.unit, Number(l.unitPrice.replace(',', '.')) || 0, Number(l.discount.replace(',', '.')) || 0).amount)}</span>
                  <Button type="button" size="sm" variant="outline" aria-label={`Lijn ${i + 1} omhoog`} title="Lijn omhoog" disabled={moveLine(lines, i, -1) === lines} onClick={() => setLines((ls) => moveLine(ls, i, -1))}>↑</Button>
                  <Button type="button" size="sm" variant="outline" aria-label={`Lijn ${i + 1} omlaag`} title="Lijn omlaag" disabled={moveLine(lines, i, 1) === lines} onClick={() => setLines((ls) => moveLine(ls, i, 1))}>↓</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((_, n) => n !== i))}>✕</Button>
                </div>
                {lineDiscountText(l) && <p className="text-xs font-semibold text-primary">{lineDiscountText(l)}</p>}
                <Textarea placeholder="Lange omschrijving (optioneel, als bijvoegsel onder de productnaam)" rows={Math.min(8, Math.max(2, l.detail.split("\n").length))} className="min-h-10 text-sm" value={l.detail} onChange={(e) => setLine(i, { detail: e.target.value })} aria-label="Lange omschrijving" />
                <ProductPhotoGallery paths={l.photoPaths ?? []} title={l.title} />
                {kind === "contract" && (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <Label htmlFor={`quote-freq-${i}`} className="text-xs">Frequentie</Label>
                    <select id={`quote-freq-${i}`} aria-label={`Frequentie lijn ${i + 1}`} className={freqSelect} value={l.freq ?? ""} onChange={(e) => setLine(i, { freq: e.target.value })}>
                      {frequencyOptions(l.freq)}
                    </select>
                  </div>
                )}
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={l.optional} onChange={(e) => setLine(i, { optional: e.target.checked })} />
                  Optie — de klant kan deze lijn meenemen, maar hij telt niet mee in het totaal
                </label>
              </div>
              </div>
            ))}
            <Button type="button" size="sm" variant="outline" onClick={() => setLines((ls) => [...ls, { ...emptyLine }])}>+ Lijn toevoegen</Button>
          </div>
          <div className="space-y-1">
            <Label>Betreft (tekst bovenaan de offerte)</Label>
            <Textarea rows={2} placeholder="bv. Betreft: renovatie badkamer — zoals besproken op de werf" value={intro} onChange={(e) => setIntro(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 text-sm font-bold">
            <input type="checkbox" checked={kmOn} disabled={kmBusy} onChange={(e) => void toggleKm(e.target.checked)} />
            Kilometers aanrekenen (heen en terug vanaf {settings?.base_address ?? "het vertrekadres"} naar {siteOn ? "het werfadres" : "het klantadres"})
            {kmBusy && <span className="font-normal text-muted-foreground">berekenen…</span>}
            {kmOn && km != null && <span className="font-mono font-normal">{km} km × {euro(kmRate)} = {euro(km * kmRate)}</span>}
          </label>
          <p className="font-mono text-sm">Totaal: {euro(totals.net)} excl. btw · {euro(totals.total)} incl. btw</p>
          {optionsTotals.net > 0 && <p className="font-mono text-sm text-muted-foreground">Opties (niet inbegrepen): {euro(optionsTotals.net)} excl. btw · {euro(optionsTotals.total)} incl. btw</p>}
          <Button disabled={busy}>{busy ? "Opslaan…" : editId ? "Opslaan en voorbeeld tonen" : bestek ? "Bestek aanmaken en voorbeeld tonen" : "Aanmaken en voorbeeld tonen"}</Button>
        </form>
      )}

      <ul className="divide-y rounded-md border bg-card">
        {quotes.length === 0 && <li className="p-4 text-muted-foreground">Nog geen offertes.</li>}
        {quotes.map((q) => {
          const c = q.customer as InvoiceCustomer;
          return (
            <li key={q.id} className="space-y-2 p-3">
              <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-3">
                <div className="flex min-w-0 items-center gap-2 sm:flex-1">
                  <span className="inline-flex items-center gap-1.5 font-mono font-bold">{q.number}{q.sent_at && <OpenEye info={opensQ.data?.opens[q.id]} />}{q.kind === "verzekering" && <span className="ml-2 rounded bg-primary px-1.5 py-0.5 font-sans text-xs text-primary-foreground">Bestek</span>}{q.kind === "contract" && <span className="ml-2 rounded bg-primary px-1.5 py-0.5 font-sans text-xs text-primary-foreground">{q.contract_id ? "Contract actief" : "Contract"}</span>}</span>
                  <span className="min-w-0 break-words font-semibold">{c.name}</span>
                </div>
                <div className="flex items-center gap-2 sm:ml-auto">
                  {(() => { const exec = quoteExecution(q.work_order_id ? taskById.get(q.work_order_id) ?? { status: "", scheduled_date: null, signed_at: null } : null); return exec && (
                    <span className={`rounded px-2 py-0.5 text-xs font-bold ${exec.done ? "bg-accent text-accent-foreground" : "border border-primary text-primary"}`}>
                      {exec.done ? "✓ " : ""}{exec.label}
                    </span>
                  ); })()}
                  <span className={`rounded px-2 py-0.5 text-xs font-bold ${q.status === "akkoord" ? "bg-accent text-accent-foreground" : "bg-muted"}`}>
                    {QUOTE_STATUS[q.status] ?? q.status}
                  </span>
                  <span className="font-mono font-bold">{euro(Number(q.total))}</span>
                </div>
              </div>
              {q.signed_name && <p className="text-xs text-muted-foreground">Getekend door {q.signed_name}</p>}
              {q.status === "verzonden" && Number(q.reminder_stage) > 0 && <p className="text-xs text-muted-foreground">{q.reminder_stage}e herinnering verstuurd{q.reminder_sent_at ? ` op ${new Date(q.reminder_sent_at).toLocaleDateString("nl-BE")}` : ""}</p>}
              {q.reminder_error && <p className="text-xs font-bold text-destructive">Herinnering mislukt: {q.reminder_error}</p>}
              <SearchableSelect aria-label={`Ploeg offerte ${q.number}`} className="h-10 w-full min-w-0 rounded-md border bg-background px-2 text-foreground sm:h-9 sm:w-56" disabled={busy} value={q.technician_id ?? ""} onChange={async (e) => {
                setBusy(true);
                try {
                  await assignCrew({ data: { quoteId: q.id, technicianId: e.target.value || null } });
                  await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["work_orders"] })]);
                  toast.success("Ploeg toegewezen aan offerte");
                } catch (error) { toast.error(error instanceof Error ? error.message : "Toewijzen mislukt"); }
                finally { setBusy(false); }
              }}>
                <option value="">— Ploeg —</option>
                {crews.map((crew) => <option key={crew.id} value={crew.id}>{crew.name}</option>)}
              </SearchableSelect>
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
                {q.status !== "akkoord" && <Button size="sm" disabled={busy} onClick={() => verstuur(q.id)}>{q.status === "verzonden" ? "Opnieuw versturen" : "Versturen"}</Button>}
                {q.status === "akkoord" && !q.work_order_id && <Button size="sm" disabled={busy} onClick={() => naarTaak(q.id)}>Omzetten in taak</Button>}
                {q.work_order_id && <Button asChild variant="outline" size="sm"><a href={`/werkbonnen/${q.work_order_id}`}>Taak openen</a></Button>}
                {q.status !== "akkoord" && <Button variant="outline" size="sm" disabled={busy} onClick={() => openEdit(q)}>Bewerken</Button>}
              </div>
              <div className="grid grid-cols-2 gap-2 border-t pt-2 sm:flex sm:flex-wrap sm:items-center">
                <Button variant="outline" size="sm" onClick={() => preview(q.id)}>Voorbeeld</Button>
                <Button variant="outline" size="sm" onClick={() => download(q.id)}>PDF</Button>
                <DocumentReport id={q.id} type="offerte" />
                {q.status !== "akkoord" && !q.work_order_id && <Button variant="outline" size="sm" className="text-destructive" disabled={busy} onClick={async () => {
                  if (!confirm(`${q.kind === "verzekering" ? "Bestek" : "Offerte"} ${q.number} definitief verwijderen?`)) return;
                  try { await remove({ data: { quoteId: q.id } }); toast.success("Verwijderd"); if (editId === q.id) closeForm(); refresh(); }
                  catch (e) { toast.error(e instanceof Error ? e.message : "Verwijderen mislukt"); }
                }}>Verwijderen</Button>}
              </div>
            </li>
          );
        })}
      </ul>
      <Dialog open={!!previewPdf} onOpenChange={(open) => { if (!open) setPreviewPdf(null); }}>
        <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Voorbeeld</DialogTitle></DialogHeader>
          {previewPdf && <PdfPreview base64={previewPdf} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}
