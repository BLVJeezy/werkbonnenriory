import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { HeartPulse, Send, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { LEAVE_LABEL, LEAVE_STATUS, MAX_SICK_NOTE_BYTES } from "@/lib/tikklok/leave";
import { reportMySickDays, requestMyLeave, uploadMySickNote, withdrawMyLeave } from "@/lib/tikklok/my-portal.functions";
import type { MyRequest } from "@/lib/tikklok/my-portal.server";
import { errorText } from "./shared";

export type Range = { from: string; to: string };
const nl = (day: string) => day.split("-").reverse().join("/");
export const rangeText = ({ from, to }: Range) => (from === to ? nl(from) : `${nl(from)} t/m ${nl(to)}`);

function RangeFields({ id, range, onChange }: { id: string; range: Range; onChange: (range: Range) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
      <div className="min-w-0"><Label htmlFor={`${id}-van`}>Van</Label><Input id={`${id}-van`} type="date" value={range.from} onChange={(e) => onChange({ from: e.target.value, to: range.to < e.target.value ? e.target.value : range.to })} /></div>
      <div className="min-w-0"><Label htmlFor={`${id}-tot`}>Tot en met</Label><Input id={`${id}-tot`} type="date" min={range.from} value={range.to} onChange={(e) => onChange({ ...range, to: e.target.value })} /></div>
    </div>
  );
}

const useRefreshPortal = () => { const qc = useQueryClient(); return () => { void qc.invalidateQueries({ queryKey: ["employee-portal"] }); }; };

export function LeaveDialog({ range, onClose }: { range: Range | null; onClose: () => void }) {
  const submit = useServerFn(requestMyLeave);
  const refresh = useRefreshPortal();
  const [period, setPeriod] = useState<Range>({ from: "", to: "" });
  const [type, setType] = useState("vacation");
  const [hours, setHours] = useState("");
  const [note, setNote] = useState("");
  // Eén kenmerk per geopend formulier: opnieuw versturen na een haperende verbinding maakt geen tweede aanvraag.
  const id = useRef("");
  useEffect(() => { if (range) { setPeriod(range); setType("vacation"); setHours(""); setNote(""); id.current = crypto.randomUUID(); } }, [range]);
  const send = useMutation({
    mutationFn: () => submit({ data: { id: id.current, requestType: type, startsOn: period.from, endsOn: period.to, hours: type === "overtime_recovery" ? hours : null, note } }),
    onSuccess: () => { toast.success("Aanvraag verstuurd. Je werkgever moet ze nog goedkeuren."); onClose(); },
    onError: (e) => toast.error(errorText(e, "Aanvraag versturen mislukt")),
    onSettled: refresh,
  });
  return (
    <Dialog open={!!range} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Verlof aanvragen</DialogTitle><DialogDescription>Je verlof telt pas als je werkgever het goedkeurt.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <RangeFields id="verlof" range={period} onChange={setPeriod} />
          <div>
            <Label htmlFor="verlof-soort">Soort</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="verlof-soort"><SelectValue /></SelectTrigger>
              <SelectContent>{["vacation", "overtime_recovery", "unpaid"].map((t) => <SelectItem key={t} value={t}>{LEAVE_LABEL[t]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {type === "overtime_recovery" && <div><Label htmlFor="verlof-uren">Aantal uren op te nemen</Label><Input id="verlof-uren" inputMode="decimal" placeholder="bv. 7,6" value={hours} onChange={(e) => setHours(e.target.value)} /></div>}
          <div><Label htmlFor="verlof-uitleg">Toelichting (optioneel)</Label><Textarea id="verlof-uitleg" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <DialogFooter><Button type="submit" className="w-full sm:w-auto" disabled={send.isPending || !period.from || !period.to}><Send className="mr-2 size-4" />{send.isPending ? "Versturen…" : "Aanvraag versturen"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export const toBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.onerror = () => reject(new Error("Bestand kon niet worden gelezen"));
  reader.readAsDataURL(file);
});

/** Ziek melden kan meteen; het briefje komt erbij wanneer het er is. Beide horen bij dezelfde ziekteperiode. */
export type SickForm = Range & { mode: "report" | "note" };

export function SickDialog({ form, onClose }: { form: SickForm | null; onClose: () => void }) {
  const upload = useServerFn(uploadMySickNote);
  const report = useServerFn(reportMySickDays);
  const refresh = useRefreshPortal();
  const [period, setPeriod] = useState<Range>({ from: "", to: "" });
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  // Blijft staan tijdens het sluiten, zodat de tekst niet nog even verspringt.
  const [withNote, setWithNote] = useState(false);
  const id = useRef("");
  useEffect(() => { if (form) { setPeriod({ from: form.from, to: form.to }); setFile(null); setNote(""); setWithNote(form.mode === "note"); } }, [form]);
  // Een ander bestand of andere datums is een nieuwe indiening; hetzelfde opnieuw versturen niet.
  useEffect(() => { id.current = crypto.randomUUID(); }, [form, file, period.from, period.to]);
  const send = useMutation({
    mutationFn: async () => {
      const dates = { id: id.current, startsOn: period.from, endsOn: period.to };
      if (!withNote) return report({ data: { ...dates, note } });
      if (!file) throw new Error("Kies eerst een foto of pdf");
      if (file.size > MAX_SICK_NOTE_BYTES) throw new Error("Bestand is groter dan 8 MB");
      return upload({ data: { ...dates, fileName: file.name, contentBase64: await toBase64(file) } });
    },
    onSuccess: (r) => {
      const whole = r.from && (r.from !== period.from || r.to !== period.to) ? ` Je ziekteperiode staat op ${rangeText({ from: r.from, to: r.to })}.` : "";
      if (withNote) {
        if (r.stored) toast.success(`Ziektebriefje ontvangen.${r.status === "approved" ? "" : " Je werkgever verwerkt het nog."}${whole}`);
        else toast.info(`Dit ziektebriefje was al ontvangen.${whole}`);
      } else if (r.stored) toast.success(`Beterschap! Je ziekmelding is ${r.extended ? "aangepast" : "doorgegeven"}.${whole}`);
      else toast.info(`Voor deze dagen was je al ziek gemeld.${whole}`);
      if (r.workedDays.length) toast.info(`Op ${r.workedDays.map(nl).join(", ")} staan ook gewerkte uren. Je werkgever kijkt dit na.`, { duration: 10_000 });
      if (r.paidMonths.length) toast.info(`Het loon van ${r.paidMonths.map((m) => m.split("-").reverse().join("/")).join(", ")} is al betaald en wijzigt niet vanzelf. Je werkgever kijkt dit na.`, { duration: 10_000 });
      onClose();
    },
    onError: (e) => toast.error(errorText(e, withNote ? "Ziektebriefje versturen mislukt" : "Ziekmelding versturen mislukt")),
    onSettled: refresh,
  });
  return (
    <Dialog open={!!form} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{withNote ? "Ziektebriefje doorgeven" : "Ziek melden"}</DialogTitle><DialogDescription>{withNote ? "Vul de dagen van het briefje in, de eerste en laatste dag inbegrepen. Ben je langer ziek dan eerst gemeld, kies dan de nieuwe einddatum." : "Vul je eerste en laatste ziektedag in. Een briefje kun je later toevoegen."} Een reden of diagnose is niet nodig.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <RangeFields id="ziek" range={period} onChange={setPeriod} />
          {withNote ? <>
            <div><Label htmlFor="ziek-bestand">Foto of pdf (maximaal 8 MB)</Label><Input id="ziek-bestand" type="file" accept="image/jpeg,image/png,image/webp,image/heic,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
            <p className="text-xs text-muted-foreground">Alleen jij en de beheerder van je bedrijf kunnen dit bestand openen.</p>
          </> : <div><Label htmlFor="ziek-opmerking">Opmerking (optioneel, geen medische details)</Label><Textarea id="ziek-opmerking" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>}
          <DialogFooter><Button type="submit" className="w-full sm:w-auto" disabled={send.isPending || (withNote && !file) || !period.from || !period.to}>{withNote ? <Upload className="mr-2 size-4" /> : <Send className="mr-2 size-4" />}{send.isPending ? "Versturen…" : withNote ? "Ziektebriefje versturen" : "Ziekmelding versturen"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export const StatusBadge = ({ status, label }: { status: string; label?: string | undefined }) => (
  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${status === "approved" ? "bg-paid text-paid-foreground" : status === "rejected" ? "bg-overdue text-overdue-foreground" : "bg-muted text-foreground"}`}>{label ?? LEAVE_STATUS[status] ?? status}</span>
);

export function RequestList({ requests, only, onSick }: { requests: MyRequest[]; only?: "sick"; onSick: (form: SickForm) => void }) {
  const withdraw = useServerFn(withdrawMyLeave);
  const refresh = useRefreshPortal();
  const cancel = useMutation({ mutationFn: (id: string) => withdraw({ data: { id } }), onSuccess: () => toast.success("Aanvraag ingetrokken"), onError: (e) => toast.error(errorText(e, "Intrekken mislukt")), onSettled: refresh });
  const rows = only ? requests.filter((r) => r.type === only) : requests;
  if (!rows.length) return <p className="text-sm text-muted-foreground">{only ? "Nog geen ziekmeldingen." : "Nog geen aanvragen."}</p>;
  return (
    <ul className="divide-y" aria-label={only ? "Mijn ziekmeldingen" : "Mijn aanvragen"}>
      {rows.map((r) => (
        <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-3 text-sm">
          <span className="min-w-0">
            <span className="flex items-center gap-1.5 font-semibold">{r.type === "sick" && <HeartPulse className="size-4 shrink-0" aria-hidden />}{LEAVE_LABEL[r.type] ?? "Afwezigheid"}{r.hours != null && ` · ${String(r.hours).replace(".", ",")} u`}</span>
            <span className="block">{rangeText({ from: r.startsOn, to: r.endsOn })}</span>
            {r.type === "sick" && <span className="block text-muted-foreground">Gemeld op {new Date(r.createdAt).toLocaleDateString("nl-BE", { timeZone: "Europe/Brussels" })} · {r.files === 0 ? "nog geen briefje" : r.files === 1 ? "briefje ontvangen" : `${r.files} briefjes ontvangen`}</span>}
            {r.reply && <span className="block break-words italic">Reactie: {r.reply}</span>}
          </span>
          <StatusBadge status={r.status} label={r.type === "sick" && r.status === "approved" ? "Geregistreerd" : undefined} />
          {r.type === "sick" && r.status !== "rejected" && <span className="col-span-2 flex flex-wrap gap-2"><Button type="button" variant="outline" size="sm" onClick={() => onSick({ from: r.startsOn, to: r.endsOn, mode: "note" })}>Briefje toevoegen</Button><Button type="button" variant="outline" size="sm" onClick={() => onSick({ from: r.startsOn, to: r.endsOn, mode: "report" })}>Langer ziek</Button></span>}
          {r.status === "pending" && r.type !== "sick" && <Button type="button" variant="outline" size="sm" className="justify-self-start" disabled={cancel.isPending} onClick={() => cancel.mutate(r.id)}>Intrekken</Button>}
        </li>
      ))}
    </ul>
  );
}
