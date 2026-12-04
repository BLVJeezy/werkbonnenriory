import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { updateCompany } from "@/lib/bedrijven/api";
import { canOpen, workOrderLabel } from "@/lib/bedrijven/rules";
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
  if (!canOpen(role, "instellingen")) return <NoAccess />;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await save(() => updateCompany(transport, company.id, { name, orgNumber, prefix }), "Instellingen bewaard")) {
      await queryClient.invalidateQueries({ queryKey: ["bedrijven", "sessie"] });
    }
  };

  return (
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
  );
}
