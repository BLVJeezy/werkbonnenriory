import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { PenLine, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SignaturePad } from "@/components/tikklok/signature-pad";
import { contractTypeLabel } from "@/lib/tikklok/contract-types";
import { OWN_DOCUMENT_TYPES } from "@/lib/tikklok/dossier";
import type { DossierContract, DossierProfile, MyDossier, PayCalculation } from "@/lib/tikklok/dossier.server";
import { MAX_SICK_NOTE_BYTES } from "@/lib/tikklok/leave";
import { hoursDecimal, hoursMinutes, monthTitle } from "@/lib/tikklok/month-report";
import { getMyDossier, signMyOwnContract, uploadMyOwnDocument } from "@/lib/tikklok/my-portal.functions";
import { toBase64 } from "./Absence";
import { dateOf, errorText, portalKeys } from "./shared";

export function useMyDossier(enabled: boolean) {
  const load = useServerFn(getMyDossier);
  return useQuery({ queryKey: portalKeys.dossier, queryFn: () => load(), enabled });
}

/** Het deel dat alleen vaste medewerkers hebben. */
export const employeeDossier = (data: MyDossier | undefined): Extract<MyDossier, { kind: "employee" }> | null => (data?.kind === "employee" ? data : null);

export function ProfileCard({ profile }: { profile: DossierProfile | null }) {
  const rows = ([
    ["Functie", profile?.jobTitle], ["Afdeling", profile?.department], ["Contract", profile?.contractType], ["In dienst sinds", profile?.startDate && dateOf(`${profile.startDate}T12:00:00`)],
    ["Uren per week", profile?.weeklyHours != null && String(profile.weeklyHours).replace(".", ",")], ["E-mail", profile?.email], ["Telefoon", profile?.phone],
  ] as [string, string | false | null | undefined][]).filter(([, v]) => v);
  return (
    <section aria-labelledby="gegevens-titel" className="space-y-2">
      <h2 id="gegevens-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Mijn gegevens</h2>
      <div className="rounded-lg border bg-card p-4">
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">Je gegevens zijn nog niet ingevuld.</p> : (
          <dl className="grid gap-3 text-sm min-[420px]:grid-cols-2">{rows.map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words font-semibold">{value}</dd></div>)}</dl>
        )}
        <p className="mt-3 text-xs text-muted-foreground">Klopt er iets niet? Meld het aan je werkgever.</p>
      </div>
    </section>
  );
}

const Signature = ({ src, alt }: { src: string | null; alt: string }) => (src?.startsWith("data:image/") ? <img src={src} alt={alt} className="h-20 max-w-full rounded border bg-signature-paper" /> : null);
export const ContractSignatures = ({ contract }: { contract: DossierContract }) => <div className="flex flex-wrap gap-3"><Signature src={contract.employer_signature_image} alt="Handtekening werkgever" /><Signature src={contract.employee_signature_image} alt="Jouw handtekening" /></div>;

/** Lezen en vrijwillig tekenen; niets gebeurt zonder vinkje, volledige naam én handtekening. */
export function SignContract({ contract }: { contract: DossierContract }) {
  const sign = useServerFn(signMyOwnContract);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const start = () => { setName(""); setAgreed(false); setImage(null); setOpen(true); };
  const send = useMutation({
    mutationFn: () => sign({ data: { id: contract.id, version: contract.updated_at, agreed, fullName: name, signatureImage: image ?? "" } }),
    onSuccess: () => { toast.success("Contract ondertekend"); setOpen(false); },
    onError: (e) => toast.error(errorText(e, "Ondertekenen mislukt")),
    onSettled: () => { void qc.invalidateQueries({ queryKey: portalKeys.dossier }); void qc.invalidateQueries({ queryKey: portalKeys.files }); },
  });
  return <>
    <Button type="button" className="h-11" onClick={start}><PenLine className="size-4" />Lezen en ondertekenen</Button>
    <Dialog open={open} onOpenChange={(o) => !send.isPending && setOpen(o)}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader><DialogTitle>{contractTypeLabel(contract.contract_type)}</DialogTitle><DialogDescription>Lees de volledige tekst. Je hoeft niet meteen te tekenen: sluit dit venster om er later op terug te komen.</DialogDescription></DialogHeader>
        <div tabIndex={0} role="region" aria-label="Contracttekst" className="max-h-[45dvh] overflow-y-auto whitespace-pre-wrap break-words rounded-md border p-4 text-sm leading-relaxed">{contract.body}</div>
        {contract.employer_signed_at && <div className="space-y-1 text-sm"><p>Werkgever: {contract.employer_signed_name} op {dateOf(contract.employer_signed_at)}</p><Signature src={contract.employer_signature_image} alt="Handtekening werkgever" /></div>}
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <div className="flex items-start gap-2"><Checkbox id="contract-akkoord" className="mt-0.5" checked={agreed} onCheckedChange={(v) => setAgreed(v === true)} /><Label htmlFor="contract-akkoord" className="leading-snug">Ik heb het contract volledig gelezen en ga akkoord</Label></div>
          <div><Label htmlFor="contract-naam">Je volledige naam</Label><Input id="contract-naam" autoComplete="name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <SignaturePad onChange={setImage} />
          <DialogFooter className="gap-2"><Button type="button" variant="outline" disabled={send.isPending} onClick={() => setOpen(false)}>Later</Button><Button type="submit" disabled={send.isPending || !agreed || name.trim().length < 3 || !image}>{send.isPending ? "Ondertekenen…" : "Ondertekenen"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}

export function UploadDocument() {
  const upload = useServerFn(uploadMyOwnDocument);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState("drivers_license");
  const [title, setTitle] = useState("");
  const [expires, setExpires] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const id = useRef("");
  useEffect(() => { id.current = crypto.randomUUID(); }, [open, file]);
  const send = useMutation({
    mutationFn: async () => {
      if (!file) throw new Error("Kies eerst een foto of pdf");
      if (file.size > MAX_SICK_NOTE_BYTES) throw new Error("Bestand is groter dan 8 MB");
      return upload({ data: { id: id.current, documentType: type, title: title.trim() || OWN_DOCUMENT_TYPES[type], fileName: file.name, expiresOn: expires || null, contentBase64: await toBase64(file) } });
    },
    onSuccess: () => { toast.success("Document opgeladen"); setOpen(false); },
    onError: (e) => toast.error(errorText(e, "Document opladen mislukt")),
    onSettled: () => { void qc.invalidateQueries({ queryKey: portalKeys.files }); },
  });
  return <>
    <Button type="button" variant="outline" className="h-11 w-full" onClick={() => { setType("drivers_license"); setTitle(""); setExpires(""); setFile(null); setOpen(true); }}><Upload className="size-4" />Document opladen</Button>
    <Dialog open={open} onOpenChange={(o) => !send.isPending && setOpen(o)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Document opladen</DialogTitle><DialogDescription>Alleen jij en de beheerder van je bedrijf kunnen het openen. Een ziektebriefje geef je door bij Ziek in Mijn werk.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <div><Label htmlFor="doc-soort">Soort</Label><Select value={type} onValueChange={setType}><SelectTrigger id="doc-soort"><SelectValue /></SelectTrigger><SelectContent>{Object.entries(OWN_DOCUMENT_TYPES).map(([v, l]) => <SelectItem key={v} value={v}>{l}</SelectItem>)}</SelectContent></Select></div>
          <div><Label htmlFor="doc-titel">Titel (optioneel)</Label><Input id="doc-titel" maxLength={150} placeholder={OWN_DOCUMENT_TYPES[type]} value={title} onChange={(e) => setTitle(e.target.value)} /></div>
          <div><Label htmlFor="doc-geldig">Geldig tot (optioneel)</Label><Input id="doc-geldig" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></div>
          <div><Label htmlFor="doc-bestand">Foto of pdf (maximaal 8 MB)</Label><Input id="doc-bestand" type="file" accept="image/jpeg,image/png,image/webp,image/heic,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></div>
          <DialogFooter><Button type="submit" className="w-full sm:w-auto" disabled={send.isPending || !file}>{send.isPending ? "Opladen…" : "Opladen"}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </>;
}

const euro = (n: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
/** Bewaarde berekeningen van de werkgever; bewust los van de officiële loonbrieven. */
export function PayCalculations({ data }: { data: { disclaimer: string; rows: PayCalculation[] } }) {
  return (
    <section aria-labelledby="berekening-titel" className="space-y-2">
      <h2 id="berekening-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Loonberekeningen</h2>
      {data.rows.length === 0 ? <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Er is nog geen loonberekening beschikbaar.</p> : (
        <ul className="divide-y rounded-lg border bg-card" aria-label="Loonberekeningen">
          {data.rows.map((r) => (
            <li key={r.month}>
              <details>
                <summary className="grid min-h-14 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3 text-sm"><span><span className="block font-semibold first-letter:uppercase">{monthTitle(r.month)}</span><span className="block text-muted-foreground">{r.paid ? "Uitbetaald" : "Voorlopig, nog niet uitbetaald"}</span></span><span className="font-mono font-bold">{euro(r.payable)}</span></summary>
                <dl className="space-y-1.5 border-t p-3 text-sm">
                  {[["Gewerkte uren", `${hoursMinutes(r.workedMinutes)} · ${hoursDecimal(r.workedMinutes)}`], ["Opgespaarde overuren", `${hoursMinutes(r.savedMinutes)} · ${hoursDecimal(r.savedMinutes)}`], ["Bruto", euro(r.gross)], ["RSZ", euro(r.rsz)], ["Bedrijfsvoorheffing", euro(r.tax)], ["Netto", euro(r.net)], ["Voorschotten", euro(r.advances)], ["Uit te betalen", euro(r.payable)]].map(([l, v]) => <div key={l} className="flex flex-wrap justify-between gap-x-3"><dt className="text-muted-foreground">{l}</dt><dd className="ml-auto tabular-nums">{v}</dd></div>)}
                </dl>
              </details>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Dit is een berekening, geen officiële loonbrief.{data.disclaimer && ` ${data.disclaimer}`}</p>
    </section>
  );
}
