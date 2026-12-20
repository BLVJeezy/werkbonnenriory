import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowDownUp, Check, Home, MapPin, Printer, Undo2, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { formatAddress } from "@/lib/address";
import {
  DELIVERY_CONTACT_MAX, DELIVERY_STATUS_LABEL, deliveryContactError, deliveryProgress, deliveryReportError, deliveryRouteUrl, deliveryStatus,
  deliveryAssignment, deliveryStopFromRow, type DeliveryAssignee, type DeliveryStatus, type DeliveryStop,
} from "@/lib/delivery-rounds";
import { hasSavedOrder, orderDeliveryStops } from "@/lib/delivery-route";
import { useRole } from "@/lib/use-role";
import { RondbrengAddress } from "./RondbrengAddress";
import { RondbrengOrder } from "./RondbrengOrder";
import { RondbrengPrint } from "./RondbrengPrint";
import { RondbrengCopy } from "./RondbrengCopy";

type Round = { id: string; name: string; employee_id: string | null; admin_user_id: string | null; created_at: string };
type Employee = DeliveryAssignee;
type Filter = DeliveryStatus | "alles";

const stopsKey = (roundId: string) => ["delivery", "stops", roundId] as const;
const when = (iso: string) => new Date(iso).toLocaleString("nl-BE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });

/** Alle adressen van één lijst; in stukken gelezen zodat een lange lijst volledig blijft. */
async function loadStops(roundId: string): Promise<DeliveryStop[]> {
  const all: DeliveryStop[] = [];
  for (let from = 0; ; from += 1000) {
    // De leesweergave geeft per klant alleen het adres waar geleverd wordt; het oorspronkelijke adres achter een leveradres wordt hier niet opgehaald.
    const { data, error } = await supabase.from("delivery_stop_list")
      .select("id, customer_name, contact_person, street, house_number, postal_code, city, has_delivery_address, status, note, done_at, position, reorder_hint")
      .eq("round_id", roundId).order("id").range(from, from + 999);
    if (error) throw error;
    all.push(...data.flatMap((r) => deliveryStopFromRow(r) ?? []));
    if (data.length < 1000) return all;
  }
}

function StopRow({ stop, roundId, isAdmin, number }: { stop: DeliveryStop; roundId: string; isAdmin: boolean; number: number | null }) {
  const qc = useQueryClient();
  const [failing, setFailing] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [contact, setContact] = useState("");
  const [addressing, setAddressing] = useState(false);
  const status = deliveryStatus(stop.status);
  const address = formatAddress(stop);
  const route = deliveryRouteUrl(stop);

  const report = async (next: DeliveryStatus, text = "") => {
    if (busy) return;
    const problem = deliveryReportError(next, text);
    if (problem) { toast.error(problem); return; }
    setBusy(true);
    const { error } = await supabase.rpc("delivery_stop_report", { _stop: stop.id, _status: next, _note: text });
    setBusy(false);
    if (error) { toast.error(error.message || "Dit kon niet bewaard worden. Probeer opnieuw."); return; }
    setFailing(false);
    setNote("");
    await qc.invalidateQueries({ queryKey: stopsKey(roundId) });
  };
  const saveContact = async (value: string) => {
    if (busy) return;
    const problem = deliveryContactError(value);
    if (problem) { toast.error(problem); return; }
    setBusy(true);
    const { error } = await supabase.rpc("delivery_stop_contact", { _stop: stop.id, _contact: value.trim() });
    setBusy(false);
    if (error) { toast.error(error.message || "De contactpersoon kon niet bewaard worden. Probeer opnieuw."); return; }
    setEditing(false);
    toast.success(value.trim() ? "Contactpersoon bewaard" : "Contactpersoon gewist");
    await qc.invalidateQueries({ queryKey: stopsKey(roundId) });
  };
  const remove = async () => {
    if (busy) return;
    setBusy(true);
    const { data, error } = await supabase.from("delivery_stops").delete().eq("id", stop.id).select("id");
    setBusy(false);
    if (error || !data?.length) { toast.error("Deze klant kon niet van de lijst gehaald worden."); return; }
    await qc.invalidateQueries({ queryKey: stopsKey(roundId) });
  };

  return (
    <li className={`space-y-2 rounded-lg border p-3 ${status === "geleverd" ? "border-emerald-600/40 bg-emerald-50" : status === "mislukt" ? "border-destructive/40 bg-destructive/5" : "bg-card"}`}>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
        <div className="min-w-0">
          <p className="font-bold text-foreground">{number != null && <span className="mr-1.5 font-mono text-primary"><span className="sr-only">Plaats </span>{number}.</span>}{stop.customer_name}</p>
          <p className="text-sm text-muted-foreground break-words">
            {stop.has_delivery_address && <span className="mr-1.5 font-bold text-foreground">Leveradres:</span>}{address ?? "Geen adres bekend"}
          </p>
          {isAdmin && stop.reorder_hint && <p className="mt-1 text-sm text-foreground">Adres gewijzigd na het bewaren van de volgorde; de plaats in de volgorde is niet aangepast.</p>}
          {stop.contact_person && (
            <p className="mt-1 flex items-start gap-1.5 text-sm text-foreground">
              <UserRound className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 break-words">Contactpersoon: <strong>{stop.contact_person}</strong></span>
            </p>
          )}
        </div>
        <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs font-bold ${status === "geleverd" ? "border-emerald-700 text-emerald-800" : status === "mislukt" ? "border-destructive text-destructive" : "border-border text-muted-foreground"}`}>
          {DELIVERY_STATUS_LABEL[status]}
        </span>
      </div>
      {status !== "open" && (
        <p className="text-sm text-foreground">
          {stop.done_at && <span className="text-muted-foreground">{when(stop.done_at)}{stop.note ? " — " : ""}</span>}
          {stop.note}
        </p>
      )}
      {addressing ? (
        <RondbrengAddress stop={stop} onDone={async (changed) => { setAddressing(false); if (changed) await qc.invalidateQueries({ queryKey: stopsKey(roundId) }); }} />
      ) : editing ? (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void saveContact(contact); }}>
          <label className="block space-y-1">
            <span className="block text-xs font-bold uppercase text-muted-foreground">Contactpersoon</span>
            <Input className="h-11" value={contact} maxLength={DELIVERY_CONTACT_MAX} autoFocus autoComplete="off" placeholder="Naam van de persoon ter plaatse (optioneel)" onChange={(e) => setContact(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11" disabled={busy}>{busy ? "Bezig…" : "Opslaan"}</Button>
            {stop.contact_person && <Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => saveContact("")}>Wissen</Button>}
            <Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => setEditing(false)}>Annuleren</Button>
          </div>
        </form>
      ) : failing ? (
        <div className="space-y-2">
          <label className="block space-y-1">
            <span className="block text-xs font-bold uppercase text-muted-foreground">Waarom is de aflevering niet gelukt?</span>
            <Textarea value={note} maxLength={1000} rows={3} autoFocus placeholder="Bijv. niemand thuis, verhuisd, adres niet gevonden" onChange={(e) => setNote(e.target.value)} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-11" disabled={busy} onClick={() => report("mislukt", note)}>{busy ? "Bezig…" : "Opmerking bewaren"}</Button>
            <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => { setFailing(false); setNote(""); }}>Annuleren</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {route && (
            <Button asChild variant="outline" className="min-h-11">
              <a href={route} target="_blank" rel="noopener noreferrer"><MapPin className="size-4" />Route</a>
            </Button>
          )}
          {status === "open" ? (
            <>
              <Button className="min-h-11" disabled={busy} onClick={() => report("geleverd")}><Check className="size-4" />Afgevinkt</Button>
              <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => setFailing(true)}><X className="size-4" />Niet gelukt</Button>
            </>
          ) : (
            <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => report("open")}><Undo2 className="size-4" />Terugzetten</Button>
          )}
          {isAdmin && (
            <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => { setContact(stop.contact_person ?? ""); setEditing(true); }}>
              <UserRound className="size-4" />{stop.contact_person ? "Contactpersoon wijzigen" : "Contactpersoon toevoegen"}
            </Button>
          )}
          {isAdmin && (
            <Button className="min-h-11" variant="outline" disabled={busy} onClick={() => setAddressing(true)}>
              <Home className="size-4" />{stop.has_delivery_address ? "Leveradres wijzigen" : "Leveradres toevoegen"}
            </Button>
          )}
          {isAdmin && status === "open" && (
            <Button className="min-h-11" variant="outline" disabled={busy} onClick={remove}>Van lijst halen</Button>
          )}
        </div>
      )}
    </li>
  );
}

function RoundCard({ round, isAdmin, employees, startOpen, printing, onPrint }: { round: Round; isAdmin: boolean; employees: Employee[]; startOpen: boolean; printing: boolean; onPrint: (on: boolean) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(startOpen);
  const [filter, setFilter] = useState<Filter>(isAdmin ? "alles" : "open");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ordering, setOrdering] = useState(false);
  const stops = useQuery({ queryKey: stopsKey(round.id), queryFn: () => loadStops(round.id), refetchInterval: isAdmin ? 30_000 : false });
  const progress = deliveryProgress(stops.data ?? []);
  // Zonder bewaarde volgorde blijft de lijst per postcode en straat staan; met bewaarde volgorde ziet iedereen dezelfde nummers.
  const ordered = orderDeliveryStops(stops.data ?? []);
  const saved = hasSavedOrder(ordered);
  const stale = saved ? ordered.filter((s) => s.reorder_hint).length : 0;
  const numbers = new Map(ordered.map((s, i) => [s.id, i + 1]));
  const shown = ordered.filter((s) => filter === "alles" || deliveryStatus(s.status) === filter);
  const employee = employees.find((e) => e.id === (round.employee_id ?? round.admin_user_id));

  const reassign = async (employeeId: string) => {
    if (!employeeId || busy) return;
    const person = employees.find((e) => e.id === employeeId);
    if (!person) return;
    setBusy(true);
    const { data, error } = await supabase.from("delivery_rounds").update(deliveryAssignment(person)).eq("id", round.id).select("id");
    setBusy(false);
    if (error || !data?.length) { toast.error("De lijst kon niet aan deze medewerker toegewezen worden."); return; }
    toast.success("Lijst toegewezen");
    await qc.invalidateQueries({ queryKey: ["delivery", "rounds"] });
  };
  const removeRound = async () => {
    if (busy) return;
    setBusy(true);
    const { data, error } = await supabase.from("delivery_rounds").delete().eq("id", round.id).select("id");
    setBusy(false);
    if (error || !data?.length) { toast.error("De lijst kon niet verwijderd worden."); return; }
    toast.success("Lijst verwijderd");
    await qc.invalidateQueries({ queryKey: ["delivery"] });
  };

  const filters: { key: Filter; label: string; n: number }[] = [
    { key: "open", label: "Nog te doen", n: progress.open },
    { key: "geleverd", label: "Afgevinkt", n: progress.geleverd },
    { key: "mislukt", label: "Niet gelukt", n: progress.mislukt },
    { key: "alles", label: "Alles", n: progress.total },
  ];

  return (
    <section aria-label={round.name} className="space-y-3 rounded-xl border bg-card p-3 shadow-xs sm:p-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-black tracking-tight">{round.name}</h2>
          <p className="text-sm text-muted-foreground">
            {isAdmin && <>{employee ? employee.name : "Geen uitvoerder toegewezen"} · </>}
            {stops.isPending ? "Laden…" : `${progress.geleverd} van ${progress.total} afgevinkt${progress.mislukt ? `, ${progress.mislukt} niet gelukt` : ""}`}
          </p>
        </div>
        <Button variant="outline" size="sm" className="shrink-0" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Sluiten" : "Openen"}</Button>
      </div>
      {progress.total > 0 && (
        <div className="h-2 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${progress.geleverd} van ${progress.total} afgevinkt`}>
          <div className="h-full bg-primary" style={{ width: `${Math.round((progress.geleverd / progress.total) * 100)}%` }} />
        </div>
      )}
      {open && (
        <>
          {isAdmin && (
            <div className="flex flex-wrap items-end gap-2 border-t pt-3">
              <label className="min-w-48 space-y-1">
                <span className="block text-xs font-bold uppercase text-muted-foreground">Toegewezen aan</span>
                <select className="h-10 w-full rounded-md border border-input bg-background px-2 text-sm text-foreground" value={round.employee_id ?? round.admin_user_id ?? ""} disabled={busy} onChange={(e) => reassign(e.target.value)}>
                  {!round.employee_id && !round.admin_user_id && <option value="">— kies een medewerker of beheerder —</option>}
                  {employees.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </label>
              {confirmDelete ? (
                <>
                  <Button variant="destructive" className="min-h-10" disabled={busy} onClick={removeRound}>Ja, lijst verwijderen</Button>
                  <Button variant="outline" className="min-h-10" disabled={busy} onClick={() => setConfirmDelete(false)}>Annuleren</Button>
                </>
              ) : (
                <Button variant="outline" className="min-h-10" onClick={() => setConfirmDelete(true)}>Lijst verwijderen</Button>
              )}
              <RondbrengCopy round={round} />
            </div>
          )}
          {!ordering && progress.total > 0 && (
            <div className="flex flex-wrap gap-2">
              {isAdmin && <Button variant="outline" className="min-h-11" onClick={() => { onPrint(false); setOrdering(true); }}><ArrowDownUp className="size-4" />Volgorde aanpassen</Button>}
              <Button variant="outline" className="min-h-11" aria-expanded={printing} onClick={() => onPrint(!printing)}><Printer className="size-4" />Afdrukken</Button>
            </div>
          )}
          {isAdmin && !ordering && stale > 0 && (
            <p role="status" className="rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm text-foreground">
              Van {stale} {stale === 1 ? "klant is het adres" : "klanten is het adres"} gewijzigd nadat je de volgorde opsloeg. De bewaarde volgorde is niet aangepast. Kies <strong>Volgorde aanpassen</strong> als je een nieuw voorstel wilt; na opslaan verdwijnt deze melding.
            </p>
          )}
          {printing && !ordering && <RondbrengPrint roundName={round.name} assignee={employee?.name ?? null} ordered={ordered} saved={saved} onClose={() => onPrint(false)} />}
          {ordering ? (
            <RondbrengOrder roundId={round.id} roundName={round.name} stops={stops.data ?? []} onDone={() => setOrdering(false)} />
          ) : (<>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Toon">
            {filters.map((f) => (
              <Button key={f.key} size="sm" variant={filter === f.key ? "default" : "outline"} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
                {f.label} ({f.n})
              </Button>
            ))}
          </div>
          {stops.isError ? (
            <p role="alert" className="text-sm text-destructive">De adressen konden niet geladen worden. Controleer je internetverbinding.</p>
          ) : shown.length === 0 ? (
            <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              {stops.isPending ? "Laden…" : filter === "open" && progress.total > 0 ? "Alles op deze lijst is afgewerkt." : "Geen adressen in deze weergave."}
            </p>
          ) : (
            <ul className="space-y-2">
              {shown.map((s) => <StopRow key={s.id} stop={s} roundId={round.id} isAdmin={isAdmin} number={saved ? numbers.get(s.id) ?? null : null} />)}
            </ul>
          )}
          </>)}
        </>
      )}
    </section>
  );
}

export function Rondbrengen() {
  // Hoogstens één lijst tegelijk klaar om af te drukken, zodat er nooit een andere lijst mee op papier komt.
  const [printRound, setPrintRound] = useState<string | null>(null);
  const role = useRole();
  const isAdmin = role === "admin";
  const rounds = useQuery({
    queryKey: ["delivery", "rounds"],
    queryFn: async (): Promise<Round[]> => {
      const { data, error } = await supabase.from("delivery_rounds").select("id, name, employee_id, admin_user_id, created_at").order("created_at", { ascending: false }).order("id");
      if (error) throw error;
      return data;
    },
  });
  const employees = useQuery({
    queryKey: ["delivery", "employees"], enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("delivery_assignees");
      if (error) throw error;
      return data as DeliveryAssignee[];
    },
  });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <header className="space-y-1">
        <h1 className="text-2xl font-black uppercase tracking-tight">Rondbrengen</h1>
        <p className="text-sm text-muted-foreground">
          {isAdmin
            ? <>Lijsten met klanten die een medewerker afwerkt, bijvoorbeeld voor relatiegeschenken. Een nieuwe lijst maak je bij <Link to="/klanten" className="font-semibold underline">Klanten</Link>: vink klanten aan en kies Rondbrenglijst.</>
            : "Open Route om naar het adres te rijden en vink af waar je geweest bent. Lukt een aflevering niet, kies dan Niet gelukt en schrijf waarom."}
        </p>
      </header>
      {rounds.isPending ? (
        <p role="status" className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Laden…</p>
      ) : rounds.isError ? (
        <p role="alert" className="rounded-lg border bg-card p-4 text-sm text-destructive">De lijsten konden niet geladen worden. Controleer je internetverbinding en probeer opnieuw.</p>
      ) : rounds.data.length === 0 ? (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          {isAdmin ? "Er is nog geen rondbrenglijst." : "Er is geen rondbrenglijst aan jou toegewezen."}
        </p>
      ) : (
        rounds.data.map((r) => <RoundCard key={r.id} round={r} isAdmin={isAdmin} employees={employees.data ?? []} startOpen={!isAdmin || rounds.data.length === 1} printing={printRound === r.id} onPrint={(on) => setPrintRound(on ? r.id : null)} />)
      )}
    </div>
  );
}
