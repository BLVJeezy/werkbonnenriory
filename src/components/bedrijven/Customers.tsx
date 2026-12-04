import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { listCustomers, saveCustomer, type CustomerInput } from "@/lib/bedrijven/api";
import { addressLine, canOpen } from "@/lib/bedrijven/rules";
import { useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, Message, NoAccess, Panel } from "./parts";

const EMPTY: CustomerInput = { id: null, name: "", street: "", house_number: "", postal_code: "", city: "", phone: "", email: "", notes: "" };

export function CustomersScreen() {
  const { transport } = usePilot();
  const { company, role } = useCompany();
  const save = useSave(company.id);
  const allowed = canOpen(role, "klanten");
  const [draft, setDraft] = useState<CustomerInput | null>(null);
  const customers = useQuery({ queryKey: ["bedrijven", company.id, "klanten"], queryFn: () => listCustomers(transport, company.id), enabled: allowed });
  if (!allowed) return <NoAccess />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    if (!draft.name.trim()) return;
    if (await save(() => saveCustomer(transport, company.id, draft), "Klant bewaard")) setDraft(null);
  };
  const text = (key: Exclude<keyof CustomerInput, "id">, label: string, type = "text") => draft ? (
    <Field label={label}>
      <input className={inputClass} type={type} value={draft[key]} required={key === "name"} onChange={(e) => setDraft({ ...draft, [key]: e.target.value })} />
    </Field>
  ) : null;

  return (
    <>
      {draft ? (
        <Panel title={draft.id ? "Klant wijzigen" : "Nieuwe klant"}>
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">{text("name", "Naam")}</div>
            {text("street", "Straat")}
            {text("house_number", "Nr.")}
            {text("postal_code", "Postcode")}
            {text("city", "Plaats")}
            {text("phone", "Telefoon", "tel")}
            {text("email", "E-mailadres", "email")}
            <div className="sm:col-span-2">{text("notes", "Opmerking")}</div>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Bewaren</Button>
              <Button type="button" variant="outline" onClick={() => setDraft(null)}>Annuleren</Button>
            </div>
          </form>
        </Panel>
      ) : null}
      <Panel title="Klanten" action={<Button size="sm" onClick={() => setDraft(EMPTY)}>Nieuwe klant</Button>}>
        {customers.isPending ? <Message>Laden…</Message> : customers.isError ? <Message>De klanten konden niet geladen worden.</Message> : customers.data.length ? (
          <ul className="space-y-2">
            {customers.data.map((c) => (
              <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-border bg-background p-3">
                <div className="min-w-0">
                  <p className="truncate font-bold">{c.name}</p>
                  <p className="truncate text-sm text-muted-foreground">{[addressLine(c), c.phone].filter(Boolean).join(" · ") || "Geen adres"}</p>
                </div>
                <Button variant="outline" size="sm" className="shrink-0" onClick={() => setDraft(c)}>Wijzigen</Button>
              </li>
            ))}
          </ul>
        ) : <Message>Nog geen klanten. Voeg de eerste toe.</Message>}
      </Panel>
    </>
  );
}
