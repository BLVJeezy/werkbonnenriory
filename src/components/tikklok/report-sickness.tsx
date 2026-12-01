import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { HeartPulse } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { incidentToday } from "@/lib/tikklok/incident-rules";
import { reportMySickness } from "@/lib/tikklok/hr.functions";

export function ReportSicknessButton({ pin, deviceToken, disabled, onDone }: { pin: string; deviceToken: string; disabled: boolean; onDone: () => void }) {
  const report = useServerFn(reportMySickness);
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const openDialog = () => { const t = incidentToday(); setStart(t); setEnd(t); setNote(""); setOpen(true); };
  const submit = async () => {
    setBusy(true);
    try {
      const r = await report({ data: { pin, deviceToken, startsOn: start, endsOn: end, note } });
      toast.success(`Beterschap, ${r.name}! Je ziekmelding is doorgegeven.`);
      setOpen(false); onDone();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Ziekmelding mislukt"); }
    finally { setBusy(false); }
  };
  return <>
    <Button variant="outline" className="mt-2 w-full" onClick={openDialog} disabled={disabled}><HeartPulse className="h-4 w-4 mr-2" /> Ziek melden</Button>
    <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
      <DialogContent>
        <DialogHeader><DialogTitle>Ziek melden</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><Label htmlFor="sick-start">Ziek vanaf</Label><Input id="sick-start" type="date" value={start} onChange={(e) => { setStart(e.target.value); if (end < e.target.value) setEnd(e.target.value); }} /></div>
          <div><Label htmlFor="sick-end">Ziek tot en met</Label><Input id="sick-end" type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></div>
        </div>
        <div><Label htmlFor="sick-note">Opmerking (optioneel, geen medische details)</Label><Textarea id="sick-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <p className="text-xs text-muted-foreground">Een ziektebriefje kun je uploaden via "Mijn dossier & documenten".</p>
        <DialogFooter><Button disabled={busy || !start || !end} onClick={() => void submit()}>{busy ? "Versturen…" : "Ziekmelding versturen"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
