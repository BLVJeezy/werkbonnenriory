import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Target = { id: string; name: string; employees: { id: string; name: string }[] };

export function RondbrengCopy({ round }: { round: { id: string; name: string } }) {
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState("");
  const [employee, setEmployee] = useState("");
  const [name, setName] = useState(round.name);
  const [busy, setBusy] = useState(false);
  const targets = useQuery({
    queryKey: ["delivery", "copy-targets"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("delivery_copy_targets");
      if (error) throw error;
      return data as Target[];
    },
  });
  const company = targets.data?.find((t) => t.id === target);
  const copy = async () => {
    if (busy || !company || !employee || !name.trim()) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc("delivery_round_copy", { _source: round.id, _target: target, _employee: employee, _name: name.trim() });
      if (error) throw error;
      toast.success(`Rondbrenglijst gekopieerd naar ${company.name}. Open dat bedrijf om de lijst te bekijken.`);
      setOpen(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "De lijst kon niet gekopieerd worden.");
    } finally { setBusy(false); }
  };
  if (!open) return <Button variant="outline" onClick={() => setOpen(true)}>Naar ander bedrijf kopiëren</Button>;
  if (targets.isPending || targets.isError || !targets.data?.length) return (
    <div className="w-full space-y-3 rounded-lg border bg-background p-3" role="group" aria-label="Rondbrenglijst kopiëren">
      <p role={targets.isError ? "alert" : "status"} className="text-sm text-muted-foreground">
        {targets.isPending ? "Beschikbare bedrijven ophalen…" : targets.isError
          ? "De bedrijven konden niet opgehaald worden. Probeer opnieuw."
          : "Kopiëren naar een ander bedrijf kan alleen met een globale beheerlogin, niet met een bedrijfslogin. Meld je aan met die globale beheerlogin en open het bedrijf met de bronlijst. Er moet ook een ander bedrijf beschikbaar zijn."}
      </p>
      {targets.isError && <Button variant="outline" onClick={() => targets.refetch()}>Opnieuw proberen</Button>}
      <Button variant="outline" onClick={() => setOpen(false)}>Sluiten</Button>
    </div>
  );
  return (
    <div className="w-full space-y-3 rounded-lg border bg-background p-3" role="group" aria-label="Rondbrenglijst kopiëren">
      <p className="text-sm text-muted-foreground">Alleen namen en adressen worden gekopieerd. De nieuwe lijst begint bij Nog te doen, zonder opmerkingen of koppelingen met de oorspronkelijke klantenfiches.</p>
      <label className="block space-y-1"><span className="text-sm font-semibold">Ontvangend bedrijf</span>
        <select className="h-10 w-full rounded-md border bg-background px-2" value={target} disabled={busy} onChange={(e) => { setTarget(e.target.value); setEmployee(""); }}>
          <option value="">Kies een bedrijf</option>{targets.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </label>
      <label className="block space-y-1"><span className="text-sm font-semibold">Medewerker of beheerder bij ontvangend bedrijf</span>
        <select className="h-10 w-full rounded-md border bg-background px-2" value={employee} disabled={busy || !company} onChange={(e) => setEmployee(e.target.value)}>
          <option value="">Kies een medewerker of beheerder</option>{company?.employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      {company && !company.employees.length && <p className="text-sm text-destructive">Dit bedrijf heeft nog geen medewerker of bedrijfsbeheerder. Maak eerst een bedrijfsbeheerlogin aan in het Beheerportaal.</p>}
      <label className="block space-y-1"><span className="text-sm font-semibold">Naam van de kopie</span><Input value={name} maxLength={120} disabled={busy} onChange={(e) => setName(e.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><Button disabled={busy || !company || !employee || !name.trim()} onClick={copy}>{busy ? "Kopiëren…" : "Kopie bevestigen"}</Button><Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Annuleren</Button></div>
    </div>
  );
}
