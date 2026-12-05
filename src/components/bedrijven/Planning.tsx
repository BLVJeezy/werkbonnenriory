import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { createWorkOrder, listActivities, listCustomers, listMembers, listPlanning, planWorkOrder, type WorkOrder } from "@/lib/bedrijven/api";
import { addDays, brusselsToday, canOpen, dayLabel, STATUS_LABEL, weekDays, workOrderLabel } from "@/lib/bedrijven/rules";
import { useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, Message, NoAccess, Panel } from "./parts";

type Draft = { id: string | null; customerId: string; activityId: string; description: string; scheduledDate: string; assigneeId: string };

export function PlanningScreen() {
  const { transport } = usePilot();
  const { company, role } = useCompany();
  const save = useSave(company.id);
  const [anchor, setAnchor] = useState(() => brusselsToday());
  const [draft, setDraft] = useState<Draft | null>(null);
  const days = weekDays(anchor);
  const from = days[0] ?? anchor;
  const to = days[6] ?? anchor;
  const allowed = canOpen(role, "planning", company);

  const planning = useQuery({ queryKey: ["bedrijven", company.id, "planning", from, to], queryFn: () => listPlanning(transport, company.id, from, to), enabled: allowed });
  const customers = useQuery({ queryKey: ["bedrijven", company.id, "klanten"], queryFn: () => listCustomers(transport, company.id), enabled: allowed });
  const activities = useQuery({ queryKey: ["bedrijven", company.id, "activiteiten"], queryFn: () => listActivities(transport, company.id), enabled: allowed });
  const members = useQuery({ queryKey: ["bedrijven", company.id, "team"], queryFn: () => listMembers(transport, company.id), enabled: allowed });
  if (!allowed) return <NoAccess />;

  const customerName = (id: string) => customers.data?.find((c) => c.id === id)?.name ?? "Klant";
  const memberName = (id: string | null) => (id ? members.data?.find((m) => m.user_id === id)?.display_name ?? "Teamlid" : "Niet toegewezen");
  const activityName = (id: string | null) => (id ? activities.data?.find((a) => a.id === id)?.name ?? "" : "");
  const today = brusselsToday();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    const ok = draft.id
      ? await save(() => planWorkOrder(transport, company.id, draft.id!, { scheduledDate: draft.scheduledDate || null, assigneeId: draft.assigneeId || null, description: draft.description }), "Planning bewaard")
      : await save(() => createWorkOrder(transport, company.id, {
          customerId: draft.customerId, activityId: draft.activityId || null, description: draft.description,
          scheduledDate: draft.scheduledDate || null, assigneeId: draft.assigneeId || null,
        }), "Werkbon aangemaakt");
    if (ok) setDraft(null);
  };

  const card = (w: WorkOrder) => (
    <li key={w.id} className="rounded-md border border-border bg-background p-3" data-testid="werkbon">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
        <div className="min-w-0">
          <p className="truncate font-bold">
            <span className="font-mono text-sm">{workOrderLabel(company.work_order_prefix, w.number)}</span> · {customerName(w.customer_id)}
          </p>
          <p className="text-sm text-muted-foreground">{[activityName(w.activity_id), memberName(w.assigned_user_id), STATUS_LABEL[w.status]].filter(Boolean).join(" · ")}</p>
          {w.description ? <p className="mt-1 whitespace-pre-wrap text-sm">{w.description}</p> : null}
          {w.work_notes ? <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">Notitie uitvoerder: {w.work_notes}</p> : null}
        </div>
        {w.status !== "afgewerkt" ? (
          <Button
            variant="outline" size="sm" className="shrink-0"
            onClick={() => setDraft({ id: w.id, customerId: w.customer_id, activityId: w.activity_id ?? "", description: w.description, scheduledDate: w.scheduled_date ?? "", assigneeId: w.assigned_user_id ?? "" })}
          >
            Plannen
          </Button>
        ) : null}
      </div>
    </li>
  );

  const activeMembers = (members.data ?? []).filter((m) => m.active);
  const activeActivities = (activities.data ?? []).filter((a) => a.active);

  return (
    <>
      {draft ? (
        <Panel title={draft.id ? "Werkbon plannen" : "Nieuwe werkbon"}>
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
            {draft.id ? (
              <p className="font-semibold sm:col-span-2">{customerName(draft.customerId)}</p>
            ) : (
              <>
                <Field label="Klant">
                  <select className={inputClass} required value={draft.customerId} onChange={(e) => setDraft({ ...draft, customerId: e.target.value })}>
                    <option value="">Kies een klant</option>
                    {(customers.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </Field>
                <Field label="Activiteit">
                  <select className={inputClass} value={draft.activityId} onChange={(e) => setDraft({ ...draft, activityId: e.target.value })}>
                    <option value="">Geen activiteit</option>
                    {activeActivities.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </Field>
              </>
            )}
            <Field label="Dag">
              <input className={inputClass} type="date" value={draft.scheduledDate} onChange={(e) => setDraft({ ...draft, scheduledDate: e.target.value })} />
            </Field>
            <Field label="Uitvoerder">
              <select className={inputClass} value={draft.assigneeId} onChange={(e) => setDraft({ ...draft, assigneeId: e.target.value })}>
                <option value="">Niet toegewezen</option>
                {activeMembers.map((m) => <option key={m.user_id} value={m.user_id}>{m.display_name}</option>)}
              </select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Omschrijving">
                <textarea className={`${inputClass} h-24 py-2`} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
              </Field>
            </div>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Bewaren</Button>
              <Button type="button" variant="outline" onClick={() => setDraft(null)}>Annuleren</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel
        title="Planning"
        action={<Button size="sm" onClick={() => setDraft({ id: null, customerId: "", activityId: "", description: "", scheduledDate: today, assigneeId: "" })}>Nieuwe werkbon</Button>}
      >
        <div className="mb-3 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setAnchor(addDays(anchor, -7))}>Vorige week</Button>
          <Button variant="outline" size="sm" onClick={() => setAnchor(today)}>Deze week</Button>
          <Button variant="outline" size="sm" onClick={() => setAnchor(addDays(anchor, 7))}>Volgende week</Button>
        </div>
        {planning.isPending ? <Message>Planning laden…</Message> : planning.isError ? <Message>De planning kon niet geladen worden.</Message> : (
          <div className="space-y-4">
            {days.map((d) => {
              const rows = planning.data.planned.filter((w) => w.scheduled_date === d);
              return (
                <section key={d} aria-label={dayLabel(d)}>
                  <h3 className={`mb-1 text-sm font-bold uppercase ${d === today ? "text-primary" : "text-muted-foreground"}`}>{dayLabel(d)}{d === today ? " · vandaag" : ""}</h3>
                  {rows.length ? <ul className="space-y-2">{rows.map(card)}</ul> : <p className="text-sm text-muted-foreground">Niets gepland.</p>}
                </section>
              );
            })}
          </div>
        )}
      </Panel>

      <Panel title="Nog in te plannen">
        {planning.data?.unplanned.length ? <ul className="space-y-2">{planning.data.unplanned.map(card)}</ul> : <Message>Alles heeft een dag.</Message>}
      </Panel>
    </>
  );
}
