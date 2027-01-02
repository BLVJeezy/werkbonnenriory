import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, Banknote, Check, Plus, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { refreshHours } from "@/lib/tikklok/hours-queries";
import { warningLine } from "@/lib/tikklok/month-report";
import { weekLedger } from "@/lib/tikklok/overtime-weeks";
import { addOvertimeAdjustment, deleteOvertimeAdjustment, getAdminOvertime, getOvertimeShortfalls, listEmployees, recoverOvertime, saveOvertimeWeekNote, resetOvertimeAsPaid } from "@/lib/tikklok/admin.functions";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const formatDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString("nl-BE");
const formatMinutes = (minutes: number) => {
  const sign = minutes < 0 ? "−" : "";
  const abs = Math.abs(minutes);
  return `${sign}${Math.floor(abs / 60)}u ${String(abs % 60).padStart(2, "0")}m`;
};
const hoursInput = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100).replace(".", ",");

export function OvertimeAdminPanel() {
  const qc = useQueryClient();
  const list = useServerFn(listEmployees);
  const getOvertime = useServerFn(getAdminOvertime);
  const addAdjustment = useServerFn(addOvertimeAdjustment);
  const removeAdjustment = useServerFn(deleteOvertimeAdjustment);
  const resetOvertime = useServerFn(resetOvertimeAsPaid);
  const getShortfalls = useServerFn(getOvertimeShortfalls);
  const saveNote = useServerFn(saveOvertimeWeekNote);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const shortfallsQ = useQuery({ queryKey: ["tikklok:overtimeShortfalls"], queryFn: () => getShortfalls() });
  const noteM = useMutation({
    mutationFn: (input: { employeeId: string; weekStart: string; note: string }) => saveNote({ data: input }),
    onSuccess: () => { toast.success("Verklaring opgeslagen"); refreshHours(qc); },
    onError: (error: any) => toast.error(error?.message ?? "Opslaan mislukt"),
  });
  const recover = useServerFn(recoverOvertime);
  const [recoverOpen, setRecoverOpen] = useState(false);
  const [recoverHours, setRecoverHours] = useState("");
  const [recoverNote, setRecoverNote] = useState("");
  const recoverM = useMutation({
    mutationFn: (input: { employeeId: string; hours: string; note: string; effectiveOn?: string; shortfallWeek?: string }) => recover({ data: input }),
    onSuccess: (result) => {
      toast.success(`${formatMinutes(result.minutes)} teruggenomen`);
      setRecoverOpen(false); setRecoverHours(""); setRecoverNote("");
      refreshHours(qc);
    },
    onError: (error: any) => toast.error(error?.message ?? "Terugnemen mislukt"),
  });
  const shortfalls = shortfallsQ.data?.rows ?? [];
  const weekLogReady = shortfallsQ.data?.ready ?? true;
  const unexplained = shortfalls.filter((item) => !item.note);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetHours, setResetHours] = useState("");
  const [password, setPassword] = useState("");
  const [employeeId, setEmployeeId] = useState("");
  const [weekHours, setWeekHours] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});

  const employeesQ = useQuery({ queryKey: ["tikklok:employees", "overtime"], queryFn: () => list() });
  useEffect(() => {
    if (!employeeId && employeesQ.data?.[0]) setEmployeeId(employeesQ.data[0].id);
  }, [employeeId, employeesQ.data]);
  const overtimeQ = useQuery({
    queryKey: ["tikklok:adminOvertime", employeeId],
    queryFn: () => getOvertime({ data: { employeeId } }),
    enabled: Boolean(employeeId),
  });

  const saveM = useMutation({
    mutationFn: (input: { sourceWeek: string; adjustmentType: "recovered" | "paid" | "extra" }) => addAdjustment({ data: {
      employeeId,
      sourceWeek: input.sourceWeek,
      adjustmentType: input.adjustmentType,
      hours: weekHours[input.sourceWeek] ?? "",
      note: notes[input.sourceWeek] ?? "",
    } }),
    onSuccess: (_data, input) => {
      toast.success(input.adjustmentType === "paid" ? "Overuren als uitbetaald gemarkeerd" : input.adjustmentType === "extra" ? "Uren eenmalig toegevoegd" : "Overuren als teruggenomen gemarkeerd");
      setWeekHours((current) => ({ ...current, [input.sourceWeek]: "" }));
      setNotes((current) => ({ ...current, [input.sourceWeek]: "" }));
      refreshHours(qc);
    },
    onError: (error: any) => toast.error(error?.message ?? "Verwerken mislukt"),
  });

  const resetM = useMutation({
    mutationFn: () => resetOvertime({ data: { employeeId, password, hours: resetHours.trim() } }),
    onSuccess: (result) => {
      toast.success(result.remainingBalance > 0 ? `${formatMinutes(result.minutes)} als uitbetaald geregistreerd · nog open: ${formatMinutes(result.remainingBalance)}` : `Saldo gereset: ${formatMinutes(result.minutes)} als uitbetaald geregistreerd`);
      setResetOpen(false);
      setPassword("");
      setResetHours("");
      refreshHours(qc);
    },
    onError: (error: any) => toast.error(error?.message ?? "Resetten mislukt"),
  });

  const [openings, setOpenings] = useState<Record<string, string>>({});
  const openingM = useMutation({
    mutationFn: (input: { week: string; minutes: number }) => addAdjustment({ data: { employeeId, sourceWeek: input.week, adjustmentType: "extra", hours: input.minutes / 60, note: `Beginsaldo: ${(openings[input.week] ?? "").trim()}` } }),
    onSuccess: (_data, input) => { toast.success("Beginsaldo geboekt"); setOpenings((current) => ({ ...current, [input.week]: "" })); refreshHours(qc); },
    onError: (error: any) => toast.error(error?.message ?? "Beginsaldo boeken mislukt"),
  });

  const removeM = useMutation({
    mutationFn: (id: string) => removeAdjustment({ data: { id } }),
    onSuccess: () => {
      toast.success("Registratie verwijderd");
      refreshHours(qc);
    },
    onError: (error: any) => toast.error(error?.message ?? "Verwijderen mislukt"),
  });

  const data = overtimeQ.data;
  // Spread everything already handled (recovered + paid) over the oldest weeks
  // first, so the per-week "open" column always adds up to the balance.
  const weekRows = weekLedger(data?.overtime.weeks ?? [], data?.overtime.calculationMode ?? "weekly", data?.overtime.recoveredMinutes ?? 0, (data?.overtime.paidMinutes ?? 0) - (data?.overtime.missingMinutes ?? 0));
  const openRows = weekRows.filter((row) => row.open > 0).reverse();
  const positiveWeeks = openRows.map((row) => row.week).filter((week) => !week.isCurrentWeek);
  const suspect = data?.overtime.suspect ?? [];
  // Een ontbrekend beginsaldo krijgt een eigen kaart met de boeking erbij.
  const toFix = suspect.filter((w) => w.code !== "opening-balance");
  const openByWeek = new Map(openRows.map((row) => [row.week.weekStart, row.open]));

  return <div className="space-y-6">
    <div>
      <h2 className="text-xl font-semibold">Overuren verwerken</h2>
      <p className="text-sm text-muted-foreground">Markeer per afgesloten week alle of een deel van de uren als teruggenomen of uitbetaald.</p>
    </div>

    <Card className={`p-4 ${unexplained.length > 0 ? "border-destructive" : ""}`}>
      <div className="flex items-center gap-2">
        {unexplained.length > 0 ? <AlertTriangle className="h-5 w-5 shrink-0 text-destructive" /> : <Check className="h-5 w-5 shrink-0 text-primary" />}
        <h3 className="font-semibold">{unexplained.length > 0 ? `${unexplained.length} ${unexplained.length === 1 ? "week" : "weken"} met te weinig uren` : "Geen weken met onverklaard tekort"}</h3>
      </div>
      {!weekLogReady && <p role="status" className="mt-1 text-xs font-medium text-destructive">Het weeklogboek is nog niet geactiveerd in de database: verklaringen en "Tekort van saldo aftrekken" kunnen nog niet bewaard worden.</p>}
      <p className="mt-1 text-xs text-muted-foreground">Per week berekend. Een tekort trekt niets af van het saldo; noteer wat er gebeurd is (bv. rijles, verlof). Wil je het wel aftrekken, boek het dan als teruggenomen.</p>
      {unexplained.length > 0 && <div className="mt-3 divide-y border-y">{unexplained.map((item) => {
        const key = `${item.employeeId}|${item.weekStart}`;
        const draft = noteDrafts[key] ?? item.note ?? "";
        return <div key={key} className="grid gap-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] md:items-center">
          <button type="button" className="min-w-0 text-left" onClick={() => { setEmployeeId(item.employeeId); setOpenings({}); }}>
            <p className={`font-medium ${item.note ? "" : "text-destructive"}`}>{item.employeeName} · week van {formatDate(item.weekStart)}</p>
            <p className="text-xs text-muted-foreground">{formatMinutes(item.workedMinutes)} gewerkt van {formatMinutes(item.expectedMinutes)} · tekort {formatMinutes(item.deficitMinutes)}</p>
          </button>
          <Input aria-label={`Verklaring ${item.employeeName} ${item.weekStart}`} placeholder="Wat is er gebeurd?" value={draft} onChange={(event) => setNoteDrafts((current) => ({ ...current, [key]: event.target.value }))} />
          <Button size="sm" variant={item.note ? "outline" : "default"} disabled={noteM.isPending || draft === (item.note ?? "")} onClick={() => noteM.mutate({ employeeId: item.employeeId, weekStart: item.weekStart, note: draft })}>Opslaan</Button>
          <Button size="sm" variant="outline" className="md:col-start-3" disabled={recoverM.isPending} onClick={() => recoverM.mutate({ employeeId: item.employeeId, hours: hoursInput(item.deficitMinutes), note: draft || `Tekort week van ${formatDate(item.weekStart)}`, effectiveOn: item.weekStart, shortfallWeek: item.weekStart })}><RotateCcw className="mr-1 h-4 w-4" /> Tekort van saldo aftrekken</Button>
        </div>;
      })}</div>}
      {shortfalls.length > unexplained.length && <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">Logboek verwerkte tekortweken ({shortfalls.length - unexplained.length})</summary>
        <div className="mt-2 divide-y border-y">{shortfalls.filter((item) => item.note).map((item) => <div key={`${item.employeeId}|${item.weekStart}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-2">
          <div className="min-w-0"><p className="text-sm font-medium">{item.employeeName} · week van {formatDate(item.weekStart)} · tekort {formatMinutes(item.deficitMinutes)}</p><p className="text-xs text-muted-foreground">{item.note}</p></div>
          <Button size="sm" variant="ghost" disabled={noteM.isPending} onClick={() => noteM.mutate({ employeeId: item.employeeId, weekStart: item.weekStart, note: "" })}>Heropenen</Button>
        </div>)}</div>
      </details>}
    </Card>

    <div className="max-w-sm space-y-2">
      <Label>Medewerker</Label>
      <Select value={employeeId} onValueChange={(id) => { setEmployeeId(id); setOpenings({}); }}>
        <SelectTrigger><SelectValue placeholder="Kies een medewerker" /></SelectTrigger>
        <SelectContent>{(employeesQ.data ?? []).map((employee) => <SelectItem key={employee.id} value={employee.id}>{employee.name}</SelectItem>)}</SelectContent>
      </Select>
    </div>

    {overtimeQ.isLoading ? <p className="text-sm text-muted-foreground">Overuren laden…</p> : data && <>
      <Card className="p-4">
        <p className="text-xs uppercase text-muted-foreground">Openstaand saldo</p>
        <p className="font-mono text-3xl font-semibold text-primary">{formatMinutes(data.overtime.balanceMinutes)}</p>
        <p className="mt-2 font-mono text-sm text-muted-foreground">{formatMinutes(data.overtime.overtimeMinutes)} opgebouwd − {formatMinutes(data.overtime.recoveredMinutes)} teruggenomen − {formatMinutes(data.overtime.paidMinutes)} uitbetaald{data.overtime.missingMinutes > 0 && ` + ${formatMinutes(data.overtime.missingMinutes)} zonder aantoonbare opbouw, niet afgetrokken`}</p>
      </Card>
      {toFix.length > 0 && <Card role="alert" className="border-destructive p-4">
        <h3 className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-5 w-5 shrink-0 text-destructive" />Eerst na te kijken</h3>
        <p className="mt-1 text-sm text-muted-foreground">Terugnemen en uitbetalen kan pas wanneer dit in orde is. Dubbele tijd telt één keer in het saldo; registraties verbeter je bij Rapporten, het rooster in het dossier. Er is niets automatisch aangepast.</p>
        <ul className="mt-2 space-y-1 text-sm">{toFix.map((w) => <li key={w.id}>{warningLine(w)}</li>)}</ul>
      </Card>}
      {data.overtime.missing.map((gap) => <Card key={gap.weekStart} role="alert" className="border-destructive p-4">
        <h3 className="font-semibold">Beginsaldo nodig: {formatMinutes(gap.minutes)} in de week van {formatDate(gap.weekStart)}</h3>
        <p className="mt-1 text-sm text-muted-foreground">Deze uren zijn afgeboekt, maar de opbouw staat niet in de registraties. Boek ze alleen als beginsaldo wanneer je dat kunt staven. Je naam, de datum en de verantwoording blijven in de historiek staan. Het openstaande saldo verandert hierdoor niet. Terugnemen en uitbetalen kan daarna weer.</p>
        <div className="mt-3 grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0 space-y-2"><Label htmlFor={`opening-${gap.weekStart}`}>Waarop steunt dit beginsaldo?</Label><Input id={`opening-${gap.weekStart}`} placeholder="bv. afrekening sociaal secretariaat van maart" value={openings[gap.weekStart] ?? ""} onChange={(event) => setOpenings((current) => ({ ...current, [gap.weekStart]: event.target.value }))} /></div>
          <Button disabled={openingM.isPending || !(openings[gap.weekStart] ?? "").trim()} onClick={() => openingM.mutate({ week: gap.weekStart, minutes: gap.minutes })}>Beginsaldo boeken</Button>
        </div>
      </Card>)}
      {data.overtime.olderMinutes > 0 && <p className="text-sm text-muted-foreground">{formatMinutes(data.overtime.olderMinutes)} van dit saldo komt uit weken vóór {formatDate(data.overtime.windowStart)}. Die overuren vielen vroeger na 26 weken weg, terwijl afboekingen bleven tellen. Nu telt alles vanaf de startdatum in het dossier.</p>}
      <section className="space-y-2">
        <h3 className="font-semibold">Overzicht per week</h3>
        <p className="text-xs text-muted-foreground">Teruggenomen en uitbetaalde uren worden eerst van de oudste weken afgeboekt. Weken met minder uren trekken niets af.</p>
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/40 text-left text-xs uppercase text-muted-foreground"><tr><th className="p-2">Week</th><th className="p-2 text-right">Gewerkt</th><th className="p-2 text-right">Te werken</th><th className="p-2 text-right">Overuren</th><th className="p-2 text-right">Verrekend</th><th className="p-2 text-right">Open</th></tr></thead>
            <tbody>{[...weekRows].reverse().map(({ week, earned, handled, open }) => <tr key={week.weekStart} className="border-t">
              <td className="p-2">{formatDate(week.weekStart)}{week.isCurrentWeek ? " (deze week)" : ""}</td>
              <td className="p-2 text-right font-mono">{week.registeredWorkdays ? formatMinutes(week.workedMinutes) : "—"}</td>
              <td className="p-2 text-right font-mono">{week.registeredWorkdays ? formatMinutes(week.expectedMinutes) : "—"}{week.coveredMinutes > 0 && <span className="block font-sans text-xs text-muted-foreground">{formatMinutes(week.coveredMinutes)} verlof</span>}{week.undetermined && <span className="block font-sans text-xs font-semibold">{week.isCurrentWeek ? "loopt nog" : "na te kijken"}</span>}</td>
              <td className="p-2 text-right font-mono">{earned > 0 ? formatMinutes(earned) : "—"}</td>
              <td className="p-2 text-right font-mono text-muted-foreground">{handled > 0 ? formatMinutes(handled) : "—"}</td>
              <td className={`p-2 text-right font-mono ${open > 0 ? "font-semibold text-primary" : "text-muted-foreground"}`}>{open > 0 ? formatMinutes(open) : "0"}</td>
            </tr>)}</tbody>
            <tfoot><tr className="border-t font-semibold"><td className="p-2" colSpan={3}>Totaal</td><td className="p-2 text-right font-mono">{formatMinutes(data.overtime.overtimeMinutes)}</td><td className="p-2 text-right font-mono">{formatMinutes(data.overtime.recoveredMinutes + data.overtime.paidMinutes - data.overtime.missingMinutes)}</td><td className="p-2 text-right font-mono text-primary">{formatMinutes(data.overtime.balanceMinutes)}</td></tr></tfoot>
          </table>
        </div>
      </section>
      <div className="hidden">
        <Card className="p-4"><p className="text-xs uppercase text-muted-foreground">Openstaand</p><p className="font-mono text-xl font-semibold">{formatMinutes(data.overtime.balanceMinutes)}</p></Card>
        <Card className="p-4"><p className="text-xs uppercase text-muted-foreground">Opgebouwd</p><p className="font-mono text-xl">{formatMinutes(data.overtime.overtimeMinutes)}</p></Card>
        <Card className="p-4"><p className="text-xs uppercase text-muted-foreground">Teruggenomen</p><p className="font-mono text-xl">{formatMinutes(data.overtime.recoveredMinutes)}</p></Card>
        <Card className="p-4"><p className="text-xs uppercase text-muted-foreground">Uitbetaald</p><p className="font-mono text-xl">{formatMinutes(data.overtime.paidMinutes)}</p></Card>
      </div>
      <div className="flex flex-wrap gap-2"><Button onClick={() => { setRecoverHours(""); setRecoverNote(""); setRecoverOpen(true); }} disabled={data.overtime.balanceMinutes <= 0 || suspect.length > 0}><RotateCcw className="mr-1 h-4 w-4" /> Overuren terugnemen</Button><Button variant="destructive" onClick={() => { setPassword(""); setResetHours(""); setResetOpen(true); }} disabled={data.overtime.balanceMinutes <= 0 || suspect.length > 0}><Banknote className="mr-1 h-4 w-4" /> Uitbetaling registreren</Button></div>
      <Dialog open={recoverOpen} onOpenChange={setRecoverOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Overuren terugnemen</DialogTitle>
            <DialogDescription>Geef in hoeveel uren de medewerker heeft teruggenomen (bv. 2,5). Leeg laten neemt het volledige saldo ({formatMinutes(data.overtime.balanceMinutes)}). Ze gaan eerst van de oudste weken af.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); recoverM.mutate({ employeeId, hours: recoverHours.trim(), note: recoverNote }); }}>
            <div className="space-y-2"><Label htmlFor="recover-hours">Aantal uren</Label><Input id="recover-hours" inputMode="decimal" placeholder={hoursInput(data.overtime.balanceMinutes)} value={recoverHours} onChange={(event) => setRecoverHours(event.target.value)} /></div>
            <div className="space-y-2"><Label htmlFor="recover-note">Reden</Label><Input id="recover-note" placeholder="bv. vrije namiddag 12/12" value={recoverNote} onChange={(event) => setRecoverNote(event.target.value)} /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setRecoverOpen(false)}>Annuleren</Button><Button type="submit" disabled={recoverM.isPending}>{recoverM.isPending ? "Bezig…" : "Terugnemen"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Overuren als uitbetaald registreren</DialogTitle>
            <DialogDescription>Geef aan hoeveel uren zijn uitbetaald — leeg laten of "Alles" kiest voor het volledige openstaande saldo ({formatMinutes(data.overtime.balanceMinutes)}), dan komt het saldo op 0. Bevestig met je adminwachtwoord.</DialogDescription>
          </DialogHeader>
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); resetM.mutate(); }}>
            <div className="space-y-2">
              <div className="flex items-center justify-between"><Label htmlFor="reset-hours">Aantal uitbetaalde uren</Label><Button type="button" size="sm" variant="ghost" onClick={() => setResetHours(hoursInput(data.overtime.balanceMinutes))}>Alles ({hoursInput(data.overtime.balanceMinutes)})</Button></div>
              <Input id="reset-hours" inputMode="decimal" placeholder={hoursInput(data.overtime.balanceMinutes)} value={resetHours} onChange={(event) => setResetHours(event.target.value)} />
            </div>
            <div className="space-y-2"><Label htmlFor="reset-password">Wachtwoord</Label><Input id="reset-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => setResetOpen(false)}>Annuleren</Button><Button type="submit" variant="destructive" disabled={!password || resetM.isPending}>{resetM.isPending ? "Bezig…" : "Registreren"}</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <section className="space-y-3">
        <h3 className="font-semibold">Openstaande weken verwerken</h3>
        {positiveWeeks.length === 0 ? <p className="text-sm text-muted-foreground">Geen afgesloten weken met openstaande overuren.</p> : positiveWeeks.map((week) => {
          const availableMinutes = openByWeek.get(week.weekStart) ?? 0;
          return <Card key={week.weekStart} className="p-4">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div><p className="font-medium">Week van {formatDate(week.weekStart)}</p><p className="text-sm text-muted-foreground">Opgebouwd {formatMinutes(week.surplusMinutes)}{week.deficitMinutes > 0 ? ` · tekort ${formatMinutes(week.deficitMinutes)} (niet verrekend)` : ""}{week.extraMinutes > 0 ? ` · extra ${formatMinutes(week.extraMinutes)}` : ""} · teruggenomen {formatMinutes(week.recoveredMinutes)} · uitbetaald {formatMinutes(week.paidMinutes)}</p></div>
            <p className="font-mono font-semibold text-primary">Open {formatMinutes(availableMinutes)}</p>
          </div>
          <div className="grid items-end gap-3 md:grid-cols-[160px_1fr_auto_auto]">
            <div className="space-y-2"><Label htmlFor={`hours-${week.weekStart}`}>Aantal uren</Label><Input id={`hours-${week.weekStart}`} inputMode="decimal" placeholder={hoursInput(availableMinutes)} value={weekHours[week.weekStart] ?? ""} onChange={(event) => setWeekHours((current) => ({ ...current, [week.weekStart]: event.target.value }))} /></div>
            <div className="space-y-2"><Label htmlFor={`note-${week.weekStart}`}>Notitie</Label><Input id={`note-${week.weekStart}`} placeholder="Optionele notitie" value={notes[week.weekStart] ?? ""} onChange={(event) => setNotes((current) => ({ ...current, [week.weekStart]: event.target.value }))} /></div>
            <Button variant="outline" onClick={() => { setWeekHours((current) => ({ ...current, [week.weekStart]: hoursInput(availableMinutes) })); }} disabled={saveM.isPending || availableMinutes <= 0 || suspect.length > 0}>Alles</Button>
            <div className="flex flex-wrap gap-2"><Button onClick={() => saveM.mutate({ sourceWeek: week.weekStart, adjustmentType: "recovered" })} disabled={saveM.isPending || availableMinutes <= 0 || suspect.length > 0}><RotateCcw className="mr-1 h-4 w-4" /> Teruggenomen</Button><Button onClick={() => saveM.mutate({ sourceWeek: week.weekStart, adjustmentType: "paid" })} disabled={saveM.isPending || availableMinutes <= 0 || suspect.length > 0}><Banknote className="mr-1 h-4 w-4" /> Uitbetaald</Button><Button variant="outline" onClick={() => saveM.mutate({ sourceWeek: week.weekStart, adjustmentType: "extra" })} disabled={saveM.isPending}><Plus className="mr-1 h-4 w-4" /> Extra</Button></div>
          </div>
        </Card>;})}
      </section>

      <section className="space-y-3">
        <h3 className="font-semibold">Historiek</h3>
        {data.adjustments.length === 0 ? <p className="text-sm text-muted-foreground">Nog geen overuren verwerkt.</p> : <div className="divide-y border-y">{data.adjustments.map((item) => <div key={item.id} className="flex items-center justify-between gap-4 py-3">
          <div><p className="font-medium">{item.adjustment_type === "paid" ? "Uitbetaald" : item.adjustment_type === "extra" ? "Eenmalig toegevoegd" : "Teruggenomen"} · {formatMinutes(item.minutes)}</p><p className="text-xs text-muted-foreground">Week van {formatDate(item.source_week)} · verwerkt op {formatDate(item.effective_on)}{item.note ? ` · ${item.note}` : ""}</p></div>
          {!item.leave_request_id && <Button size="icon" variant="ghost" aria-label="Registratie verwijderen" onClick={() => removeM.mutate(item.id)} disabled={removeM.isPending}><Trash2 className="h-4 w-4" /></Button>}
        </div>)}</div>}
      </section>
    </>}
  </div>;
}