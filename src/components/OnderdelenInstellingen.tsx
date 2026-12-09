import { myTenant } from "@/lib/my-tenant";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { MODULES, UPCOMING_OPTIONS, disabledModules, modulePatch, type ModuleKey } from "@/lib/modules";
import { MODULES_QUERY_KEY } from "@/lib/use-modules";
import { ownSettings } from "@/lib/tenant-settings";

export function OnderdelenInstellingen() {
  const qc = useQueryClient();
  const { data: stored } = useQuery({
    queryKey: [...MODULES_QUERY_KEY, "beheer"],
    queryFn: async () => {
      const { data, error } = await ownSettings(supabase.from("settings").select("disabled_modules")).single();
      if (error) throw error;
      return data.disabled_modules;
    },
  });

  async function toggle(key: ModuleKey, label: string, on: boolean) {
    const { error } = await ownSettings(supabase.from("settings").update(modulePatch(stored, key, on)));
    if (error) toast.error(error.message);
    else toast.success(on ? `${label} staat weer aan` : `${label} is verborgen`);
    await qc.invalidateQueries({ queryKey: MODULES_QUERY_KEY });
  }

  const tenant = useQuery({ queryKey: ["mijn-bedrijf"], queryFn: myTenant, staleTime: 300_000 });
  if (!stored) return <p className="text-muted-foreground">Laden…</p>;
  const off = disabledModules(stored);
  const locked = new Set(tenant.data?.lockedModules ?? []);
  return (
    <section className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Zet onderdelen die je niet gebruikt uit: ze verdwijnen dan uit het menu en de pagina opent niet meer. Uitzetten verwijdert niets — alle gegevens blijven bewaard en lopende automatische verwerkingen gaan gewoon door. Aanzetten geeft niemand extra toegang: wie een onderdeel mag zien, blijft bepaald door de logins en ploeginstellingen.
      </p>
      <ul className="divide-y rounded-md border bg-card">
        {MODULES.map((m) => (
          <li key={m.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3 sm:p-4">
            <div className="min-w-0">
              <Label htmlFor={`onderdeel-${m.key}`} className="font-semibold">{m.label}</Label>
              <p className="text-sm text-muted-foreground">{m.description}{locked.has(m.key) ? " Niet beschikbaar voor dit bedrijf." : ""}</p>
            </div>
            <Switch id={`onderdeel-${m.key}`} disabled={locked.has(m.key)} checked={!off.has(m.key) && !locked.has(m.key)} onCheckedChange={(on) => void toggle(m.key, m.label, on)} />
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted-foreground">Dashboard, Kalender, werkbonnen, Klanten, Instellingen, Handleiding en de eigen pagina’s van medewerkers blijven altijd aan.</p>
      <div className="rounded-md border bg-muted/40 p-4">
        <p className="text-sm font-semibold">Volgt later — staat nu uit</p>
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
          {UPCOMING_OPTIONS.map((o) => <li key={o.key}>{o.label}</li>)}
        </ul>
      </div>
    </section>
  );
}
