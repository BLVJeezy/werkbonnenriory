import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  deliveryNoteFromOrder, intakeShopOrder, listDraftInvoiceLines, listDraftInvoices, listShopOrders, listShopSources, saveShopSource,
  type DraftInvoice, type IntakeResult,
} from "@/lib/bedrijven/api";
import { canOpen, moneyText, ORDER_STATUS_LABEL, parseOrderText } from "@/lib/bedrijven/rules";
import { errorText, useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, Message, NoAccess, Panel } from "./parts";

export function ShopOrdersScreen() {
  const { role, company } = useCompany();
  return canOpen(role, "bestellingen", company) ? <Orders key={company.id} /> : <NoAccess />;
}

function Orders() {
  const { company } = useCompany();
  const { transport } = usePilot();
  const save = useSave(company.id);
  const sources = useQuery({ queryKey: ["bedrijven", company.id, "webshops"], queryFn: () => listShopSources(transport, company.id) });
  const orders = useQuery({ queryKey: ["bedrijven", company.id, "bestellingen"], queryFn: () => listShopOrders(transport, company.id) });
  const drafts = useQuery({ queryKey: ["bedrijven", company.id, "conceptfacturen"], queryFn: () => listDraftInvoices(transport, company.id) });
  const [name, setName] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [payload, setPayload] = useState("");
  const [picked, setPicked] = useState("");
  const [result, setResult] = useState<IntakeResult | null>(null);
  const [problem, setProblem] = useState("");
  const [pending, setPending] = useState(false);
  const chosen = orders.data?.find((o) => o.id === picked);
  const draft = drafts.data?.find((d) => d.shop_order_id === picked);
  if (sources.error || orders.error || drafts.error) return <Message>{errorText(sources.error ?? orders.error ?? drafts.error)}</Message>;
  if (!sources.data || !orders.data || !drafts.data) return <Message>Bestellingen laden…</Message>;

  const createSource = async (event: FormEvent) => {
    event.preventDefault();
    if (pending || !name.trim()) return;
    setPending(true);
    try {
      let id = "";
      if (await save(async () => { id = await saveShopSource(transport, company.id, { name: name.trim(), platform: "", active: true }); }, "Winkelbron aangemaakt")) {
        setSourceId(id); setName("");
      }
    } finally { setPending(false); }
  };

  const ingest = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const parsed = parseOrderText(payload);
    if (!sourceId || !parsed || payload.length > 200_000) {
      setProblem("Kies een winkelbron en plak één geldig bestelobject (maximaal 200.000 tekens).");
      return;
    }
    setProblem(""); setResult(null); setPending(true);
    try {
      await save(async () => {
        const receipt = await intakeShopOrder(transport, company.id, sourceId, parsed);
        setResult(receipt); setPicked(receipt.order);
      }, "Bestelling verwerkt");
    } finally { setPending(false); }
  };

  const makeDelivery = async (order: string) => {
    setPending(true);
    try { await save(() => deliveryNoteFromOrder(transport, company.id, order), "Leverbon staat bij Leverbonnen"); }
    finally { setPending(false); }
  };

  return <>
    <Panel title="Webshopbestellingen">
      <p className="mb-3 text-sm">Er is nog geen live webshop gekoppeld. De proefinvoer maakt nooit een definitieve factuur aan en verzendt niets.</p>
      {!orders.data.length && <Message>Nog geen bestellingen.</Message>}
      <ul className="divide-y divide-border">{orders.data.map((o) => <li key={o.id}><button type="button" className="w-full p-2 text-left hover:bg-accent" aria-pressed={picked === o.id} onClick={() => setPicked(o.id)}>
        {o.order_reference || o.external_order_id} · {o.customer_name || "Klant onbekend"} · {ORDER_STATUS_LABEL[o.status]}
      </button></li>)}</ul>
    </Panel>
    {chosen && <Panel title={chosen.order_reference || chosen.external_order_id}>
      <p>{ORDER_STATUS_LABEL[chosen.status]}</p>
      {!!chosen.review_reasons.length && <ul className="list-disc pl-5 text-sm">{chosen.review_reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>}
      {!!chosen.duplicate_events && <p className="text-sm">Opnieuw ontvangen: {chosen.duplicate_events}. Geen extra conceptfactuur aangemaakt.</p>}
      {canOpen("owner", "leverbonnen", company) && chosen.status !== "te_controleren" && <Button disabled={pending} className="mt-3" onClick={() => void makeDelivery(chosen.id)}>Leverbon klaarzetten</Button>}
    </Panel>}
    {draft && <DraftDetail key={draft.id} draft={draft} />}
    <Panel title="Bestelling testen">
      <form onSubmit={createSource} className="mb-4 space-y-2">
        <Field label="Naam proefwinkel"><input className={inputClass} required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Button type="submit" variant="outline" disabled={pending}>Winkelbron toevoegen</Button>
      </form>
      <form onSubmit={ingest} className="space-y-2">
        <Field label="Winkelbron"><select className={inputClass} required value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
          <option value="">Kies winkelbron</option>{sources.data.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select></Field>
        <Field label="Bestelgegevens (één JSON-object)"><textarea rows={7} className="w-full rounded border border-input p-2 font-mono text-sm" required maxLength={200_000} value={payload} onChange={(e) => setPayload(e.target.value)} /></Field>
        {problem && <p role="alert">{problem}</p>}
        {result && <p role="status">{result.duplicate ? "Deze bestelling bestond al. Geen tweede factuur." : ORDER_STATUS_LABEL[result.status]}</p>}
        <Button type="submit" disabled={pending}>Proefbestelling verwerken</Button>
      </form>
    </Panel>
  </>;
}

function DraftDetail({ draft }: { draft: DraftInvoice }) {
  const { company } = useCompany();
  const { transport } = usePilot();
  const lines = useQuery({ queryKey: ["bedrijven", company.id, "conceptregels", draft.id], queryFn: () => listDraftInvoiceLines(transport, company.id, draft.id) });
  const amount = (value: string | null) => moneyText(value, draft.currency);
  return <Panel title="Conceptfactuur">
    <p className="text-sm font-semibold">Geen officiële factuur. Niet verzonden.</p>
    <p>{draft.customer_name} · {draft.order_reference}</p>
    {lines.error ? <Message>{errorText(lines.error)}</Message> : !lines.data ? <Message>Factuurregels laden…</Message> :
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm"><thead><tr><th>Artikel</th><th>Aantal</th><th>Excl. btw</th><th>Btw</th><th>Incl. btw</th></tr></thead>
          <tbody>{lines.data.map((l) => <tr key={l.position}><td>{l.description}</td><td>{l.quantity}</td><td>{amount(l.net)}</td><td>{amount(l.tax)}</td><td>{amount(l.total)}</td></tr>)}</tbody>
        </table>
      </div>}
    <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 text-sm">
      {draft.shipping_total !== null && <><dt>Verzending (incl.)</dt><dd>{amount(draft.shipping_total)}</dd></>}
      {draft.discount_total !== null && <><dt>Korting (incl.)</dt><dd>{amount(draft.discount_total)}</dd></>}
      <dt>Excl. btw</dt><dd>{amount(draft.net_total)}</dd>
      <dt>Btw</dt><dd>{amount(draft.tax_total)}</dd>
      <dt>Totaal incl. btw</dt><dd className="font-bold">{amount(draft.grand_total)}</dd>
    </dl>
  </Panel>;
}
