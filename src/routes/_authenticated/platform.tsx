import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { MODULES } from "@/lib/modules";
import { createTenant } from "@/lib/platform.functions";
import type { PlatformTenant } from "@/lib/platform";

export const Route = createFileRoute("/_authenticated/platform")({
  head: () => ({ meta: [{ title: "Bedrijven — platformbeheer" }, { name: "robots", content: "noindex" }] }),
  component: PlatformPage,
});

const KEY = ["platform", "bedrijven"] as const;

function PlatformPage() {
  const qc = useQueryClient();
  const admin = useQuery({
    queryKey: ["platform", "beheerder"],
    queryFn: async () => { const { data, error } = await supabase.rpc("is_platform_admin"); if (error) throw error; return data === true; },
  });
  const tenants = useQuery({
    queryKey: KEY,
    enabled: admin.data === true,
    queryFn: async () => { const { data, error } = await supabase.rpc("platform_tenants"); if (error) throw error; return (data ?? []) as PlatformTenant[]; },
  });
  const update = useMutation({
    mutationFn: async (t: { id: string; status: string; locked: string[] }) => {
      const { error } = await supabase.rpc("platform_update_tenant", { p_id: t.id, p_status: t.status, p_locked_modules: t.locked });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Opgeslagen"); return qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Opslaan mislukt"),
  });

  if (admin.isPending) return <p className="text-muted-foreground">Laden…</p>;
  if (admin.data !== true) return <p className="text-muted-foreground">Deze pagina is alleen voor de platformbeheerder.</p>;

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-3xl font-black uppercase">Bedrijven</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Elk bedrijf werkt in deze app met volledig eigen gegevens, instellingen, nummering en logins. Hier maak je een bedrijf aan,
          open of sluit je het en bepaal je welke onderdelen het mag gebruiken. Gegevens van een bedrijf zie je hier nooit.
        </p>
      </header>

      <NewTenantForm onCreated={() => qc.invalidateQueries({ queryKey: KEY })} />

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Alle bedrijven</h2>
        {tenants.isPending && <p className="text-muted-foreground">Laden…</p>}
        {tenants.isError && <p className="text-destructive">De bedrijven konden niet geladen worden.</p>}
        <ul className="space-y-3">
          {(tenants.data ?? []).map((t) => {
            const locked = new Set(t.locked_modules);
            return (
              <li key={t.id} className="space-y-3 rounded-md border bg-card p-4" data-testid={`bedrijf-${t.name}`}>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{t.name}{t.is_home ? " (eerste bedrijf)" : ""}</p>
                    <p className="truncate text-sm text-muted-foreground">{t.contact_email || "geen contactadres"} · {t.logins} login{t.logins === 1 ? "" : "s"}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Label htmlFor={`open-${t.id}`} className="text-sm">{t.status === "open" ? "Open" : "Gesloten"}</Label>
                    <Switch id={`open-${t.id}`} checked={t.status === "open"} disabled={t.is_home || update.isPending}
                      onCheckedChange={(on) => update.mutate({ id: t.id, status: on ? "open" : "voorbereiding", locked: t.locked_modules })} />
                  </div>
                </div>
                {!t.is_home && (
                  <fieldset className="space-y-2">
                    <legend className="text-sm font-medium">Onderdelen voor dit bedrijf</legend>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {MODULES.map((m) => (
                        <label key={m.key} className="flex items-center gap-2 text-sm">
                          <Checkbox checked={!locked.has(m.key)} disabled={update.isPending}
                            onCheckedChange={(on) => update.mutate({ id: t.id, status: t.status, locked: on === true ? t.locked_modules.filter((k) => k !== m.key) : [...t.locked_modules, m.key] })} />
                          <span className="min-w-0">{m.label}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function NewTenantForm({ onCreated }: { onCreated: () => unknown }) {
  const create = useServerFn(createTenant);
  const [form, setForm] = useState({ name: "", contactEmail: "", adminEmail: "", adminPassword: "" });
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const mutation = useMutation({
    mutationFn: () => create({ data: form }),
    onSuccess: () => { toast.success(`${form.name} is aangemaakt`); setForm({ name: "", contactEmail: "", adminEmail: "", adminPassword: "" }); return onCreated(); },
    onError: (e) => { toast.error(e instanceof Error ? e.message : "Bedrijf aanmaken mislukt"); return onCreated(); },
  });
  return (
    <form className="space-y-4 rounded-md border bg-card p-4" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
      <h2 className="text-lg font-bold">Nieuw bedrijf</h2>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5"><Label htmlFor="nb-naam">Naam van het bedrijf</Label><Input id="nb-naam" required minLength={2} maxLength={120} value={form.name} onChange={set("name")} /></div>
        <div className="space-y-1.5"><Label htmlFor="nb-contact">Contactadres</Label><Input id="nb-contact" type="email" required value={form.contactEmail} onChange={set("contactEmail")} /></div>
        <div className="space-y-1.5"><Label htmlFor="nb-admin">E-mailadres van de eerste beheerder</Label><Input id="nb-admin" type="email" required autoComplete="off" value={form.adminEmail} onChange={set("adminEmail")} /></div>
        <div className="space-y-1.5"><Label htmlFor="nb-wachtwoord">Tijdelijk wachtwoord (minstens 10 tekens)</Label><Input id="nb-wachtwoord" type="password" required minLength={10} maxLength={72} autoComplete="new-password" value={form.adminPassword} onChange={set("adminPassword")} /></div>
      </div>
      <p className="text-sm text-muted-foreground">Het bedrijf start leeg: geen klanten, producten, tarieven of documenten van een ander bedrijf. De beheerder vult zelf zijn bedrijfsgegevens in bij Instellingen.</p>
      <Button type="submit" disabled={mutation.isPending}>{mutation.isPending ? "Aanmaken…" : "Bedrijf aanmaken"}</Button>
    </form>
  );
}
