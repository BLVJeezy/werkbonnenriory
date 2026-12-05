import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { listActivities, saveActivity } from "@/lib/bedrijven/api";
import { canOpen, euro, parseRate } from "@/lib/bedrijven/rules";
import { useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, Message, NoAccess, Panel } from "./parts";

type Draft = { id: string | null; name: string; rate: string; active: boolean };

export function ActivitiesScreen() {
  const { transport } = usePilot();
  const { company, role } = useCompany();
  const save = useSave(company.id);
  const allowed = canOpen(role, "activiteiten", company);
  const [draft, setDraft] = useState<Draft | null>(null);
  const activities = useQuery({ queryKey: ["bedrijven", company.id, "activiteiten"], queryFn: () => listActivities(transport, company.id), enabled: allowed });
  if (!allowed) return <NoAccess />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const rate = parseRate(draft.rate);
    if (rate === null) {
      toast.error("Vul een geldig uurtarief in, bijvoorbeeld 65 of 65,50");
      return;
    }
    if (await save(() => saveActivity(transport, company.id, { id: draft.id, name: draft.name, hourly_rate: rate, active: draft.active }), "Activiteit bewaard")) setDraft(null);
  };

  return (
    <>
      {draft ? (
        <Panel title={draft.id ? "Activiteit wijzigen" : "Nieuwe activiteit"}>
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
            <Field label="Naam"><input className={inputClass} required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
            <Field label="Uurtarief (€, excl. btw)"><input className={inputClass} inputMode="decimal" required value={draft.rate} onChange={(e) => setDraft({ ...draft, rate: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-sm font-semibold sm:col-span-2">
              <input type="checkbox" className="size-5" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
              In gebruik
            </label>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Bewaren</Button>
              <Button type="button" variant="outline" onClick={() => setDraft(null)}>Annuleren</Button>
            </div>
          </form>
        </Panel>
      ) : null}
      <Panel title="Activiteiten en tarieven" action={<Button size="sm" onClick={() => setDraft({ id: null, name: "", rate: "", active: true })}>Nieuwe activiteit</Button>}>
        {activities.isPending ? <Message>Laden…</Message> : activities.isError ? <Message>De activiteiten konden niet geladen worden.</Message> : activities.data.length ? (
          <ul className="space-y-2">
            {activities.data.map((a) => (
              <li key={a.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-border bg-background p-3">
                <div className="min-w-0">
                  <p className="truncate font-bold">{a.name}</p>
                  <p className="text-sm text-muted-foreground">{euro(a.hourly_rate)} per uur{a.active ? "" : " · niet in gebruik"}</p>
                </div>
                <Button variant="outline" size="sm" className="shrink-0" onClick={() => setDraft({ id: a.id, name: a.name, rate: String(a.hourly_rate).replace(".", ","), active: a.active })}>Wijzigen</Button>
              </li>
            ))}
          </ul>
        ) : <Message>Nog geen activiteiten. Voeg de eerste toe.</Message>}
      </Panel>
    </>
  );
}
