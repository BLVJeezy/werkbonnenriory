import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { daysBetween, dayShort, type ClockEntry } from "@/lib/tikklok/clock-checks";
import { endDayOf, endsNextDay, formOf, spanText, type TimeChange } from "@/lib/tikklok/clock-edit";
import { getTimeEntryChanges, previewTimeEntryChange, saveTimeEntryChange } from "@/lib/tikklok/clock-edit.functions";
import { refreshHours } from "@/lib/tikklok/hours-queries";
import { addDays, brusselsDay } from "@/lib/tikklok/overtime-rules";
import { FoldChoice } from "./fold-choice";

type Person = { id: string; name: string };
export type TimeEntryTask =
  | { action: "add"; day: string }
  | { action: "change"; entry: ClockEntry; suggestEnd?: boolean }
  | { action: "delete"; entry: ClockEntry };
const REASONS = ["Vergeten in te tikken", "Vergeten uit te tikken", "Verkeerd uur getikt"];
const TITLE = { add: "Vergeten te tikken: uren toevoegen", change: "Registratie verbeteren", delete: "Registratie verwijderen" } as const;
const DONE = { add: "Uren toegevoegd", change: "Registratie verbeterd", delete: "Registratie verwijderd" } as const;

function initial(task: TimeEntryTask): ReturnType<typeof formOf> {
  if (task.action === "add") return { day: task.day, start: "", end: "", nextDay: undefined, startFold: undefined, endFold: undefined };
  const form = formOf(task.entry), now = Date.now();
  // Live uittikken stelt het huidige uur voor, maar nooit voor een registratie van langer dan een dag geleden.
  return task.action === "change" && task.suggestEnd && !task.entry.clock_out && now - Date.parse(task.entry.clock_in) < 86_400_000
    ? { ...formOf({ ...task.entry, clock_out: new Date(now).toISOString() }) } : form;
}

/** Uren toevoegen, verbeteren of verwijderen met reden. Toont eerst wat er met dag, week, maand en saldo gebeurt. */
export function TimeEntryDialog({ task, person, people = [], onClose, onSaved }: { task: TimeEntryTask; person: Person | null; people?: Person[]; onClose: () => void; onSaved?: (day: string, person: Person) => void }) {
  const qc = useQueryClient();
  const preview = useServerFn(previewTimeEntryChange), save = useServerFn(saveTimeEntryChange);
  const [form, setForm] = useState(() => initial(task));
  const [who, setWho] = useState<Person | null>(person);
  const [reason, setReason] = useState("");
  const [agreed, setAgreed] = useState("");
  const change = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const old = task.action === "add" ? null : task.entry;
  const open = task.action === "change" && !form.end;
  const ready = !!who && (task.action === "delete" || (!!form.day && !!form.start && (!!form.end || open)));
  const entry = old && { id: old.id, clockIn: old.clock_in, clockOut: old.clock_out };
  const wanted: TimeChange | null = !ready || !who ? null
    : task.action === "add" ? { action: "add", employeeId: who.id, ...form }
    : task.action === "delete" ? { action: "delete", employeeId: who.id, entry: entry! }
    : { action: "change", employeeId: who.id, entry: entry!, ...form, end: form.end || null };
  const key = JSON.stringify(wanted);
  const effect = useQuery({ queryKey: ["tikklok:timePreview", key], queryFn: () => preview({ data: wanted! }), enabled: !!wanted, retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: false });
  const shown = effect.data, needs = !!shown?.confirm.length;
  const saveM = useMutation({
    mutationFn: () => { if (!wanted) throw new Error("Vul dag en uren in"); return save({ data: { change: wanted, reason, confirmed: needs && agreed === key } }); },
    onSuccess: () => { toast.success(DONE[task.action]); refreshHours(qc); if (who) onSaved?.(task.action === "add" ? form.day : brusselsDay(task.entry.clock_in), who); onClose(); },
    onError: (e) => { toast.error(e instanceof Error ? e.message : "Bewaren mislukt"); refreshHours(qc); void effect.refetch(); },
  });
  const nextDay = form.start && form.end ? form.nextDay ?? endsNextDay(form.start, form.end) : false;
  const endDay = form.day && form.start && form.end ? endDayOf(form) : "";
  const blocked = !shown || !!shown.blocker || effect.isFetching || reason.trim().length < 3 || (needs && agreed !== key);
  return (
    <Dialog open onOpenChange={(o) => !o && !saveM.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{TITLE[task.action]}{person ? ` — ${person.name}` : ""}</DialogTitle>
          <DialogDescription>{old ? `Nu geregistreerd: ${spanText(old.clock_in, old.clock_out)}.` : "Alleen tijd die echt gewerkt is."} Uren zijn in Belgische tijd.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!blocked) saveM.mutate(); }}>
          {!person && (
            <div><Label htmlFor="uren-persoon">Personeelslid</Label>
              <Select value={who?.id ?? ""} onValueChange={(id) => setWho(people.find((p) => p.id === id) ?? null)}>
                <SelectTrigger id="uren-persoon"><SelectValue placeholder="Kies een personeelslid" /></SelectTrigger>
                <SelectContent>{people.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
              </Select></div>
          )}
          {task.action !== "delete" && <>
            <div><Label htmlFor="verbeter-dag">Dag</Label><Input id="verbeter-dag" type="date" required max={brusselsDay(Date.now())} value={form.day} onChange={(e) => change({ day: e.target.value, startFold: undefined, endFold: undefined })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0"><Label htmlFor="verbeter-start">Start</Label><Input id="verbeter-start" type="time" required value={form.start} onChange={(e) => change({ start: e.target.value, startFold: undefined, nextDay: undefined })} /></div>
              <div className="min-w-0"><Label htmlFor="verbeter-einde">Einde</Label><Input id="verbeter-einde" type="time" required={!old} value={form.end} onChange={(e) => change({ end: e.target.value, endFold: undefined, nextDay: undefined })} />{old && <p className="mt-1 text-xs text-muted-foreground">Leeg laten = nog bezig</p>}</div>
            </div>
            {form.start && form.end && <label className="flex items-center gap-2 text-sm"><Checkbox checked={nextDay} onCheckedChange={(v) => change({ nextDay: v === true, endFold: undefined })} />Einde valt op de volgende dag{nextDay && form.day ? ` (${dayShort(addDays(form.day, 1))})` : ""}</label>}
            <FoldChoice label="Start" day={form.day} time={form.start} value={form.startFold} onChange={(startFold) => change({ startFold })} />
            <FoldChoice label="Einde" day={endDay} time={form.end} value={form.endFold} onChange={(endFold) => change({ endFold })} />
          </>}
          <div>
            <Label htmlFor="verbeter-reden">Reden (verplicht)</Label>
            <Input id="verbeter-reden" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
            {task.action !== "delete" && <div className="mt-2 flex flex-wrap gap-2">{REASONS.map((r) => <Button key={r} type="button" size="sm" variant="outline" onClick={() => setReason(r)}>{r}</Button>)}</div>}
          </div>
          <div aria-live="polite" aria-busy={effect.isFetching} className="space-y-3 text-sm">
            {effect.isError && <p role="alert" className="text-destructive">De gevolgen konden niet worden nagekeken. Er is niets gewijzigd. <button type="button" className="underline" onClick={() => effect.refetch()}>Opnieuw proberen</button></p>}
            {wanted && effect.isPending && <p className="text-muted-foreground">Gevolgen nakijken…</p>}
            {shown?.blocker && <p role="alert" className="flex gap-2 rounded-md border border-destructive p-3"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />{shown.blocker}</p>}
            {!!shown?.figures.length && (
              <table className="w-full" data-testid="gevolgen">
                <caption className="pb-1 text-left font-semibold">Dit verandert er</caption>
                <thead><tr className="text-left text-xs text-muted-foreground"><th scope="col" className="font-normal"> </th><th scope="col" className="pr-2 text-right font-normal">Nu</th><th scope="col" className="text-right font-normal">Na bewaren</th></tr></thead>
                <tbody>{shown.figures.map((f) => <tr key={f.label} className="border-t align-top"><th scope="row" className="py-1 pr-2 text-left font-normal">{f.label}</th><td className="py-1 pr-2 text-right tabular-nums">{f.before}</td><td className={`py-1 text-right tabular-nums ${f.before === f.after ? "" : "font-bold"}`}>{f.after}</td></tr>)}</tbody>
              </table>
            )}
            {shown?.notes.map((n) => <p key={n} className="text-muted-foreground">{n}</p>)}
            {needs && (
              <div className="space-y-2 rounded-md border border-warning bg-warning/15 p-3">
                {shown?.confirm.map((c) => <p key={c}>{c}</p>)}
                <label className="flex items-start gap-2 font-semibold"><Checkbox className="mt-0.5" checked={agreed === key} onCheckedChange={(v) => setAgreed(v === true ? key : "")} />Ik heb dit gelezen en wil de uren toch aanpassen</label>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saveM.isPending} onClick={onClose}>Annuleren</Button>
            <Button type="submit" variant={task.action === "delete" ? "destructive" : "default"} disabled={blocked || saveM.isPending}>{saveM.isPending ? "Bewaren…" : task.action === "delete" ? "Verwijderen" : task.action === "add" ? "Uren toevoegen" : "Opslaan"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Bewerken en verwijderen van één registratie. */
export function EntryActions({ entry, person, onTask }: { entry: ClockEntry; person: Person; onTask?: (task: TimeEntryTask) => void }) {
  const [task, setTask] = useState<TimeEntryTask | null>(null);
  const start = onTask ?? setTask;
  return (
    <div className="flex justify-end gap-1">
      <Button type="button" variant="ghost" size="icon" aria-label="Bewerken" onClick={() => start({ action: "change", entry })}><Pencil className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon" aria-label="Verwijderen" onClick={() => start({ action: "delete", entry })}><Trash2 className="size-4 text-destructive" /></Button>
      {task && <TimeEntryDialog task={task} person={person} onClose={() => setTask(null)} />}
    </div>
  );
}

const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const touches = (day: string, from: string, to: string | null) => daysBetween(brusselsDay(from), brusselsDay(to ? Date.parse(to) - 1 : from)).includes(day);

/** Alle registraties van één dag in het maandrooster, met verbeteren, toevoegen en het logboek. */
function DayDialog({ day, person, entries, onClose }: { day: string; person: Person; entries: ClockEntry[]; onClose: () => void }) {
  const load = useServerFn(getTimeEntryChanges);
  const [task, setTask] = useState<TimeEntryTask | null>(null);
  const log = useQuery({ queryKey: ["tikklok:timeChanges", person.id], queryFn: () => load({ data: { employeeId: person.id } }) });
  const mine = entries.filter((e) => touches(day, e.clock_in, e.clock_out)).sort((a, b) => a.clock_in.localeCompare(b.clock_in));
  const rows = (log.data ?? []).filter((r) => [r.before, r.after].some((s) => s && touches(day, s.clockIn, s.clockOut)));
  if (task) return <TimeEntryDialog task={task} person={person} onClose={() => setTask(null)} />;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle className="pr-6">Uren van {longDay(day)}</DialogTitle><DialogDescription>{person.name}. Elke aanpassing komt met reden in het logboek.</DialogDescription></DialogHeader>
        {mine.length ? (
          <ul className="divide-y" aria-label="Registraties van deze dag">{mine.map((e) => <li key={e.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-1 text-sm"><span className="tabular-nums">{spanText(e.clock_in, e.clock_out)}</span><EntryActions entry={e} person={person} onTask={setTask} /></li>)}</ul>
        ) : <p className="text-sm text-muted-foreground">Geen registraties op deze dag.</p>}
        <Button type="button" onClick={() => setTask({ action: "add", day })}><Plus className="mr-1 size-4" aria-hidden />Uren toevoegen</Button>
        <section aria-label="Logboek" className="border-t pt-3 text-sm">
          <h3 className="font-semibold">Logboek</h3>
          {log.isError ? <p role="alert" className="text-destructive">Het logboek kon niet worden geladen.</p> : log.isPending ? <p className="text-muted-foreground">Laden…</p> : !rows.length ? <p className="text-muted-foreground">Nog niets aangepast.</p> : (
            <ul className="divide-y">{rows.map((r) => (
              <li key={r.id} className="py-2">
                <p>{r.before ? spanText(r.before.clockIn, r.before.clockOut) : "Niet geregistreerd"} → <strong>{r.after ? spanText(r.after.clockIn, r.after.clockOut) : "verwijderd"}</strong></p>
                <p className="break-words text-muted-foreground">{r.reason} · {r.actor}, {new Date(r.at).toLocaleString("nl-BE", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Brussels" })}</p>
              </li>
            ))}</ul>
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

/** Potloodje per dag in het maandrooster. Geeft `dayAction` voor de kalender en het venster dat erbij hoort. */
export function useDayEditing(person: Person, entries: ClockEntry[]): { dayAction: (day: { date: string; timing: string }) => ReactNode; dialog: ReactNode } {
  const [day, setDay] = useState<string | null>(null);
  return {
    dayAction: (d) => d.timing === "future" ? null : (
      <Button type="button" variant="ghost" size="icon" className="no-print size-7 shrink-0" aria-label={`Uren aanpassen op ${dayShort(d.date)}`} title="Uren aanpassen of toevoegen" onClick={() => setDay(d.date)}><Pencil className="size-3.5" aria-hidden /></Button>
    ),
    dialog: day && <DayDialog key={day} day={day} person={person} entries={entries} onClose={() => setDay(null)} />,
  };
}
