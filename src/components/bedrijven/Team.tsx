import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { listMembers, setMember, type CompanyRole, type Member } from "@/lib/bedrijven/api";
import { canOpen, ROLE_LABEL } from "@/lib/bedrijven/rules";
import { useCompany, usePilot, useSave } from "./context";
import { Field, inputClass, Message, NoAccess, Panel } from "./parts";

export function TeamScreen() {
  const { transport, userId } = usePilot();
  const { company, role } = useCompany();
  const save = useSave(company.id);
  const allowed = canOpen(role, "team");
  const [draft, setDraft] = useState<Member | null>(null);
  const members = useQuery({ queryKey: ["bedrijven", company.id, "team"], queryFn: () => listMembers(transport, company.id), enabled: allowed });
  if (!allowed) return <NoAccess />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    if (await save(() => setMember(transport, company.id, draft), "Teamlid bewaard")) setDraft(null);
  };

  return (
    <>
      {draft ? (
        <Panel title="Teamlid wijzigen">
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
            <Field label="Naam"><input className={inputClass} required value={draft.display_name} onChange={(e) => setDraft({ ...draft, display_name: e.target.value })} /></Field>
            <Field label="Rol">
              <select className={inputClass} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as CompanyRole })}>
                {(Object.keys(ROLE_LABEL) as CompanyRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
              </select>
            </Field>
            <label className="flex items-center gap-2 text-sm font-semibold sm:col-span-2">
              <input type="checkbox" className="size-5" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
              Actief
            </label>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit">Bewaren</Button>
              <Button type="button" variant="outline" onClick={() => setDraft(null)}>Annuleren</Button>
            </div>
          </form>
        </Panel>
      ) : null}
      <Panel title="Team">
        {members.isPending ? <Message>Laden…</Message> : members.isError ? <Message>Het team kon niet geladen worden.</Message> : (
          <ul className="space-y-2">
            {members.data.map((m) => (
              <li key={m.user_id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-border bg-background p-3" data-testid="teamlid">
                <div className="min-w-0">
                  <p className="truncate font-bold">{m.display_name}{m.user_id === userId ? " (u)" : ""}</p>
                  <p className="text-sm text-muted-foreground">{ROLE_LABEL[m.role]}{m.active ? "" : " · niet actief"}</p>
                </div>
                <Button variant="outline" size="sm" className="shrink-0" onClick={() => setDraft(m)}>Wijzigen</Button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-sm text-muted-foreground">
          Een nieuw teamlid toevoegen kan in deze proefversie nog niet zelf. Vraag het aan uw contactpersoon; die koppelt de nieuwe login aan uw bedrijf.
        </p>
      </Panel>
    </>
  );
}
