import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ClipboardList, Send } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FoldChoice } from "@/components/tikklok/fold-choice";
import { endDayOf, endsNextDay, formOf, type Fold } from "@/lib/tikklok/clock-edit";
import { getMyHourRequests, getMyOpenEntries, requestMyHours } from "@/lib/tikklok/my-portal.functions";
import { brusselsDay } from "@/lib/tikklok/overtime-rules";
import { StatusBadge } from "./Absence";
import { dateOf, errorText, portalKeys, timeOf } from "./shared";

/** Vergeten uren aanvragen en de beslissing van de beheerder opvolgen. De klok zelf verandert pas na goedkeuring. */
export function HourRequests() {
  const fetchRequests = useServerFn(getMyHourRequests);
  const fetchOpen = useServerFn(getMyOpenEntries);
  const submit = useServerFn(requestMyHours);
  const qc = useQueryClient();
  const [form, setForm] = useState<{ day: string; start: string; end: string; note: string; startFold?: Fold; endFold?: Fold; entryId?: string } | null>(null);
  const [all, setAll] = useState(false);
  const id = useRef("");
  const requests = useQuery({ queryKey: portalKeys.hourRequests, queryFn: () => fetchRequests(), refetchInterval: 30_000 });
  const open = useQuery({ queryKey: portalKeys.openEntries, queryFn: () => fetchOpen(), refetchInterval: 30_000 });
  const start = (first: NonNullable<typeof form>) => { id.current = crypto.randomUUID(); setForm(first); };
  const send = useMutation({
    mutationFn: () => { if (!form) throw new Error("Vul de uren in"); return submit({ data: { id: id.current, ...form } }); },
    onSuccess: (r) => {
      toast.success(r.stored ? "Aanvraag verstuurd. Je uren tellen pas na goedkeuring." : "Deze aanvraag was al ontvangen.");
      if (r.overlaps) toast.info("Op dit moment staat er al een registratie. Je werkgever kijkt na wat klopt.", { duration: 10_000 });
      setForm(null);
    },
    onError: (e) => toast.error(errorText(e, "Aanvraag versturen mislukt")),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ["employee-portal"] }); },
  });
  const change = (patch: Partial<NonNullable<typeof form>>) => setForm((f) => f && { ...f, ...patch });
  const rows = requests.data ?? [];
  return (
    <section aria-labelledby="urenaanvraag-titel" className="space-y-3 rounded-lg border bg-card p-4">
      <h2 id="urenaanvraag-titel" className="flex items-center gap-2 font-bold"><ClipboardList className="size-4 shrink-0" aria-hidden />Vergeten te tikken?</h2>
      <Button type="button" variant="outline" className="h-11 w-full" onClick={() => start({ day: brusselsDay(Date.now()), start: "", end: "", note: "" })}>Uren aanvragen</Button>
      {open.data?.map((e) => {
        const at = formOf({ clock_in: e.clockIn, clock_out: null });
        return <Button key={e.id} type="button" variant="outline" className="h-auto min-h-11 w-full whitespace-normal" onClick={() => start({ day: at.day, start: at.start, end: "", note: "", entryId: e.id, ...(at.startFold ? { startFold: at.startFold } : {}) })}>Vergeten uit te tikken: ingetikt op {dateOf(e.clockIn)} om {timeOf(e.clockIn)}</Button>;
      })}
      {requests.isError ? <p role="alert" className="text-sm text-destructive">Je urenaanvragen konden niet geladen worden.</p> : rows.length > 0 && (
        <ul className="divide-y" aria-label="Mijn urenaanvragen">
          {(all ? rows : rows.slice(0, 5)).map((r) => (
            <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-3 text-sm">
              <span className="min-w-0">
                <span className="block font-semibold">{dateOf(r.clockIn)}</span>
                <span className="block">{timeOf(r.clockIn)} – {timeOf(r.clockOut)}{brusselsDay(r.clockIn) !== brusselsDay(r.clockOut) && " (volgende dag)"}</span>
                {r.note && <span className="block break-words text-muted-foreground">{r.note}</span>}
                {r.reply && <span className="block break-words italic">Reactie: {r.reply}</span>}
              </span>
              <StatusBadge status={r.status} />
            </li>
          ))}
        </ul>
      )}
      {!all && rows.length > 5 && <Button type="button" variant="ghost" size="sm" onClick={() => setAll(true)}>Alle {rows.length} aanvragen tonen</Button>}
      <Dialog open={!!form} onOpenChange={(o) => !o && !send.isPending && setForm(null)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader><DialogTitle>{form?.entryId ? "Einduur aanvragen" : "Uren aanvragen"}</DialogTitle><DialogDescription>{form?.entryId ? `Je tikte in op ${form.day.split("-").reverse().join("/")} om ${form.start}. Vul in wanneer je stopte.` : "Voor gewerkte tijd die niet geregistreerd is."} Je werkgever keurt dit goed voor het in je uren komt.</DialogDescription></DialogHeader>
          {form && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
              {!form.entryId && <div><Label htmlFor="uren-dag">Dag</Label><Input id="uren-dag" type="date" required max={brusselsDay(Date.now())} value={form.day} onChange={(e) => setForm({ day: e.target.value, start: form.start, end: form.end, note: form.note })} /></div>}
              <div className="grid grid-cols-2 gap-3">
                {!form.entryId && <div className="min-w-0"><Label htmlFor="uren-start">Start</Label><Input id="uren-start" type="time" required value={form.start} onChange={(e) => change({ start: e.target.value })} /></div>}
                <div className="min-w-0"><Label htmlFor="uren-einde">Einde</Label><Input id="uren-einde" type="time" required value={form.end} onChange={(e) => change({ end: e.target.value })} /></div>
              </div>
              {form.start && form.end && form.start !== form.end && endsNextDay(form.start, form.end) && <p role="status" className="text-sm">Het einde valt op de volgende dag.</p>}
              {!form.entryId && <FoldChoice label="Start" day={form.day} time={form.start} value={form.startFold} onChange={(startFold) => change({ startFold })} />}
              {form.start && form.end && <FoldChoice label="Einde" day={endDayOf(form)} time={form.end} value={form.endFold} onChange={(endFold) => change({ endFold })} />}
              <div><Label htmlFor="uren-uitleg">Toelichting (optioneel)</Label><Textarea id="uren-uitleg" rows={2} maxLength={500} placeholder="Bijvoorbeeld: vergeten in te tikken" value={form.note} onChange={(e) => change({ note: e.target.value })} /></div>
              <DialogFooter><Button type="submit" className="w-full sm:w-auto" disabled={send.isPending || !form.day || !form.start || !form.end}><Send className="mr-2 size-4" />{send.isPending ? "Versturen…" : "Aanvraag versturen"}</Button></DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
