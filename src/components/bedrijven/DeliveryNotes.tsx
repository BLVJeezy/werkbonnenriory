import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  listCustomers, listDeliveryLines, listDeliveryNotes, saveDeliveryNote, setDeliveryNoteStatus,
  type Customer, type DeliveryNote, type DeliveryNoteInput,
} from "@/lib/bedrijven/api";
import { addressLine, canOpen, deliveryNoteLabel, DELIVERY_STATUS_LABEL, parseQuantity } from "@/lib/bedrijven/rules";
import { errorText, useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, Message, NoAccess, Panel } from "./parts";

const blank = { sku: "", description: "", quantity: "1", unit: "stuk" };
const nl = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 3 });

export function DeliveryNotesScreen() {
  const { role, company } = useCompany();
  return canOpen(role, "leverbonnen", company) ? <NoteList key={company.id} /> : <NoAccess />;
}

function NoteList() {
  const { company } = useCompany();
  const { transport } = usePilot();
  const notes = useQuery({ queryKey: ["bedrijven", company.id, "leverbonnen"], queryFn: () => listDeliveryNotes(transport, company.id) });
  const customers = useQuery({ queryKey: ["bedrijven", company.id, "klanten"], queryFn: () => listCustomers(transport, company.id) });
  const [picked, setPicked] = useState<string | "new">("");
  const note = notes.data?.find((row) => row.id === picked);
  if (notes.error || customers.error) return <Message>{errorText(notes.error ?? customers.error)}</Message>;
  if (!notes.data || !customers.data) return <Message>Leverbonnen laden…</Message>;
  const names = new Map(customers.data.map((c) => [c.id, c.name]));
  return <>
    <div className="print:hidden">
      <Panel title="Leverbonnen" action={<Button onClick={() => setPicked("new")}>Nieuwe leverbon</Button>}>
        {!notes.data.length && <Message>Nog geen leverbonnen.</Message>}
        <ul className="divide-y divide-border">
          {notes.data.map((n) => <li key={n.id}>
            <button type="button" className="w-full p-2 text-left hover:bg-accent" aria-pressed={picked === n.id} onClick={() => setPicked(n.id)}>
              {deliveryNoteLabel(company.delivery_note_prefix, n.number)} · {names.get(n.customer_id) ?? "Klant"} · {DELIVERY_STATUS_LABEL[n.status]}
            </button>
          </li>)}
        </ul>
      </Panel>
    </div>
    {picked === "new" && <div className="print:hidden"><NoteForm key="new" customers={customers.data} onSaved={setPicked} /></div>}
    {note && <NoteDetail key={note.id} note={note} customers={customers.data} />}
  </>;
}

function NoteDetail({ note, customers }: { note: DeliveryNote; customers: Customer[] }) {
  const { company } = useCompany();
  const { transport } = usePilot();
  const save = useSave(company.id);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const lines = useQuery({ queryKey: ["bedrijven", company.id, "leverregels", note.id], queryFn: () => listDeliveryLines(transport, company.id, note.id) });
  const current = customers.find((c) => c.id === note.customer_id);
  const number = deliveryNoteLabel(company.delivery_note_prefix, note.number);
  const change = async (target: "klaar" | "geleverd") => {
    setPending(true);
    try { await save(() => setDeliveryNoteStatus(transport, company.id, note.id, target), "Status bewaard"); }
    finally { setPending(false); }
  };
  if (lines.error) return <Message>{errorText(lines.error)}</Message>;
  if (!lines.data) return <Message>Artikelen laden…</Message>;
  const initial: DeliveryNoteInput = {
    id: note.id, customerId: note.customer_id, street: note.street, house_number: note.house_number,
    postal_code: note.postal_code, city: note.city, deliveryDate: note.delivery_date, orderReference: note.order_reference,
    notes: note.notes, lines: lines.data,
  };
  return <>
    <article className="rounded border border-border p-4 print:border-0 print:bg-white print:text-black">
      <p className="font-semibold">{company.name}</p>
      {company.org_number && <p>Ondernemingsnummer: {company.org_number}</p>}
      <h2 className="my-4 text-xl font-bold">Leverbon {number}</h2>
      <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt>Klant</dt><dd>{current?.name ?? "Klant"}</dd>
        <dt>Leveradres</dt><dd>{addressLine(note) || "Niet ingevuld"}</dd>
        {note.delivery_date && <><dt>Leverdatum</dt><dd>{note.delivery_date}</dd></>}
        {note.order_reference && <><dt>Bestelreferentie</dt><dd>{note.order_reference}</dd></>}
        <dt>Status</dt><dd>{DELIVERY_STATUS_LABEL[note.status]}</dd>
      </dl>
      <table className="w-full text-left text-sm"><thead><tr><th>Artikelcode</th><th>Omschrijving</th><th>Aantal</th><th>Eenheid</th></tr></thead>
        <tbody className="divide-y divide-border">{lines.data.map((l) => <tr key={l.position}><td>{l.sku}</td><td>{l.description}</td><td>{nl.format(l.quantity)}</td><td>{l.unit}</td></tr>)}</tbody>
      </table>
      {note.notes && <p className="mt-4 whitespace-pre-wrap">{note.notes}</p>}
    </article>
    <div className="flex flex-wrap gap-2 print:hidden">
      <Button type="button" variant="outline" onClick={() => window.print()}>Leverbon afdrukken</Button>
      {note.status !== "geleverd" && <Button variant="outline" disabled={pending} onClick={() => setEditing(!editing)}>{editing ? "Bewerking sluiten" : "Bewerken"}</Button>}
      {!editing && note.status === "concept" && <Button disabled={pending} onClick={() => void change("klaar")}>Klaar voor levering</Button>}
      {!editing && note.status === "klaar" && <Button disabled={pending} onClick={() => void change("geleverd")}>Markeren als geleverd</Button>}
    </div>
    {editing && note.status !== "geleverd" && <div className="print:hidden"><NoteForm customers={customers} initial={initial} onSaved={() => setEditing(false)} /></div>}
  </>;
}

function NoteForm({ customers, initial, onSaved }: { customers: Customer[]; initial?: DeliveryNoteInput; onSaved: (id: string) => void }) {
  const { company } = useCompany();
  const { transport } = usePilot();
  const save = useSave(company.id);
  const [data, setData] = useState(initial ?? { id: null, customerId: "", street: "", house_number: "", postal_code: "", city: "", deliveryDate: null, orderReference: "", notes: "", lines: [] });
  const [rows, setRows] = useState(() => initial?.lines.map((l) => ({ ...l, quantity: String(l.quantity) })) ?? [{ ...blank }]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const choose = (customerId: string) => {
    const c = customers.find((x) => x.id === customerId);
    setData((d) => ({ ...d, customerId, street: c?.street ?? "", house_number: c?.house_number ?? "", postal_code: c?.postal_code ?? "", city: c?.city ?? "" }));
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) return;
    const parsed = rows.map((r) => ({ ...r, description: r.description.trim(), quantity: parseQuantity(r.quantity) ?? 0 }));
    if (!data.customerId || parsed.some((r) => !r.description || !r.quantity)) {
      setError("Kies een klant en vul voor elk artikel een omschrijving en een positief aantal in.");
      return;
    }
    setError("");
    setPending(true);
    let id = "";
    try {
      if (await save(async () => { id = await saveDeliveryNote(transport, company.id, { ...data, lines: parsed }); }, "Leverbon bewaard")) onSaved(id);
    } finally { setPending(false); }
  };
  return <Panel title={initial ? "Leverbon bewerken" : "Nieuwe leverbon"}>
    {!customers.length ? <Message>Maak eerst een klant aan via Klanten.</Message> : <form onSubmit={submit} className="space-y-3">
      <Field label="Klant"><select className={inputClass} required value={data.customerId} onChange={(e) => choose(e.target.value)}>
        <option value="">Kies een klant</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select></Field>
      <div className="grid gap-2 sm:grid-cols-2">
        {([["street","Straat"],["house_number","Huisnummer"],["postal_code","Postcode"],["city","Plaats"],["orderReference","Bestelreferentie"]] as const).map(([field,label]) =>
          <Field key={field} label={label}><input className={inputClass} value={data[field]} onChange={(e) => setData({ ...data, [field]: e.target.value })} /></Field>)}
        <Field label="Leverdatum"><input className={inputClass} type="date" value={data.deliveryDate ?? ""} onChange={(e) => setData({ ...data, deliveryDate: e.target.value || null })} /></Field>
      </div>
      {rows.map((r, i) => <fieldset key={i} className="grid gap-2 rounded border border-border p-2 sm:grid-cols-2">
        <legend>Artikel {i + 1}</legend>
        {([["sku","Artikelcode"],["description","Omschrijving"],["quantity","Aantal"],["unit","Eenheid"]] as const).map(([field,label]) =>
          <Field key={field} label={label}><input className={inputClass} required={field === "description" || field === "quantity"} inputMode={field === "quantity" ? "decimal" : "text"} value={r[field]} onChange={(e) => setRows((all) => all.map((x, j) => i === j ? { ...x, [field]: e.target.value } : x))} /></Field>)}
        {rows.length > 1 && <Button type="button" variant="outline" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Artikel verwijderen</Button>}
      </fieldset>)}
      <Button type="button" variant="outline" disabled={rows.length >= 100} onClick={() => setRows([...rows, { ...blank }])}>Artikel toevoegen</Button>
      <Field label="Opmerking op de leverbon"><textarea className={inputClass} value={data.notes} onChange={(e) => setData({ ...data, notes: e.target.value })} /></Field>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Bezig met bewaren…" : "Leverbon bewaren"}</Button>
    </form>}
  </Panel>;
}
