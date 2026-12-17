import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Geselecteerde klanten op een rondbrenglijst zetten: een nieuwe lijst voor één medewerker, of een bestaande aanvullen. */
export function RondbrengAssign({ customerIds, onDone }: { customerIds: string[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [roundId, setRoundId] = useState("");
  const [name, setName] = useState(`Relatiegeschenken ${new Date().getFullYear()}`);
  const [employeeId, setEmployeeId] = useState("");
  const [busy, setBusy] = useState(false);

  const employees = useQuery({
    queryKey: ["delivery", "employees"],
    queryFn: async () => {
      const { data, error } = await supabase.from("tk_employees").select("id, name, user_id").eq("active", true).order("name");
      if (error) throw error;
      return data;
    },
  });
  const rounds = useQuery({
    queryKey: ["delivery", "rounds"],
    queryFn: async () => {
      const { data, error } = await supabase.from("delivery_rounds").select("id, name, employee_id, created_at").order("created_at", { ascending: false }).order("id");
      if (error) throw error;
      return data;
    },
  });

  const save = async () => {
    if (busy) return;
    if (!roundId && !name.trim()) { toast.error("Geef de lijst een naam."); return; }
    if (!roundId && !employeeId) { toast.error("Kies de medewerker die de lijst rondbrengt."); return; }
    setBusy(true);
    // Zonder gekozen lijst maakt de database een nieuwe aan; de gegenereerde types kennen die lege waarde niet.
    const { error } = await supabase.rpc("delivery_round_save", {
      _round: (roundId || null) as string, _name: name, _employee: (employeeId || null) as string, _customers: customerIds,
    });
    setBusy(false);
    if (error) { toast.error(error.message || "De lijst kon niet bewaard worden."); return; }
    toast.success(`${customerIds.length} klant${customerIds.length === 1 ? "" : "en"} op de rondbrenglijst gezet`);
    qc.invalidateQueries({ queryKey: ["delivery"] });
    onDone();
  };

  const field = "h-10 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground";
  return (
    <div className="mt-3 space-y-3 rounded-md border border-primary/40 bg-primary/5 p-3">
      <p className="text-xs text-muted-foreground">
        De medewerker ziet van deze klanten alleen naam en adres, met een knop Route en een knop om af te vinken. Opvolgen doe je op de pagina{" "}
        <Link to="/rondbrengen" className="font-semibold underline">Rondbrengen</Link>.
      </p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="space-y-1">
          <span className="block text-xs font-bold uppercase text-muted-foreground">Lijst</span>
          <select className={field} value={roundId} onChange={(e) => setRoundId(e.target.value)}>
            <option value="">Nieuwe lijst</option>
            {(rounds.data ?? []).map((r) => <option key={r.id} value={r.id}>Toevoegen aan: {r.name}</option>)}
          </select>
        </label>
        {!roundId && (
          <>
            <label className="space-y-1">
              <span className="block text-xs font-bold uppercase text-muted-foreground">Naam van de lijst</span>
              <Input className="h-10" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
            <label className="space-y-1">
              <span className="block text-xs font-bold uppercase text-muted-foreground">Medewerker</span>
              <select className={field} value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                <option value="">— kies een medewerker —</option>
                {(employees.data ?? []).map((e) => (
                  <option key={e.id} value={e.id}>{e.name}{e.user_id ? "" : " (nog geen eigen login)"}</option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {employees.isError && <p role="alert" className="text-sm text-destructive">De medewerkers konden niet geladen worden.</p>}
      {employees.data?.length === 0 && <p className="text-sm text-muted-foreground">Er zijn nog geen actieve medewerkers. Maak er eerst een aan bij Medewerkers.</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={save}>{busy ? "Bezig…" : roundId ? "Toevoegen aan lijst" : "Lijst aanmaken"}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onDone}>Annuleren</Button>
      </div>
    </div>
  );
}
