import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  PLANNING_LOCK_LABEL,
  PLANNING_NOT_ALLOWED,
  brusselsDay,
  hhmm,
  planningWindow,
  shiftDay,
  shortDay,
  slotLabel,
  taskPlace,
  type PlanningCrew,
  type PlanningPatch,
  type PlanningTask,
} from "@/lib/role-grants";
import { getPlanningBoard, moveTaskInPlanning } from "@/lib/role-grants.functions";
import { requestedOn } from "@/lib/requested-on";
import { usePlanningUntil } from "@/lib/use-role";
import { PortalNotice, PortalShell, errorText } from "./shared";

const boardKey = (from: string) => ["employee-portal", "planning", from] as const;
const dayTitle = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

/** Temporary planning for an employee: look at the planning and move existing tasks. Nothing else. */
export function PlanningBoard() {
  const qc = useQueryClient();
  const until = usePlanningUntil();
  const load = useServerFn(getPlanningBoard);
  const today = brusselsDay();
  const [start, setStart] = useState(today);
  const [moving, setMoving] = useState<PlanningTask | null>(null);
  const window = planningWindow(start);
  const board = useQuery({ queryKey: boardKey(start), queryFn: () => load({ data: window }), refetchInterval: 30_000, retry: false });

  // The server decides on every request; when it says the role is gone, the menu follows.
  const denied = board.isError && errorText(board.error, "") === PLANNING_NOT_ALLOWED;
  const intro = until
    ? `Je mag tijdelijk plannen tot en met ${shortDay(until)} (die dag inbegrepen). Je verplaatst bestaande taken; nieuwe taken maakt alleen de beheerder aan.`
    : undefined;

  if (board.isPending) return <PortalShell title="Planning" back intro={intro}><PortalNotice kind="loading" /></PortalShell>;
  if (board.isError) {
    return (
      <PortalShell title="Planning" back>
        <p role="alert" className="rounded-lg border bg-card p-4 text-sm">{denied ? PLANNING_NOT_ALLOWED : errorText(board.error, "De planning kon niet geladen worden.")}</p>
      </PortalShell>
    );
  }

  const { crews, tasks } = board.data;
  const crewById = new Map(crews.map((c) => [c.id, c]));
  const unplanned = tasks.filter((t) => !t.scheduled_date);
  const days = Array.from({ length: 14 }, (_, i) => shiftDay(start, i));

  return (
    <PortalShell title="Planning" back intro={intro}>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={start <= today} onClick={() => setStart(shiftDay(start, -7) < today ? today : shiftDay(start, -7))}>← Vroeger</Button>
        <p className="min-w-0 truncate text-center text-sm font-bold">{shortDay(window.from)} – {shortDay(window.to)}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => setStart(shiftDay(start, 7))}>Later →</Button>
      </div>

      <DaySection title="Nog in te plannen" empty="Geen taken zonder dag." tasks={unplanned} crewById={crewById} onMove={setMoving} />
      {days.map((day) => (
        <DaySection key={day} title={day === today ? `Vandaag — ${dayTitle(day)}` : dayTitle(day)} tasks={tasks.filter((t) => t.scheduled_date === day)} crewById={crewById} onMove={setMoving} />
      ))}

      {moving && <MoveDialog key={moving.id} task={moving} crews={crews} today={today} onClose={() => setMoving(null)}
        onDone={() => { setMoving(null); qc.invalidateQueries({ queryKey: ["employee-portal", "planning"] }); }}
        onDenied={() => { setMoving(null); qc.invalidateQueries({ queryKey: ["my_role"] }); qc.invalidateQueries({ queryKey: ["employee-portal", "planning"] }); }} />}
    </PortalShell>
  );
}

function DaySection({ title, empty, tasks, crewById, onMove }: { title: string; empty?: string; tasks: PlanningTask[]; crewById: Map<string, PlanningCrew>; onMove: (t: PlanningTask) => void }) {
  if (tasks.length === 0 && !empty) return null;
  return (
    <section className="space-y-2" aria-label={title}>
      <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">{title} <span className="font-mono">({tasks.length})</span></h2>
      {tasks.length === 0 && <p className="rounded-lg border bg-card p-3 text-sm text-muted-foreground">{empty}</p>}
      <ul className="space-y-2">
        {tasks.map((t) => {
          const crew = t.technician_id ? crewById.get(t.technician_id) : null;
          const slot = slotLabel(t.scheduled_from, t.scheduled_until);
          const place = taskPlace(t);
          return (
            <li key={t.id} className="space-y-2 rounded-lg border bg-card p-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                <div className="min-w-0">
                  <p className="break-words font-bold">{t.customer_name}{t.urgent && <span className="ml-2 rounded bg-destructive px-1.5 py-0.5 text-xs font-bold uppercase text-destructive-foreground">Dringend</span>}{t.first_customer && <span className="ml-2 rounded bg-primary px-1.5 py-0.5 text-xs font-bold uppercase text-primary-foreground">Eerste klant</span>}</p>
                  {place && <p className="break-words text-sm text-muted-foreground">{place}</p>}
                  <p className="text-xs text-muted-foreground">{requestedOn(t)}</p>
                </div>
                <p className="shrink-0 text-right text-sm">
                  <span className="font-semibold">{crew?.name ?? (t.technician_id ? "Andere ploeg" : "Geen ploeg")}</span>
                  {slot && <><br /><span className="font-mono text-xs">{slot}</span></>}
                </p>
              </div>
              {t.description && <p className="whitespace-pre-wrap break-words text-sm">{t.description}</p>}
              {t.lock_reason
                ? <p className="text-xs text-muted-foreground">{PLANNING_LOCK_LABEL[t.lock_reason]}</p>
                : <Button type="button" size="sm" variant="outline" className="w-full sm:w-auto" onClick={() => onMove(t)} aria-label={`Verplaatsen: ${t.customer_name}`}>Verplaatsen</Button>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function MoveDialog({ task, crews, today, onClose, onDone, onDenied }: { task: PlanningTask; crews: PlanningCrew[]; today: string; onClose: () => void; onDone: () => void; onDenied: () => void }) {
  const move = useServerFn(moveTaskInPlanning);
  const [date, setDate] = useState(task.scheduled_date ?? "");
  const [crew, setCrew] = useState(task.technician_id ?? "");
  const [from, setFrom] = useState(hhmm(task.scheduled_from));
  const [untilTime, setUntilTime] = useState(hhmm(task.scheduled_until));

  // Only what actually changed is sent; the server accepts nothing but these four fields.
  const patch: PlanningPatch = {};
  if ((date || null) !== task.scheduled_date) patch.scheduled_date = date || null;
  if ((from || null) !== (hhmm(task.scheduled_from) || null)) patch.scheduled_from = from || null;
  if ((untilTime || null) !== (hhmm(task.scheduled_until) || null)) patch.scheduled_until = untilTime || null;
  if (crew && crew !== task.technician_id) patch.technician_id = crew;
  const changed = Object.keys(patch).length > 0;
  const problem =
    patch.scheduled_date && patch.scheduled_date < today ? "Kies vandaag of een latere dag"
    : from && untilTime && untilTime <= from ? "Het einduur moet na het beginuur liggen"
    : null;

  const save = useMutation({
    mutationFn: () => move({ data: { workOrderId: task.id, patch } }),
    onSuccess: () => { toast.success(`${task.customer_name} verplaatst`); onDone(); },
    onError: (e) => {
      const text = errorText(e, "Verplaatsen mislukt. Probeer opnieuw.");
      toast.error(text);
      if (text === PLANNING_NOT_ALLOWED) onDenied();
    },
  });

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{task.customer_name} verplaatsen</DialogTitle>
          <DialogDescription>Je wijzigt alleen de dag, het tijdsvak en de ploeg. De klant krijgt hiervan geen bericht.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (changed && !problem) save.mutate(); }}>
          <div className="space-y-1">
            <Label htmlFor="plan-dag">Dag</Label>
            <Input id="plan-dag" type="date" min={today} value={date} onChange={(e) => setDate(e.target.value)} />
            <p className="text-xs text-muted-foreground">Leeg laten zet de taak terug bij ‘Nog in te plannen’.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="plan-ploeg">Ploeg</Label>
            <select id="plan-ploeg" className="h-10 w-full min-w-0 rounded-md border bg-background px-2 text-sm text-foreground" value={crew} onChange={(e) => setCrew(e.target.value)}>
              {!task.technician_id && <option value="">— Kies een ploeg —</option>}
              {crews.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0 space-y-1"><Label htmlFor="plan-van">Van (optioneel)</Label><Input id="plan-van" type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
            <div className="min-w-0 space-y-1"><Label htmlFor="plan-tot">Tot (optioneel)</Label><Input id="plan-tot" type="time" value={untilTime} onChange={(e) => setUntilTime(e.target.value)} /></div>
          </div>
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={onClose}>Annuleren</Button>
            <Button type="submit" disabled={!changed || !!problem || save.isPending}>{save.isPending ? "Bezig…" : "Opslaan"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
