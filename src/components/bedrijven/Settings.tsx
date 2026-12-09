import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { setDocumentMode, setNewsletterProvider, updateCompany, type DocumentMode } from "@/lib/bedrijven/api";
import { NEWSLETTER_PROVIDERS, newsletterProvider } from "@/lib/bedrijven/newsletter-provider";
import { moduleEnabled } from "@/lib/bedrijven/modules";
import { canOpen, deliveryNoteLabel, MODE_LABEL, workOrderLabel } from "@/lib/bedrijven/rules";
import { useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, NoAccess, Panel } from "./parts";

export function SettingsScreen() {
  const { transport } = usePilot();
  const { company, role } = useCompany();
  const save = useSave(company.id);
  const queryClient = useQueryClient();
  const [name, setName] = useState(company.name);
  const [orgNumber, setOrgNumber] = useState(company.org_number ?? "");
  const [prefix, setPrefix] = useState(company.work_order_prefix);
  const [mode, setMode] = useState(company.document_mode);
  const [deliveryPrefix, setDeliveryPrefix] = useState(company.delivery_note_prefix);
  const [shopOrders, setShopOrders] = useState(company.shop_orders_enabled);
  const [savingDocuments, setSavingDocuments] = useState(false);
  const [provider, setProvider] = useState(newsletterProvider(company.newsletter_provider));
  const [savingProvider, setSavingProvider] = useState(false);
  if (!canOpen(role, "instellingen")) return <NoAccess />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await save(() => updateCompany(transport, company.id, { name, orgNumber, prefix }), "Instellingen bewaard")) {
      await queryClient.invalidateQueries({ queryKey: ["bedrijven", "sessie"] });
    }
  };

  const submitDocuments = async (event: FormEvent) => {
    event.preventDefault();
    if (savingDocuments) return;
    setSavingDocuments(true);
    try {
      if (await save(() => setDocumentMode(transport, company.id, { mode, deliveryPrefix, shopOrders }), "Documentkeuze bewaard")) {
        await queryClient.invalidateQueries({ queryKey: ["bedrijven", "sessie"] });
      }
    } finally { setSavingDocuments(false); }
  };

  return (<>
    <Panel title="Instellingen van het bedrijf">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label="Naam van het bedrijf"><input className={inputClass} required value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Ondernemingsnummer"><input className={inputClass} value={orgNumber} onChange={(e) => setOrgNumber(e.target.value)} /></Field>
        <Field label="Voorvoegsel werkbonnummers">
          <input className={inputClass} required maxLength={6} value={prefix} onChange={(e) => setPrefix(e.target.value.toUpperCase())} />
        </Field>
        <p className="self-end text-sm text-muted-foreground">Voorbeeld: {workOrderLabel(prefix || "WB", 1)}. De nummering loopt per bedrijf door.</p>
        <div className="sm:col-span-2"><Button type="submit">Bewaren</Button></div>
      </form>
    </Panel>
    <Panel title="Documenten en webshop">
      <form onSubmit={submitDocuments} className="space-y-3">
        <Field label="Documenten die dit bedrijf gebruikt">
          <select className={inputClass} value={mode} onChange={(e) => setMode(e.target.value as DocumentMode)}>
            {(Object.keys(MODE_LABEL) as DocumentMode[]).map((value) => <option key={value} value={value}>{MODE_LABEL[value]}</option>)}
          </select>
        </Field>
        {mode !== "werkbonnen" && <Field label="Voorvoegsel leverbonnummers">
          <input className={inputClass} required maxLength={6} value={deliveryPrefix} onChange={(e) => setDeliveryPrefix(e.target.value.toUpperCase())} />
        </Field>}
        {mode !== "werkbonnen" && <p className="text-sm">Voorbeeld: {deliveryNoteLabel(deliveryPrefix || "LB", 1)}</p>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={shopOrders} onChange={(e) => setShopOrders(e.target.checked)} />Webshopbestellingen tonen</label>
        <p className="text-sm text-muted-foreground">Geen webshopverbinding of verzending. Ingelezen bestellingen maken hoogstens een conceptfactuur aan.</p>
        <Button type="submit" disabled={savingDocuments}>Documentkeuze bewaren</Button>
      </form>
    </Panel>
    {moduleEnabled(company.modules_off, "nieuwsbrief") && (
    <Panel title="Nieuwsbriefdienst">
      <form className="space-y-3" onSubmit={async (event) => { event.preventDefault(); if (savingProvider) return; setSavingProvider(true); try { if (await save(() => setNewsletterProvider(transport, company.id, provider), "Nieuwsbriefkeuze bewaard")) await queryClient.invalidateQueries({ queryKey: ["bedrijven", "sessie"] }); } finally { setSavingProvider(false); } }}>
        <Field label="Dienst voor dit bedrijf"><select aria-label="Dienst voor dit bedrijf" className={inputClass} value={provider} disabled={savingProvider} onChange={(event) => setProvider(newsletterProvider(event.target.value))}>{NEWSLETTER_PROVIDERS.map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}</select></Field>
        <p className="text-sm text-muted-foreground">Nog niet gekoppeld. Er worden geen nieuwsbrieven verstuurd.</p>
        <Button type="submit" disabled={savingProvider}>Keuze bewaren</Button>
      </form>
    </Panel>
    )}
  </>);
}
