import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Clock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CLOCK_ACCESS_NOT_READY, EVENT_LABEL, STATUS_LABEL, WRITER_CONFIRMATION, endDayText, type ClockAccessRow } from "@/lib/clock-access";
import { getClockAccess, getClockAccessHistory, saveClockAccess, saveClockWriter, saveKioskEnforcement } from "@/lib/clock-access.functions";

const listKey = ["tk_clock_access", "list"] as const;
const historyKey = (employeeId: string | null) => ["tk_clock_access", "history", employeeId ?? "system"] as const;
const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const moment = (iso: string) => new Date(iso).toLocaleString("nl-BE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });
/** Value for a datetime-local field: now, in the browser's own time. */
const localNow = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

function useClockAccess() {
  const load = useServerFn(getClockAccess);
  return useQuery({ queryKey: listKey, queryFn: () => load() });
}

/** Owner-only: 'Mag in- en uittikken' for one named employee, with end day, revocation and history. */
export function ClockAccess({ employeeId, employeeName, active }: { employeeId: string; employeeName: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  const all = useClockAccess();
  const row = all.data?.rows.find((r) => r.employee_id === employeeId);
  const on = row?.status === "allowed";
  return <>
    <Button type="button" variant={on ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
      <Clock className="size-4" />{on ? "Mag tikken" : row?.suggested ? "Tikken: nog beslissen" : "Mag niet tikken"}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Mag in- en uittikken — {employeeName}</DialogTitle>
          <DialogDescription>Je beslist dit per persoon, los van ploeg, Planning en Marketing. Inloggen tikt nooit vanzelf in: de medewerker drukt zelf op Tik in en Tik uit.</DialogDescription>
        </DialogHeader>
        {open && (all.isPending ? <p role="status">Laden…</p>
          : all.isError ? <p role="alert" className="text-sm text-destructive">{errorText(all.error, "Kon niet geladen worden.")}</p>
          : !all.data.ready || !row ? <p role="alert" className="text-sm text-destructive">{CLOCK_ACCESS_NOT_READY}</p>
          : <div className="space-y-6">
              <Decision row={row} employeeName={employeeName} active={active} />
              <History employeeId={employeeId} />
            </div>)}
      </DialogContent>
    </Dialog>
  </>;
}

function Decision({ row, employeeName, active }: { row: ClockAccessRow; employeeName: string; active: boolean }) {
  const qc = useQueryClient();
  const save = useServerFn(saveClockAccess);
  const [endsOn, setEndsOn] = useState(row.ends_on ?? "");
  const [revoking, setRevoking] = useState(false);
  const [openShift, setOpenShift] = useState<"keep" | "close">("keep");
  const [closeAt, setCloseAt] = useState(localNow());
  const [reason, setReason] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["tk_clock_access"] });
  const allow = useMutation({
    mutationFn: () => save({ data: { employeeId: row.employee_id, allowed: true, endsOn: endsOn || null, ...(row.suggested ? { note: "Bestaande tikker, nagekeken bij de overschakeling" } : {}) } }),
    onSuccess: () => toast.success(`${employeeName} mag in- en uittikken`),
    onError: (e) => toast.error(errorText(e, "Opslaan mislukt")),
    onSettled: refresh,
  });
  const revoke = useMutation({
    mutationFn: () => save({ data: { employeeId: row.employee_id, allowed: false, openShift: row.open_clock_in ? openShift : "keep", closeAt: row.open_clock_in && openShift === "close" ? new Date(closeAt).toISOString() : null, ...(reason.trim() ? { note: reason.trim() } : {}) } }),
    onSuccess: (res) => { toast.success(res.closed ? "Ingetrokken en open registratie afgesloten" : res.openShift ? "Ingetrokken; de open registratie blijft staan" : "Ingetrokken"); setRevoking(false); setReason(""); },
    onError: (e) => toast.error(errorText(e, "Intrekken mislukt")),
    onSettled: refresh,
  });
  const closeInvalid = !!row.open_clock_in && openShift === "close" && (!closeAt || !reason.trim());

  return (
    <section aria-labelledby="tikrecht-stand" className="space-y-3">
      <h3 id="tikrecht-stand" className="font-bold">Huidige stand</h3>
      <p role="status" className="text-sm">
        <strong>{STATUS_LABEL[row.status]}</strong>
        {row.status === "allowed" && <> — {endDayText(row.ends_on)}.</>}
        {row.status === "expired" && row.ends_on && <> — de einddag {row.ends_on} is voorbij.</>}
        {row.status === "off" && !row.decided && <> — er is nog geen beslissing genomen.</>}
      </p>
      {row.suggested && <p className="rounded-md border border-primary bg-primary/10 p-3 text-sm">Deze medewerker tikte de laatste 90 dagen op de tikklok. Dit is een voorstel om na te kijken: er wordt niets toegekend tot je zelf op "Toestaan" drukt.</p>}
      {row.open_clock_in && <p className="rounded-md border p-3 text-sm">Staat nu <strong>ingetikt</strong> sinds {moment(row.open_clock_in)}.</p>}
      {!row.has_login && <p className="text-xs text-muted-foreground">Geen persoonlijke login: dit recht geldt dan alleen voor de PIN-tikklok, zodra je die laat controleren.</p>}

      <form className="space-y-3 rounded-md border bg-muted/40 p-3" onSubmit={(e) => { e.preventDefault(); if (active) allow.mutate(); }}>
        <p className="text-sm font-bold">{row.status === "allowed" ? "Einddag wijzigen" : "Toestaan"}</p>
        {!active && <p role="alert" className="text-sm text-destructive">Deze medewerker is niet actief.</p>}
        <div className="space-y-1">
          <Label htmlFor={`tik-tot-${row.employee_id}`}>Laatste dag (optioneel, inbegrepen)</Label>
          <Input id={`tik-tot-${row.employee_id}`} type="date" value={endsOn} disabled={!active} onChange={(e) => setEndsOn(e.target.value)} />
          <p className="text-xs text-muted-foreground">Geldig {endDayText(endsOn || null)}. Leeg laten = zonder einddag.</p>
        </div>
        <Button type="submit" size="sm" disabled={!active || allow.isPending}>{allow.isPending ? "Bezig…" : row.status === "allowed" ? "Einddag opslaan" : "Toestaan"}</Button>
      </form>

      {(row.status !== "off" || !row.decided) && (
        !revoking
          ? <Button type="button" size="sm" variant="outline" onClick={() => { setRevoking(true); setCloseAt(localNow()); }}>{row.decided ? "Intrekken" : "Niet toestaan (beslissing vastleggen)"}</Button>
          : <form className="space-y-3 rounded-md border border-destructive p-3" onSubmit={(e) => { e.preventDefault(); if (!closeInvalid) revoke.mutate(); }}>
              <p className="text-sm font-bold">{row.decided ? "Intrekken" : "Niet toestaan"}</p>
              {row.open_clock_in && (
                <fieldset className="space-y-2 text-sm">
                  <legend className="font-medium">{employeeName} staat nog ingetikt. Wat gebeurt er met die registratie?</legend>
                  <label className="flex items-start gap-2"><input type="radio" name="open-shift" className="mt-1" checked={openShift === "keep"} onChange={() => setOpenShift("keep")} /><span>Laten staan — {employeeName} kan nog één keer uittikken, of je verbetert het later in het urenoverzicht.</span></label>
                  <label className="flex items-start gap-2"><input type="radio" name="open-shift" className="mt-1" checked={openShift === "close"} onChange={() => setOpenShift("close")} /><span>Nu afsluiten op een tijdstip dat ik opgeef.</span></label>
                  {openShift === "close" && (
                    <div className="space-y-1">
                      <Label htmlFor={`tik-einde-${row.employee_id}`}>Einde van de registratie</Label>
                      <Input id={`tik-einde-${row.employee_id}`} type="datetime-local" value={closeAt} max={localNow()} onChange={(e) => setCloseAt(e.target.value)} />
                    </div>
                  )}
                </fieldset>
              )}
              <div className="space-y-1">
                <Label htmlFor={`tik-reden-${row.employee_id}`}>Reden{row.open_clock_in && openShift === "close" ? " (verplicht)" : " (optioneel)"}</Label>
                <Input id={`tik-reden-${row.employee_id}`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" variant="destructive" disabled={closeInvalid || revoke.isPending}>{revoke.isPending ? "Bezig…" : row.decided ? "Ja, intrekken" : "Vastleggen: mag niet tikken"}</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setRevoking(false)}>Annuleren</Button>
              </div>
            </form>
      )}
    </section>
  );
}

function History({ employeeId }: { employeeId: string | null }) {
  const load = useServerFn(getClockAccessHistory);
  const history = useQuery({ queryKey: historyKey(employeeId), queryFn: () => load({ data: { employeeId } }) });
  if (history.isPending) return <p role="status" className="text-sm">Historiek laden…</p>;
  if (history.isError) return <p role="alert" className="text-sm text-destructive">Historiek kon niet geladen worden.</p>;
  return (
    <section aria-label="Historiek" className="space-y-2">
      <h3 className="font-bold">Historiek</h3>
      {history.data.length === 0 ? <p className="text-sm text-muted-foreground">Nog geen wijzigingen.</p> : (
        <ol className="space-y-1.5 text-sm">
          {history.data.map((e) => (
            <li key={e.id} className="break-words">
              <span className="font-mono text-xs text-muted-foreground">{moment(e.created_at)}</span><br />
              {EVENT_LABEL[e.action] ?? e.action}{e.action === "granted" ? ` ${endDayText(e.ends_on)}` : ""}{e.detail ? ` — ${e.detail}` : ""}{e.by_admin ? " (beheerder)" : ""}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Owner-only: the two explicit cut-over switches. Both are off until the owner turns them on. */
export function ClockCutover() {
  const all = useClockAccess();
  const qc = useQueryClient();
  const writerFn = useServerFn(saveClockWriter);
  const kioskFn = useServerFn(saveKioskEnforcement);
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const refresh = () => qc.invalidateQueries({ queryKey: ["tk_clock_access"] });
  const writer = useMutation({
    mutationFn: (to: "standalone" | "integrated") => writerFn({ data: { writer: to, confirmation } }),
    onSuccess: () => { toast.success("Opgeslagen"); setConfirmation(""); },
    onError: (e) => toast.error(errorText(e, "Opslaan mislukt")), onSettled: refresh,
  });
  const kiosk = useMutation({
    mutationFn: (enabled: boolean) => kioskFn({ data: { enabled, undecided: all.data?.settings?.undecided ?? 0 } }),
    onSuccess: () => toast.success("Opgeslagen"),
    onError: (e) => toast.error(errorText(e, "Opslaan mislukt")), onSettled: refresh,
  });
  const s = all.data?.settings;
  if (!all.data?.ready || !s) return null;
  const integrated = s.clock_writer === "integrated";
  return <>
    <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}><Clock className="size-4" />Tikklok: {integrated ? "in Werkbonnen" : "nog de losse tikklok"}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Overschakelen van de tikklok</DialogTitle>
          <DialogDescription>Twee aparte stappen, elk pas wanneer jij ze aanzet. Er wordt nooit iets afgesloten of ingetrokken door om te schakelen.</DialogDescription>
        </DialogHeader>
        <div className="space-y-6 text-sm">
          <section className="space-y-2" aria-labelledby="stap-schrijver">
            <h3 id="stap-schrijver" className="font-bold">1. Waar wordt er getikt?</h3>
            <p role="status">Nu: <strong>{integrated ? "in Werkbonnen" : "op de losse Time Keeper Pro"}</strong>. {integrated ? "Medewerkers met het recht kunnen met hun eigen login tikken." : "Tikken met de eigen login staat hier nog uit, zodat er nooit op twee plaatsen tegelijk getikt wordt."}</p>
            {s.open_shifts > 0 && <p className="rounded-md border p-2">Er {s.open_shifts === 1 ? "staat 1 registratie" : `staan ${s.open_shifts} registraties`} open in Werkbonnen. Die blijven ongemoeid.</p>}
            {integrated
              ? <Button type="button" size="sm" variant="outline" disabled={writer.isPending} onClick={() => writer.mutate("standalone")}>Terug naar de losse tikklok</Button>
              : <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); writer.mutate("integrated"); }}>
                  <Label htmlFor="tik-bevestiging">Typ "{WRITER_CONFIRMATION}" nadat de oude tikklok gestopt en nagekeken is</Label>
                  <Input id="tik-bevestiging" value={confirmation} autoComplete="off" onChange={(e) => setConfirmation(e.target.value)} />
                  <Button type="submit" size="sm" disabled={confirmation !== WRITER_CONFIRMATION || writer.isPending}>Werkbonnen wordt de tikklok</Button>
                </form>}
          </section>
          <section className="space-y-2" aria-labelledby="stap-pin">
            <h3 id="stap-pin" className="font-bold">2. Controleert de PIN-tikklok het recht?</h3>
            <p role="status">Nu: <strong>{s.kiosk_enforced ? "ja" : "nee, de PIN-tikklok werkt zoals altijd"}</strong>.</p>
            {!s.kiosk_enforced && s.undecided > 0 && <p role="alert" className="text-destructive">Voor {s.undecided} bestaande {s.undecided === 1 ? "tikker" : "tikkers"} is nog niets beslist. Leg eerst per persoon vast of die mag tikken; zo verliest niemand ongemerkt toegang.</p>}
            <Button type="button" size="sm" variant={s.kiosk_enforced ? "outline" : "default"} disabled={kiosk.isPending || (!s.kiosk_enforced && s.undecided > 0)} onClick={() => kiosk.mutate(!s.kiosk_enforced)}>{s.kiosk_enforced ? "Controle uitzetten" : "Controle aanzetten"}</Button>
          </section>
          <History employeeId={null} />
        </div>
      </DialogContent>
    </Dialog>
  </>;
}
