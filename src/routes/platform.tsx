import { createFileRoute, redirect } from "@tanstack/react-router";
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
import { createPlatformAdmin, createTenant, listPlatformAdmins } from "@/lib/platform.functions";
import type { PlatformTenant } from "@/lib/platform";

// Het beheerportaal staat buiten de bedrijfsapp: alleen een beheerder van het platform komt erin, een login van een bedrijf nooit.
export const Route = createFileRoute("/platform")({
  ssr: false,
  head: () => ({ meta: [{ title: "Beheerportaal — alle bedrijven" }, { name: "robots", content: "noindex" }] }),
  beforeLoad: async () => {
    const { data: s } = await supabase.auth.getSession();
    if (!s.session) throw redirect({ to: "/auth" });
    const { data, error } = await supabase.rpc("is_platform_admin");
    if (!error && data !== true) throw redirect({ to: "/" });
  },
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
  const me = useQuery({
    queryKey: ["platform", "ik"], enabled: admin.data === true,
    queryFn: async () => { const { data, error } = await supabase.rpc("platform_me"); if (error) throw error; return data?.[0] ?? null; },
  });
  const companyLogin = me.data?.company_login !== false;
  // Volledig herladen: alle gegevens in het geheugen horen bij het vorige bedrijf.
  const enter = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.rpc("platform_enter_tenant", { p_id: id }); if (error) throw error; },
    onSuccess: () => { window.location.assign("/dashboard"); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Bedrijf openen mislukt"),
  });
  const signOut = async () => {
    if (!companyLogin) await supabase.rpc("platform_leave_tenant");
    await supabase.auth.signOut();
    window.location.assign("/auth");
  };
  const update = useMutation({
    mutationFn: async (t: { id: string; status: string; locked: string[] }) => {
      const { error } = await supabase.rpc("platform_update_tenant", { p_id: t.id, p_status: t.status, p_locked_modules: t.locked });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Opgeslagen"); return qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Opslaan mislukt"),
  });

  if (admin.isPending) return <p className="p-6 text-muted-foreground">Laden…</p>;
  if (admin.data !== true) return <p className="p-6 text-muted-foreground">Deze pagina is alleen voor de globale beheerder.</p>;

  return (
    <div className="min-h-dvh bg-background">
      <div className="border-b bg-card">
        <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
          <div className="min-w-0">
            <p className="truncate text-lg font-black uppercase">Beheerportaal</p>
            <p className="truncate text-xs text-muted-foreground">Alle bedrijven in deze app</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {companyLogin && me.data && <Button asChild size="sm" variant="outline"><a href="/dashboard">Terug naar {me.data.tenant_name ?? "de app"}</a></Button>}
            <Button size="sm" variant="outline" onClick={signOut}>Afmelden</Button>
          </div>
        </div>
      </div>
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-6">
      <header className="space-y-1">
        <h1 className="text-3xl font-black uppercase">Bedrijven</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Elk bedrijf werkt in deze app met volledig eigen gegevens, instellingen, nummering en logins. Hier maak je een bedrijf aan,
          open of sluit je het, bepaal je welke onderdelen het mag gebruiken en ga je erin werken als beheerder.
        </p>
      </header>

      {me.data && companyLogin && (
        <p className="rounded-md border border-primary/40 bg-primary/5 p-3 text-sm" data-testid="bedrijfslogin-melding">
          Je bent aangemeld met een login van {me.data.tenant_name ?? "een bedrijf"}. Daarmee kun je niet in andere bedrijven werken.
          Maak hieronder een globale beheerder aan en meld daarmee aan; daarna kun je deze login uit het portaal halen.
        </p>
      )}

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
                    <p className="truncate font-semibold">{t.name}</p>
                    <p className="truncate text-sm text-muted-foreground">{t.contact_email || "geen contactadres"} · {t.logins} login{t.logins === 1 ? "" : "s"}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                    {!companyLogin && <Button size="sm" disabled={t.status !== "open" || enter.isPending} onClick={() => enter.mutate(t.id)}>In dit bedrijf werken</Button>}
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

      <GlobalAdmins />
    </div>
    </div>
  );
}

function GlobalAdmins() {
  const qc = useQueryClient();
  const list = useServerFn(listPlatformAdmins);
  const create = useServerFn(createPlatformAdmin);
  const [form, setForm] = useState({ email: "", password: "" });
  const key = ["platform", "beheerders"] as const;
  const admins = useQuery({ queryKey: key, queryFn: () => list() });
  const add = useMutation({
    mutationFn: () => create({ data: form }),
    onSuccess: () => { toast.success("Globale beheerder aangemaakt"); setForm({ email: "", password: "" }); return qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Aanmaken mislukt"),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.rpc("platform_remove_admin", { p_user: id }); if (error) throw error; },
    onSuccess: () => { toast.success("Toegang tot het beheerportaal ingetrokken"); return qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Verwijderen mislukt"),
  });
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-bold">Globale beheerders</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">Een globale beheerder hoort bij geen enkel bedrijf en kan in elk bedrijf werken. Een login van een bedrijf kan dit nooit worden.</p>
      {admins.isError && <p className="text-destructive">De beheerders konden niet geladen worden.</p>}
      <ul className="space-y-2">
        {(admins.data ?? []).map((a) => (
          <li key={a.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border bg-card p-3" data-testid={`beheerder-${a.email}`}>
            <div className="min-w-0">
              <p className="truncate font-medium">{a.email}{a.self ? " (jij)" : ""}</p>
              <p className="truncate text-sm text-muted-foreground">{a.companyLogin ? "Login van een bedrijf — kan niet in andere bedrijven werken" : "Globale beheerder"}</p>
            </div>
            {!a.self && <Button size="sm" variant="outline" className="shrink-0 text-destructive" disabled={remove.isPending}
              onClick={() => { if (confirm(`${a.email} de toegang tot het beheerportaal ontnemen?`)) remove.mutate(a.id); }}>Toegang intrekken</Button>}
          </li>
        ))}
      </ul>
      <form className="space-y-4 rounded-md border bg-card p-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <h3 className="font-semibold">Nieuwe globale beheerder</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="gb-mail">E-mailadres (nog zonder login in deze app)</Label><Input id="gb-mail" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} /></div>
          <div className="space-y-1.5"><Label htmlFor="gb-wachtwoord">Wachtwoord (minstens 12 tekens)</Label><Input id="gb-wachtwoord" type="password" required minLength={12} maxLength={72} autoComplete="new-password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} /></div>
        </div>
        <Button type="submit" disabled={add.isPending}>{add.isPending ? "Aanmaken…" : "Globale beheerder aanmaken"}</Button>
      </form>
    </section>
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
