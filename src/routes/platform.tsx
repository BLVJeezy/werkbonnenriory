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
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { MODULES, OPTIONS, disabledModules, disabledOptions, optionPatch, type ModuleKey } from "@/lib/modules";
import { createPlatformAdmin, createTenant, createTenantLogin, importTenantTrial, listPlatformAdmins, listTenantLogins } from "@/lib/platform.functions";
import { DOCUMENT_MODES, documentMode, type DocumentMode } from "@/lib/company-documents";
import { HOME_ONLY_MODULES, ROLE_LABELS, type PlatformTenant } from "@/lib/platform";

// Het beheerportaal staat buiten de bedrijfsapp: alleen een beheerder van het platform komt erin, een login van een bedrijf nooit.
export const Route = createFileRoute("/platform")({
  ssr: false,
  head: () => ({ meta: [{ title: "Bedrijfsportaal — globaal beheer" }, { name: "description", content: "Beheer bedrijven, toegang, onderdelen en proefimports in het Bedrijfsportaal." }, { property: "og:title", content: "Bedrijfsportaal — globaal beheer" }, { property: "og:description", content: "Afgeschermd beheer van bedrijven, toegang en proefimports." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }, { name: "robots", content: "noindex" }] }),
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
    queryFn: async () => { 
      const [list, opts, modes] = await Promise.all([supabase.rpc("platform_tenants"), supabase.rpc("platform_tenant_options"), supabase.rpc("platform_document_modes")]);
      if (list.error) throw list.error;
      if (opts.error) throw opts.error;
      if (modes.error) throw modes.error;
      const documents = new Map((modes.data ?? []).map(m => [m.id, documentMode(m.document_mode)]));
      const off = new Map((opts.data ?? []).map((o) => [o.id, o.options_off]));
      return (list.data ?? []).map((t) => ({ ...t, options_off: off.get(t.id) ?? [], document_mode: documents.get(t.id) ?? "werkbon" })) as PlatformTenant[];
    },
  });
  const me = useQuery({
    queryKey: ["platform", "ik"], enabled: admin.data === true,
    queryFn: async () => { const { data, error } = await supabase.rpc("platform_me"); if (error) throw error; return data?.[0] ?? null; },
  });
  const companyLogin = me.data?.company_login !== false;
  const imports = useQuery({
    queryKey: ["platform", "proefimports"], enabled: admin.data === true && !companyLogin,
    queryFn: async () => { const { data, error } = await supabase.rpc("platform_trial_imports"); if (error) throw error; return data ?? []; },
  });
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

  const options = useMutation({
    mutationFn: async (t: { id: string; off: string[] }) => {
      const { error } = await supabase.rpc("platform_set_tenant_options", { p_id: t.id, p_options_off: t.off });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Opgeslagen"); return qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Opslaan mislukt"),
  });
  const documents = useMutation({
    mutationFn: async (t: { id: string; mode: DocumentMode }) => {
      const { error } = await supabase.rpc("platform_set_document_mode", { p_id: t.id, p_mode: t.mode });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Documentkeuze opgeslagen"); return qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Opslaan mislukt"),
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = (tenants.data ?? []).find((t) => t.id === selectedId) ?? null;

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
          Meld aan met een globale beheerlogin om in andere bedrijven te werken of een nieuwe globale beheerder toe te voegen.
        </p>
      )}

      {selected ? (
        <TenantDetail tenant={selected} companyLogin={companyLogin} busy={update.isPending || options.isPending || documents.isPending} entering={enter.isPending}
          onBack={() => setSelectedId(null)} onEnter={() => enter.mutate(selected.id)}
          onUpdate={(status, locked) => update.mutate({ id: selected.id, status, locked })}
          onDocuments={(mode) => documents.mutate({ id: selected.id, mode })}
          onOptions={(off) => options.mutate({ id: selected.id, off })} />
      ) : (<>
      <NewTenantForm onCreated={() => qc.invalidateQueries({ queryKey: KEY })} />
      {!companyLogin && <TrialImportForm onImported={() => { void qc.invalidateQueries({ queryKey: KEY }); void qc.invalidateQueries({ queryKey: ["platform", "proefimports"] }); }} />}

      <section className="space-y-3">
        <h2 className="text-lg font-bold">Alle bedrijven</h2>
        {tenants.isPending && <p className="text-muted-foreground">Laden…</p>}
        {tenants.isError && <p className="text-destructive">De bedrijven konden niet geladen worden.</p>}
        <ul className="space-y-3">
          {(tenants.data ?? []).map((t) => {
            const off = new Set([...disabledModules(t.locked_modules)]).size + disabledOptions(t.options_off).size;
            return (
              <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border bg-card p-4" data-testid={`bedrijf-${t.name}`}>
                <div className="min-w-0">
                  <p className="truncate font-semibold">{t.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {t.status === "open" ? "Open" : "Gesloten"} · {t.logins} login{t.logins === 1 ? "" : "s"} · {off === 0 ? "alles aan" : `${off} ${off === 1 ? "keuze" : "keuzes"} uit`}
                  </p>
                </div>
                <div className="flex shrink-0 flex-col items-stretch gap-2 sm:flex-row sm:items-center">
                  {!companyLogin && <Button size="sm" disabled={t.status !== "open" || enter.isPending} onClick={() => enter.mutate(t.id)}>In dit bedrijf werken</Button>}
                  <Button size="sm" variant="outline" onClick={() => setSelectedId(t.id)}>Beheren</Button>
                </div>
                {imports.data?.filter((i) => i.tenant_id === t.id).map((i) => <p key={i.tenant_id} className="col-span-2 text-sm text-muted-foreground">Proefimport: {i.customers} klant · {i.products} product · {i.suppliers} leverancier · {i.stock_moves} voorraadmutaties, saldo {i.stock_balance}. Logo, huisstijl en voorraadgeschiedenis zijn bewaard; voorraadbediening en btw-vrijstelling zijn nog niet aangesloten. Facturen blijven daarom uit.</p>)}
              </li>
            );
          })}
        </ul>
      </section>

      <GlobalAdmins canAdd={!companyLogin} />
      </>)}
    </div>
    </div>
  );
}

/** Alle keuzes van één bedrijf: open of gesloten, per onderdeel aan of uit, en per onderdeel de keuzes die erbij horen. */
function TenantDetail({ tenant: t, companyLogin, busy, entering, onBack, onEnter, onUpdate, onOptions, onDocuments }: {
  tenant: PlatformTenant; companyLogin: boolean; busy: boolean; entering: boolean;
  onBack: () => void; onEnter: () => void; onUpdate: (status: string, locked: string[]) => void; onOptions: (off: string[]) => void; onDocuments: (mode: DocumentMode) => void;
}) {
  const [confirmOff, setConfirmOff] = useState<ModuleKey | null>(null);
  const locked = disabledModules(t.locked_modules);
  const optionsOff = disabledOptions(t.options_off);
  const setModule = (key: ModuleKey, on: boolean) =>
    onUpdate(t.status, on ? t.locked_modules.filter((k) => k !== key) : [...t.locked_modules.filter((k) => k !== key), key]);
  const confirming = MODULES.find((m) => m.key === confirmOff);
  return (
    <section className="space-y-4" data-testid="bedrijf-beheren">
      <Button variant="outline" size="sm" onClick={onBack}>Terug naar bedrijven</Button>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border bg-card p-4">
        <div className="min-w-0">
          <h2 className="truncate text-xl font-black">{t.name}</h2>
          <p className="truncate text-sm text-muted-foreground">{t.contact_email || "geen contactadres"} · {t.logins} login{t.logins === 1 ? "" : "s"}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          <Label htmlFor="bedrijf-open" className="text-sm">{t.status === "open" ? "Open" : "Gesloten"}</Label>
          <Switch id="bedrijf-open" checked={t.status === "open"} disabled={t.is_home || busy} onCheckedChange={(on) => onUpdate(on ? "open" : "voorbereiding", t.locked_modules)} />
        </div>
        {!companyLogin && <Button size="sm" className="col-span-2 justify-self-start" disabled={t.status !== "open" || entering} onClick={onEnter}>In dit bedrijf werken</Button>}
      </div>

      <div className="space-y-3 rounded-md border bg-card p-4">
        <h3 className="text-lg font-bold">Documenten voor dit bedrijf</h3>
        <p className="text-sm text-muted-foreground">Een bestelbon registreert producten die een klant bestelt, zonder interventie. Bestaande documenten blijven bewaard.</p>
        <Label htmlFor="bedrijf-documenten">Documentkeuze</Label>
        <select id="bedrijf-documenten" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={t.document_mode} disabled={companyLogin || busy} onChange={e => onDocuments(documentMode(e.target.value))}>
          {DOCUMENT_MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
        </select>
        {companyLogin && <p className="text-sm text-muted-foreground">Alleen de globale beheerder kan deze keuze wijzigen.</p>}
      </div>

      {!companyLogin && <TenantLogins tenantId={t.id} tenantName={t.name} />}

      <div className="space-y-2">
        <h3 className="text-lg font-bold">Onderdelen en keuzes</h3>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Uitzetten verbergt het onderdeel of de keuze voor dit bedrijf. Er wordt niets verwijderd: alle gegevens blijven bewaard en komen terug bij aanzetten.
          Aanzetten geeft niemand extra toegang; dat blijven de logins van het bedrijf bepalen.
        </p>
      </div>
      <ul className="space-y-3">
        {MODULES.map((m) => {
          const on = !locked.has(m.key);
          const choices = OPTIONS.filter((o) => o.module === m.key);
          return (
            <li key={m.key} className="rounded-md border bg-card p-4" data-testid={`onderdeel-${m.key}`}>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <div className="min-w-0">
                  <Label htmlFor={`pm-${m.key}`} className="font-semibold">{m.label}</Label>
                  <p className="text-sm text-muted-foreground">{m.description}{!t.is_home && HOME_ONLY_MODULES.includes(m.key) ? " Werkt voorlopig alleen bij het eerste bedrijf." : ""}</p>
                </div>
                <Switch id={`pm-${m.key}`} checked={on} disabled={busy} onCheckedChange={(next) => { if (!next && t.is_home) setConfirmOff(m.key); else setModule(m.key, next); }} />
              </div>
              {choices.length > 0 && (
                <ul className="mt-3 space-y-2 border-t pt-3">
                  {choices.map((o) => (
                    <li key={o.key}>
                      <label className={`grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 text-sm ${on ? "" : "opacity-60"}`}>
                        <Checkbox className="mt-0.5" checked={on && !optionsOff.has(o.key)} disabled={!on || busy} onCheckedChange={(next) => onOptions(optionPatch(t.options_off, o.key, next === true))} />
                        <span className="min-w-0"><span className="font-medium">{o.label}</span><span className="block text-muted-foreground">{o.description}</span></span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-sm text-muted-foreground">Dashboard, Klanten, Instellingen en Handleiding blijven aan. Kalender en werkbonnen volgen de documentkeuze hierboven.</p>

      <AlertDialog open={!!confirming} onOpenChange={(open) => { if (!open) setConfirmOff(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirming?.label} uitzetten voor {t.name}?</AlertDialogTitle>
            <AlertDialogDescription>Dit onderdeel verdwijnt dan meteen uit het menu van iedereen bij {t.name}. De gegevens blijven bewaard.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Annuleren</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (confirmOff) setModule(confirmOff, false); setConfirmOff(null); }}>Ja, uitzetten</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/** Logins van één bedrijf: wie kan aanmelden, en een beheerder toevoegen (bv. na een proefimport, die zonder logins start). */
function TenantLogins({ tenantId, tenantName }: { tenantId: string; tenantName: string }) {
  const qc = useQueryClient();
  const list = useServerFn(listTenantLogins);
  const create = useServerFn(createTenantLogin);
  const [form, setForm] = useState({ email: "", password: "" });
  const key = ["platform", "logins", tenantId] as const;
  const logins = useQuery({ queryKey: key, queryFn: () => list({ data: { tenantId } }) });
  const add = useMutation({
    mutationFn: () => create({ data: { tenantId, ...form } }),
    onSuccess: async () => { toast.success(`Beheerder voor ${tenantName} aangemaakt`); setForm({ email: "", password: "" }); await qc.invalidateQueries({ queryKey: key }); await qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Aanmaken mislukt"),
  });
  return (
    <section className="space-y-3" data-testid="bedrijf-logins">
      <h3 className="text-lg font-bold">Logins van dit bedrijf</h3>
      {logins.isError && <p className="text-destructive">De logins konden niet geladen worden.</p>}
      {logins.data?.length === 0 && <p className="text-sm text-muted-foreground">Nog geen logins: niemand van {tenantName} kan aanmelden.</p>}
      <ul className="space-y-2">
        {(logins.data ?? []).map((l) => (
          <li key={l.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md border bg-card p-3">
            <span className="min-w-0 truncate font-medium">{l.email}</span>
            <span className="shrink-0 text-sm text-muted-foreground">{ROLE_LABELS[l.role] ?? l.role}</span>
          </li>
        ))}
      </ul>
      <form className="space-y-4 rounded-md border bg-card p-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <h4 className="font-semibold">Beheerder toevoegen</h4>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="bl-mail">E-mailadres (nog zonder login in deze app)</Label><Input id="bl-mail" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} /></div>
          <div className="space-y-1.5"><Label htmlFor="bl-wachtwoord">Tijdelijk wachtwoord (minstens 10 tekens)</Label><Input id="bl-wachtwoord" type="password" required minLength={10} maxLength={72} autoComplete="new-password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} /></div>
        </div>
        <p className="text-sm text-muted-foreground">De beheerder maakt daarna zelf ploegen en andere logins aan bij Instellingen, en kan zijn wachtwoord wijzigen via “Wachtwoord vergeten”.</p>
        <Button type="submit" disabled={add.isPending}>{add.isPending ? "Aanmaken…" : "Beheerder aanmaken"}</Button>
      </form>
    </section>
  );
}

function GlobalAdmins({ canAdd }: { canAdd: boolean }) {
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
      {canAdd && <form className="space-y-4 rounded-md border bg-card p-4" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <h3 className="font-semibold">Nieuwe globale beheerder</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="gb-mail">E-mailadres (nog zonder login in deze app)</Label><Input id="gb-mail" type="email" required autoComplete="off" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} /></div>
          <div className="space-y-1.5"><Label htmlFor="gb-wachtwoord">Wachtwoord (minstens 12 tekens)</Label><Input id="gb-wachtwoord" type="password" required minLength={12} maxLength={72} autoComplete="new-password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} /></div>
        </div>
        <Button type="submit" disabled={add.isPending}>{add.isPending ? "Aanmaken…" : "Globale beheerder aanmaken"}</Button>
      </form>}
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

function TrialImportForm({ onImported }: { onImported: () => void }) {
  const importTrial = useServerFn(importTenantTrial);
  const [file, setFile] = useState<File | null>(null);
  const mutation = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Kies een proefexport.");
      const data = new FormData(); data.set("archive", file);
      return importTrial({ data });
    },
    onSuccess: (result) => { toast.success(`${result.name}: proefgegevens overgezet, bedrijf staat gesloten`); onImported(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Proefimport mislukt"),
  });
  return <form className="space-y-3 border-y border-border py-5" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
    <h2 className="text-lg font-bold">Proefexport overzetten</h2>
    <Label htmlFor="trial-archive">ZIP-bestand</Label>
    <Input id="trial-archive" type="file" accept=".zip" disabled={mutation.isPending} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
    <p className="text-sm text-muted-foreground">Start gesloten, zonder bestaande logins of koppelingen. Niet-ondersteunde gegevens blijven bewaard in de eigen exportkopie. Dezelfde ZIP maakt geen dubbel bedrijf.</p>
    <Button type="submit" disabled={!file || mutation.isPending}>{mutation.isPending ? "Overzetten…" : "Proefexport overzetten"}</Button>
  </form>;
}
