import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { CompanyRole } from "@/lib/bedrijven/api";
import { COMPANY_MODULES } from "@/lib/bedrijven/modules";
import { ROLE_LABEL } from "@/lib/bedrijven/rules";
import { PilotError } from "@/lib/bedrijven/transport";
import {
  addAccess, companyDetail, createCompany, listCompanies, LOG_LABEL, platformAdmin, setAccess, setCompanyActive,
  setCompanyModules, toggleModule, type PlatformCompany, type PlatformMember,
} from "@/lib/bedrijven/platform/api";
import type { PlatformTransport } from "@/lib/bedrijven/platform/transport";
import { CenterCard, Field, inputClass, Message, Panel } from "../parts";

export const PLATFORM_PRODUCT_NAME = "Platformbeheer";
export type PlatformRuntime = { state: "loading" } | { state: "closed" } | { state: "ready"; transport: PlatformTransport };

const errorText = (error: unknown) => (error instanceof PilotError ? error.message : "Dat is niet gelukt. Probeer het opnieuw.");
const ROLES = Object.keys(ROLE_LABEL) as CompanyRole[];
const dateText = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("nl-BE", { day: "2-digit", month: "2-digit", year: "numeric" });
};

/** Voert een beheerbewerking uit, toont het resultaat en ververst alles wat het beheer in beeld heeft. */
function useRun() {
  const queryClient = useQueryClient();
  return async (job: () => Promise<unknown>, done: string): Promise<boolean> => {
    try {
      await job();
      toast.success(done);
      return true;
    } catch (error) {
      toast.error(errorText(error));
      return false;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["platform", "gegevens"] });
    }
  };
}

function SignIn({ transport, onDone }: { transport: PlatformTransport; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await transport.auth.signIn(email.trim(), password);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <CenterCard title="Aanmelden">
      <p className="text-muted-foreground">{PLATFORM_PRODUCT_NAME}. Alleen voor de beheerder van het platform.</p>
      <form onSubmit={submit} className="space-y-3">
        <Field label="E-mailadres">
          <input className={inputClass} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Wachtwoord">
          <input className={inputClass} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error ? <p role="alert" className="text-sm font-semibold text-destructive">{error}</p> : null}
        <Button type="submit" className="h-11 w-full" disabled={busy}>Aanmelden</Button>
      </form>
    </CenterCard>
  );
}

function NewCompany({ transport, onCreated }: { transport: PlatformTransport; onCreated: (id: string) => void }) {
  const run = useRun();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", orgNumber: "", ownerEmail: "", ownerName: "" });
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });
  if (!open) return <Button onClick={() => setOpen(true)}>Nieuw bedrijf</Button>;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    let created = "";
    const ok = await run(async () => {
      created = await createCompany(transport, { name: form.name.trim(), orgNumber: form.orgNumber.trim(), ownerEmail: form.ownerEmail.trim(), ownerName: form.ownerName.trim() });
    }, "Bedrijf aangemaakt");
    setBusy(false);
    if (ok && created) onCreated(created);
  };
  return (
    <Panel title="Nieuw bedrijf">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label="Naam van het bedrijf"><input className={inputClass} required minLength={2} maxLength={120} value={form.name} onChange={set("name")} /></Field>
        <Field label="Ondernemingsnummer (mag leeg)"><input className={inputClass} maxLength={40} value={form.orgNumber} onChange={set("orgNumber")} /></Field>
        <Field label="E-mailadres van de zaakvoerder"><input className={inputClass} type="email" required value={form.ownerEmail} onChange={set("ownerEmail")} /></Field>
        <Field label="Naam van de zaakvoerder"><input className={inputClass} required maxLength={80} value={form.ownerName} onChange={set("ownerName")} /></Field>
        <p className="text-sm text-muted-foreground sm:col-span-2">De login van de zaakvoerder moet al bestaan. Een nieuw bedrijf start leeg, met alle onderdelen aan.</p>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" disabled={busy}>Bedrijf aanmaken</Button>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>Annuleren</Button>
        </div>
      </form>
    </Panel>
  );
}

function Overview({ transport, onOpen }: { transport: PlatformTransport; onOpen: (id: string) => void }) {
  const companies = useQuery({ queryKey: ["platform", "gegevens", "bedrijven"], queryFn: () => listCompanies(transport) });
  return (
    <div className="space-y-4">
      <NewCompany transport={transport} onCreated={onOpen} />
      <Panel title="Bedrijven">
        {companies.isPending ? <Message>Laden…</Message> : companies.isError ? <Message>De bedrijven konden niet geladen worden.</Message>
          : companies.data.length === 0 ? <Message>Er zijn nog geen bedrijven.</Message> : (
            <ul className="space-y-2">
              {companies.data.map((c: PlatformCompany) => (
                <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-border bg-background p-3" data-testid="bedrijf">
                  <div className="min-w-0">
                    <p className="truncate font-bold">{c.name}</p>
                    <p className="text-sm text-muted-foreground">
                      {c.active ? "Actief" : "Niet actief"} · {c.members} {c.members === 1 ? "login" : "logins"}
                      {c.disabled.length ? ` · ${c.disabled.length} ${c.disabled.length === 1 ? "onderdeel" : "onderdelen"} uit` : " · alle onderdelen aan"}
                    </p>
                  </div>
                  <Button variant="outline" size="sm" className="shrink-0" onClick={() => onOpen(c.id)}>Beheren</Button>
                </li>
              ))}
            </ul>
          )}
        <p className="mt-3 text-sm text-muted-foreground">
          U beheert hier bedrijven, toegangen en onderdelen. Klanten, werkbonnen en documenten van een bedrijf zijn in dit beheer niet zichtbaar.
        </p>
      </Panel>
    </div>
  );
}

function Access({ transport, companyId, members }: { transport: PlatformTransport; companyId: string; members: PlatformMember[] }) {
  const run = useRun();
  const [draft, setDraft] = useState<PlatformMember | null>(null);
  const [added, setAdded] = useState({ email: "", displayName: "", role: "planner" as CompanyRole });
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft || busy) return;
    setBusy(true);
    if (await run(() => setAccess(transport, companyId, { ...draft, display_name: draft.display_name.trim() }), "Toegang bewaard")) setDraft(null);
    setBusy(false);
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    if (await run(() => addAccess(transport, companyId, { email: added.email.trim(), role: added.role, displayName: added.displayName.trim() }), "Toegang toegevoegd")) {
      setAdded({ email: "", displayName: "", role: "planner" });
    }
    setBusy(false);
  };
  return (
    <Panel title="Toegangen">
      <ul className="space-y-2">
        {members.map((m) => (
          <li key={m.user_id} className="rounded-md border border-border bg-background p-3" data-testid="toegang">
            {draft?.user_id === m.user_id ? (
              <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
                <Field label="Naam"><input className={inputClass} required maxLength={80} value={draft.display_name} onChange={(e) => setDraft({ ...draft, display_name: e.target.value })} /></Field>
                <Field label="Rol">
                  <select aria-label="Rol" className={inputClass} value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value as CompanyRole })}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </select>
                </Field>
                <label className="flex items-center gap-2 text-sm font-semibold sm:col-span-2">
                  <input type="checkbox" className="size-5" checked={draft.active} onChange={(e) => setDraft({ ...draft, active: e.target.checked })} />
                  Mag aanmelden bij dit bedrijf
                </label>
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <Button type="submit" disabled={busy}>Bewaren</Button>
                  <Button type="button" variant="outline" onClick={() => setDraft(null)}>Annuleren</Button>
                </div>
              </form>
            ) : (
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                <div className="min-w-0">
                  <p className="truncate font-bold">{m.display_name}</p>
                  <p className="truncate text-sm text-muted-foreground">{m.email || "geen e-mailadres"}</p>
                  <p className="text-sm text-muted-foreground">{ROLE_LABEL[m.role]}{m.active ? "" : " · toegang ingetrokken"}</p>
                </div>
                <Button variant="outline" size="sm" className="shrink-0" onClick={() => setDraft(m)}>Wijzigen</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="mt-4 grid gap-3 border-t border-border pt-4 sm:grid-cols-2">
        <h3 className="font-extrabold sm:col-span-2">Toegang toevoegen</h3>
        <Field label="E-mailadres van de login"><input className={inputClass} type="email" required value={added.email} onChange={(e) => setAdded({ ...added, email: e.target.value })} /></Field>
        <Field label="Naam in het bedrijf"><input className={inputClass} required maxLength={80} value={added.displayName} onChange={(e) => setAdded({ ...added, displayName: e.target.value })} /></Field>
        <Field label="Rol voor de nieuwe toegang">
          <select aria-label="Rol voor de nieuwe toegang" className={inputClass} value={added.role} onChange={(e) => setAdded({ ...added, role: e.target.value as CompanyRole })}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </Field>
        <p className="text-sm text-muted-foreground sm:col-span-2">De login moet al bestaan. Wachtwoorden zijn hier niet zichtbaar en worden hier niet ingesteld.</p>
        <div className="sm:col-span-2"><Button type="submit" disabled={busy}>Toegang toevoegen</Button></div>
      </form>
    </Panel>
  );
}

function CompanyDetail({ transport, companyId, onBack }: { transport: PlatformTransport; companyId: string; onBack: () => void }) {
  const run = useRun();
  const [busy, setBusy] = useState(false);
  const detail = useQuery({ queryKey: ["platform", "gegevens", "bedrijf", companyId], queryFn: () => companyDetail(transport, companyId) });
  const back = <Button variant="outline" onClick={onBack}>Terug naar bedrijven</Button>;
  if (detail.isPending) return <div className="space-y-4">{back}<Message>Laden…</Message></div>;
  if (detail.isError) return <div className="space-y-4">{back}<Message>Dit bedrijf kon niet geladen worden.</Message></div>;
  const { company, members, log } = detail.data;
  const act = async (job: () => Promise<unknown>, done: string) => {
    if (busy) return;
    setBusy(true);
    await run(job, done);
    setBusy(false);
  };
  const toggleActive = () => {
    if (company.active && !window.confirm(`${company.name} deactiveren? Niemand van dit bedrijf kan zich dan nog aanmelden. Alle gegevens blijven bewaard.`)) return;
    void act(() => setCompanyActive(transport, company.id, !company.active), company.active ? "Bedrijf gedeactiveerd" : "Bedrijf geactiveerd");
  };
  return (
    <div className="space-y-4">
      {back}
      <Panel title={company.name} action={<Button variant={company.active ? "outline" : "default"} size="sm" disabled={busy} onClick={toggleActive}>{company.active ? "Deactiveren" : "Activeren"}</Button>}>
        <p className="text-sm" data-testid="bedrijfsstatus">{company.active ? "Actief" : "Niet actief: niemand van dit bedrijf kan zich aanmelden."}</p>
        <p className="text-sm text-muted-foreground">
          {company.org_number ? `Ondernemingsnummer ${company.org_number} · ` : ""}Aangemaakt op {dateText(company.created_at)}
        </p>
      </Panel>
      <Panel title="Onderdelen">
        <ul className="space-y-2">
          {COMPANY_MODULES.map((m) => (
            <li key={m.key}>
              <label className="flex items-center gap-3 rounded-md border border-border bg-background p-3 font-semibold">
                <input
                  type="checkbox" className="size-5 shrink-0" disabled={busy} checked={!company.disabled.includes(m.key)}
                  onChange={(e) => void act(() => setCompanyModules(transport, company.id, toggleModule(company.disabled, m.key, e.target.checked)), e.target.checked ? `${m.label} staat aan` : `${m.label} staat uit`)}
                />
                {m.label}
              </label>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-muted-foreground">Uitschakelen verbergt het onderdeel voor dit bedrijf en blokkeert wijzigingen. Bestaande gegevens blijven bewaard en komen terug bij inschakelen.</p>
      </Panel>
      <Access transport={transport} companyId={company.id} members={members} />
      <Panel title="Logboek van het beheer">
        {log.length === 0 ? <Message>Nog geen beheeracties voor dit bedrijf.</Message> : (
          <ul className="space-y-1 text-sm">
            {log.map((l) => (
              <li key={l.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3">
                <span className="text-muted-foreground">{dateText(l.created_at)}</span>
                <span className="min-w-0 break-words">{LOG_LABEL[l.action] ?? l.action}{l.detail ? ` — ${l.detail}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

/**
 * Het overkoepelende beheer: dicht zonder geldige instellingen, daarna aanmelden, daarna alleen
 * verder wanneer de database bevestigt dat deze login platformbeheerder is.
 */
export function PlatformPortal({ runtime }: { runtime: PlatformRuntime }) {
  const queryClient = useQueryClient();
  const transport = runtime.state === "ready" ? runtime.transport : null;
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    if (!transport) return;
    return transport.auth.onChange(() => {
      // Een andere login mag nooit gegevens van de vorige in beeld krijgen.
      queryClient.removeQueries({ queryKey: ["platform", "gegevens"] });
      setSelected(null);
      void queryClient.invalidateQueries({ queryKey: ["platform", "sessie"] });
    });
  }, [transport, queryClient]);

  const session = useQuery({
    queryKey: ["platform", "sessie"],
    enabled: !!transport,
    queryFn: async () => {
      const userId = await transport!.auth.userId();
      return { userId, admin: userId ? await platformAdmin(transport!) : null };
    },
  });

  if (runtime.state === "closed") {
    return <CenterCard title="Niet beschikbaar"><p>Deze omgeving is niet beschikbaar.</p></CenterCard>;
  }
  if (!transport || session.isPending) {
    return <div className="flex min-h-dvh items-center justify-center bg-background text-sm text-muted-foreground">Even geduld…</div>;
  }
  if (session.isError) {
    return (
      <CenterCard title="Laden mislukt">
        <p>De gegevens konden niet geladen worden.</p>
        <Button onClick={() => session.refetch()}>Opnieuw proberen</Button>
      </CenterCard>
    );
  }
  const signOut = async () => {
    await transport.auth.signOut();
    queryClient.removeQueries({ queryKey: ["platform", "gegevens"] });
    queryClient.setQueryData(["platform", "sessie"], { userId: null, admin: null });
    setSelected(null);
  };
  const { userId, admin } = session.data;
  if (!userId) return <SignIn transport={transport} onDone={() => session.refetch()} />;
  if (admin === null) {
    return (
      <CenterCard title="Geen toegang">
        <p>Deze login heeft geen toegang tot het platformbeheer.</p>
        <Button variant="outline" onClick={signOut}>Afmelden</Button>
      </CenterCard>
    );
  }
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border bg-card">
        <div className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-black">{PLATFORM_PRODUCT_NAME}</h1>
            <p className="truncate text-sm text-muted-foreground">Aangemeld als {admin}</p>
          </div>
          <Button variant="outline" size="sm" className="shrink-0" onClick={signOut}>Afmelden</Button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-4">
        {selected
          ? <CompanyDetail key={selected} transport={transport} companyId={selected} onBack={() => setSelected(null)} />
          : <Overview transport={transport} onOpen={setSelected} />}
      </main>
    </div>
  );
}
