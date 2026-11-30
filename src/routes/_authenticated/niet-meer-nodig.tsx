import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useRole } from "@/lib/use-role";
import { notNeededListRows, restoreNotNeededPatch } from "@/lib/not-needed";
import { werkbonNr } from "@/lib/werkbon-number";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Th, tableCls, tableWrap } from "@/components/SortTable";

export const Route = createFileRoute("/_authenticated/niet-meer-nodig")({
  head: () => ({ meta: [
    { title: "Niet meer nodig — Riory Werkbonnen" },
    { name: "description", content: "Interne lijst van taken die als niet meer nodig zijn weggezet, met de reden." },
    { property: "og:title", content: "Niet meer nodig — Riory Werkbonnen" },
    { property: "og:description", content: "Interne lijst van taken die als niet meer nodig zijn weggezet, met de reden." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: NotNeededList,
});

const day = (value: string | null) => value ? new Date(value.length === 10 ? `${value}T12:00:00` : value).toLocaleDateString("nl-BE", { day: "2-digit", month: "2-digit", year: "numeric" }) : null;

function NotNeededList() {
  const role = useRole();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const { data = [], isPending, error } = useQuery({
    queryKey: ["work_orders", "not-needed"],
    enabled: role === "admin",
    queryFn: async () => {
      const { data, error } = await supabase.from("work_orders")
        .select("id, number, customer_name, scheduled_date, not_needed, not_needed_reason, not_needed_at, technicians(name)")
        .eq("not_needed", true).order("id").limit(1000);
      if (error) throw error;
      return notNeededListRows(data ?? []);
    },
  });
  if (!role) return <p className="text-muted-foreground">Laden…</p>;
  if (role !== "admin") return <p className="text-muted-foreground">Deze lijst is alleen voor de beheerder.</p>;
  const needle = search.trim().toLocaleLowerCase("nl-BE");
  const rows = data.filter((r) => !needle || [r.customer_name, r.reasonLabel, r.number, r.technicians?.name].join(" ").toLocaleLowerCase("nl-BE").includes(needle));
  async function restore(id: string) {
    setBusy(id);
    const { error } = await supabase.from("work_orders").update(restoreNotNeededPatch()).eq("id", id);
    setBusy(null);
    if (error) { toast.error("Herstellen mislukt. Probeer opnieuw."); return; }
    toast.success("Taak staat terug in de kalender");
    await qc.invalidateQueries({ queryKey: ["work_orders"] });
  }
  return (
    <div className="space-y-5">
      <PageHeader
        title="Niet meer nodig"
        subtitle="Taken die uit de kalender zijn weggezet, met de reden. Alleen intern zichtbaar."
        badge={<Badge variant="secondary" className="font-mono">{rows.length} / {data.length}</Badge>}
        actions={<Button variant="outline" asChild><Link to="/kalender">Naar kalender</Link></Button>}
      />
      <Input aria-label="Zoeken in niet meer nodig" placeholder="Klant, reden, ploeg…" className="sm:max-w-sm" value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <p role="alert" className="text-sm text-destructive">De lijst kon niet worden opgehaald.</p>}
      {isPending ? <p className="text-muted-foreground">Laden…</p> : rows.length === 0 ? <p className="text-muted-foreground">Geen weggezette taken gevonden.</p> : <>
        <div className={`${tableWrap} hidden md:block`}>
          <table className={tableCls}>
            <thead><tr><Th>Klant</Th><Th>Oorspronkelijk gepland</Th><Th>Reden</Th><Th>Weggezet op</Th><Th /></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="font-semibold">{r.customer_name || "Onbekende klant"}{r.technicians?.name && <span className="block text-xs font-normal text-muted-foreground">{r.technicians.name}</span>}</td>
                  <td className="whitespace-nowrap">{day(r.scheduled_date) ?? <span className="text-muted-foreground">Niet ingepland</span>}</td>
                  <td className={`max-w-md whitespace-pre-wrap break-words ${r.hasReason ? "" : "italic text-muted-foreground"}`}>{r.reasonLabel}</td>
                  <td className="whitespace-nowrap">{day(r.not_needed_at) ?? <span className="text-muted-foreground">Onbekend</span>}</td>
                  <td><div className="flex justify-end gap-2">
                    <Button size="sm" variant="outline" asChild><Link to="/werkbonnen/$id" params={{ id: r.id }}>Taak {werkbonNr(r.number)} openen</Link></Button>
                    <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => restore(r.id)}>Herstellen</Button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ul className="space-y-3 md:hidden">
          {rows.map((r) => (
            <li key={r.id} className="space-y-2 rounded-xl border border-border/90 bg-card p-3.5 shadow-xs">
              <p className="break-words font-semibold">{r.customer_name || "Onbekende klant"}</p>
              <p className={`whitespace-pre-wrap break-words text-sm ${r.hasReason ? "" : "italic text-muted-foreground"}`}>{r.reasonLabel}</p>
              <dl className="grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                <div><dt className="font-semibold uppercase tracking-wide">Oorspronkelijk gepland</dt><dd className="text-sm text-foreground">{day(r.scheduled_date) ?? "Niet ingepland"}</dd></div>
                <div><dt className="font-semibold uppercase tracking-wide">Weggezet op</dt><dd className="text-sm text-foreground">{day(r.not_needed_at) ?? "Onbekend"}</dd></div>
              </dl>
              <div className="grid grid-cols-2 gap-2">
                <Button size="sm" variant="outline" asChild><Link to="/werkbonnen/$id" params={{ id: r.id }}>Taak openen</Link></Button>
                <Button size="sm" variant="outline" disabled={busy === r.id} onClick={() => restore(r.id)}>Herstellen</Button>
              </div>
            </li>
          ))}
        </ul>
      </>}
    </div>
  );
}
