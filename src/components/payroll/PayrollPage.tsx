import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, FileText, Landmark, ShieldCheck, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { downloadBlob } from "@/lib/file-download";
import { ISSUE_LABEL } from "@/lib/payroll/order-list";
import { PAYSLIP_REASON_LABEL } from "@/lib/payroll/payslip";
import { periodLabel } from "@/lib/payroll/remittance";
import {
  AUDIT_LABEL, BLOCKER_LABEL, CLASSIFICATION_LABEL, KIND_LABEL, LIST_STATUS_LABEL, NOT_PAID_NOTE, PAYROLL_NOT_READY, STATEMENT_NOTE, euroText, typedCents,
  type Classification, type ImportResult, type ListSummary, type PayrollOverview, type PayrollSettingsInput,
} from "@/lib/payroll/payroll";
import {
  acknowledgePayrollIssue, approvePayrollList, classifyPayrollRows, createSepaFile, downloadSepaFile, getPayrollList, getPayrollOriginalUrl, getPayrollOverview,
  linkWorkerNumber, markSepaSubmitted, releaseHeldPayslip, revokeSharedPayslip, savePayrollSetup, uploadPayrollFiles,
} from "@/lib/payroll/payroll.functions";

type Ready = Extract<PayrollOverview, { ready: true }>;
const KEY = ["payroll"] as const;
const err = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const moment = (iso: string) => new Date(iso).toLocaleString("nl-BE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });
const dayText = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("nl-BE", { day: "numeric", month: "long", year: "numeric" });
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels" }).format(new Date());
const reasonText = (reason: string | null) => (reason && (PAYSLIP_REASON_LABEL as Record<string, string>)[reason]) || (reason === "untrusted_source" ? "Uit een mail zonder afzenderbewijs" : reason === "no_text" ? PAYSLIP_REASON_LABEL.no_text : "Na te kijken");

function Card({ title, icon, children, id }: { title: string; icon?: ReactNode; children: ReactNode; id: string }) {
  return <section aria-labelledby={id} className="space-y-3 rounded-lg border bg-card p-4"><h2 id={id} className="flex items-center gap-2 text-base font-bold">{icon}{title}</h2>{children}</section>;
}

export function PayrollPage() {
  const load = useServerFn(getPayrollOverview);
  const overview = useQuery({ queryKey: KEY, queryFn: () => load() });
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-black uppercase tracking-tight">Loonbetalingen</h1>
        <p className="text-sm text-muted-foreground">Opdrachtenlijsten van het sociaal secretariaat, per lijst één SEPA-bestand, en de loonbrieven per medewerker.</p>
        <p role="note" className="rounded-md border border-primary bg-primary/10 p-3 text-sm">{NOT_PAID_NOTE}</p>
      </header>
      {overview.isPending ? <p role="status">Laden…</p>
        : overview.isError ? <p role="alert" className="text-sm text-destructive">{err(overview.error, "Kon niet geladen worden.")}</p>
        : !overview.data.ready ? <p role="alert" className="rounded-md border p-4 text-sm">{PAYROLL_NOT_READY}</p>
        : <Loaded data={overview.data} />}
    </div>
  );
}

function Loaded({ data }: { data: Ready }) {
  const [open, setOpen] = useState<string | null>(null);
  const [sepaFor, setSepaFor] = useState<ListSummary | null>(null);
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  return <>
    <UploadCard onDone={refresh} />
    <Card id="lijsten" title="Opdrachtenlijsten" icon={<FileText className="size-4" aria-hidden />}>
      {data.lists.length === 0 ? <p className="text-sm text-muted-foreground">Nog geen lijsten.</p> : (
        <ul className="space-y-3">{data.lists.map((l) => <ListRow key={l.id} list={l} onOpen={() => setOpen(l.id)} onSepa={() => setSepaFor(l)} onChanged={refresh} />)}</ul>
      )}
    </Card>
    <PayslipCard data={data} onChanged={refresh} />
    <SettingsCard data={data} onChanged={refresh} />
    <Card id="historiek" title="Historiek">
      <details><summary className="cursor-pointer text-sm underline">Laatste {data.audit.length} handelingen tonen</summary>
        <ol className="mt-2 space-y-1 text-sm">{data.audit.map((a) => <li key={a.id}><span className="font-mono text-xs text-muted-foreground">{moment(a.at)}</span> · {AUDIT_LABEL[a.action] ?? a.action}{a.detail && a.action !== "original_opened" ? ` — ${a.detail}` : ""}</li>)}</ol>
      </details>
    </Card>
    {open && <ListDialog listId={open} onClose={() => setOpen(null)} onChanged={refresh} />}
    {sepaFor && <SepaDialog list={sepaFor} payerMasked={data.settings.payer_iban_masked} payerConfirmed={data.settings.payer_confirmed} onClose={() => setSepaFor(null)} onChanged={refresh} />}
  </>;
}

function UploadCard({ onDone }: { onDone: () => void }) {
  const upload = useServerFn(uploadPayrollFiles);
  const input = useRef<HTMLInputElement>(null);
  const [results, setResults] = useState<ImportResult[]>([]);
  const send = useMutation({
    mutationFn: (files: File[]) => { const form = new FormData(); files.forEach((f) => form.append("files", f)); return upload({ data: form }); },
    onSuccess: (res) => { setResults(res.results); if (input.current) input.current.value = ""; },
    onError: (e) => toast.error(err(e, "Opladen mislukt")), onSettled: onDone,
  });
  return (
    <Card id="opladen" title="Bestanden opladen" icon={<Upload className="size-4" aria-hidden />}>
      <p className="text-sm text-muted-foreground">Alleen de PDF-bestanden <strong>Opdrachtenlijst_…</strong> en <strong>Loonbrief_…</strong>. Elk bestand wordt gelezen en ter controle klaargezet; er wordt niets betaald of verstuurd.</p>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div><Label htmlFor="loon-bestanden">Bestanden (PDF)</Label><Input id="loon-bestanden" ref={input} type="file" accept="application/pdf,.pdf" multiple /></div>
        <Button type="button" className="self-end" disabled={send.isPending} onClick={() => { const files = [...(input.current?.files ?? [])]; if (files.length === 0) toast.error("Kies eerst een bestand"); else send.mutate(files); }}>{send.isPending ? "Bezig…" : "Opladen"}</Button>
      </div>
      {results.length > 0 && <ul aria-label="Resultaat van het opladen" className="space-y-1 text-sm">{results.map((r, i) => (
        <li key={`${r.file}-${i}`} className={r.outcome === "refused" || r.outcome === "held" ? "text-destructive" : ""}><span className="break-all font-medium">{r.file}</span>: {r.detail}</li>))}</ul>}
    </Card>
  );
}

function ListRow({ list, onOpen, onSepa, onChanged }: { list: ListSummary; onOpen: () => void; onSepa: () => void; onChanged: () => void }) {
  const originalFn = useServerFn(getPayrollOriginalUrl), againFn = useServerFn(downloadSepaFile), submitFn = useServerFn(markSepaSubmitted);
  const [again, setAgain] = useState<{ xml: string; fileName: string; downloads: number } | null>(null);
  const original = useMutation({ mutationFn: () => originalFn({ data: { id: list.document_id } }), onSuccess: (r) => window.location.assign(r.url), onError: (e) => toast.error(err(e, "Openen mislukt")) });
  const fetchAgain = useMutation({ mutationFn: (fileId: string) => againFn({ data: { fileId, runId: list.run_id, version: list.version } }), onSuccess: (r) => setAgain(r), onError: (e) => toast.error(err(e, "Ophalen mislukt")), onSettled: onChanged });
  const submit = useMutation({ mutationFn: (id: string) => submitFn({ data: { id } }), onSuccess: () => toast.success("Genoteerd als ingediend bij de bank"), onError: (e) => toast.error(err(e, "Noteren mislukt")), onSettled: onChanged });
  const canSepa = list.is_current && list.status === "ready";
  const submitted = list.files.some((f) => f.submitted_at);
  return (
    <li className={`space-y-3 rounded-md border p-3 ${list.status === "superseded" ? "bg-muted/50" : ""}`}>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <div className="min-w-0 space-y-0.5">
          <p className="font-bold">{list.period_month ? `${KIND_LABEL[list.payroll_kind] ?? list.payroll_kind} ${periodLabel(list.period_month)}` : "Periode nog te kiezen"} · versie {list.version}</p>
          <p className="break-words text-sm text-muted-foreground">Uitbetaling {list.run_id ?? "onbekend"} · {list.source === "mail" ? "uit de mailbox" : "zelf opgeladen"} op {moment(list.received_at ?? list.created_at)}</p>
          <p className="text-sm">{list.parsed_count} betalingen · <span className="font-mono">{euroText(list.parsed_total_cents)}</span>
            {list.expected_count !== null && list.expected_total_cents !== null && <span className="text-muted-foreground"> (lijst: {list.expected_count} · {euroText(list.expected_total_cents)})</span>}</p>
        </div>
        <span className={`w-fit rounded-md px-2 py-0.5 text-xs font-bold ${list.status === "ready" ? "bg-primary text-primary-foreground" : list.status === "superseded" ? "bg-muted text-foreground" : "bg-destructive text-destructive-foreground"}`}>{LIST_STATUS_LABEL[list.status]}</span>
      </div>
      {list.status === "review" && list.blockers.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-sm text-destructive">{list.blockers.map((b) => <li key={b}>{BLOCKER_LABEL[b] ?? b}</li>)}</ul>}
      {list.status === "superseded" && <p className="text-sm">Vervangen door een nieuwere versie. Blijft zichtbaar, maar krijgt geen nieuw bestand meer.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={!canSepa} onClick={onSepa}><Landmark className="size-4" />SEPA-bestand aanmaken</Button>
        <Button type="button" size="sm" variant="outline" onClick={onOpen}>{list.status === "review" ? "Nakijken" : "Bekijken"}</Button>
        <Button type="button" size="sm" variant="outline" disabled={original.isPending} onClick={() => original.mutate()}>Origineel openen</Button>
      </div>
      {!canSepa && list.status === "review" && <p className="text-xs text-muted-foreground">Een SEPA-bestand kan pas na het nakijken van deze lijst.</p>}
      {list.files.length > 0 && (
        <div className="space-y-2 border-t pt-2">
          <p className="text-xs font-bold uppercase tracking-wide text-muted-foreground">Aangemaakte bestanden</p>
          <ul className="space-y-2">{list.files.map((f) => (
            <li key={f.id} className="space-y-1 text-sm">
              <p>Uitvoering {dayText(f.execution_date)} · {f.tx_count} betalingen · {euroText(f.total_cents)} · aangemaakt {moment(f.created_at)} · {f.downloads}× gedownload{f.exception_reason ? ` · uitzondering: ${f.exception_reason}` : ""}</p>
              <p className="font-medium">{f.submitted_at ? `Genoteerd als ingediend op ${moment(f.submitted_at)} (dit is geen bewijs van betaling)` : "Nog niet als ingediend genoteerd"}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={fetchAgain.isPending} onClick={() => fetchAgain.mutate(f.id)}>Zelfde bestand opnieuw ophalen</Button>
                {!f.submitted_at && !submitted && <Button type="button" size="sm" variant="outline" disabled={submit.isPending} onClick={() => submit.mutate(f.id)}>Noteren als ingediend bij de bank</Button>}
              </div>
            </li>))}</ul>
          {again && <div role="alert" className="space-y-2 rounded-md border border-destructive p-3 text-sm">
            <p><strong>Let op: dit bestand bestond al</strong> en is nu {again.downloads}× opgehaald. Laad het niet twee keer op bij de bank.</p>
            <Button type="button" size="sm" onClick={() => downloadBlob(new Blob([again.xml], { type: "application/xml" }), again.fileName)}><Download className="size-4" />{again.fileName} downloaden</Button>
          </div>}
        </div>
      )}
    </li>
  );
}

function ListDialog({ listId, onClose, onChanged }: { listId: string; onClose: () => void; onChanged: () => void }) {
  const qc = useQueryClient();
  const load = useServerFn(getPayrollList), classifyFn = useServerFn(classifyPayrollRows), ackFn = useServerFn(acknowledgePayrollIssue), approveFn = useServerFn(approvePayrollList);
  const key = [...KEY, "list", listId];
  const detail = useQuery({ queryKey: key, queryFn: () => load({ data: { id: listId } }) });
  const [period, setPeriod] = useState(""); const [kind, setKind] = useState("loon"); const [count, setCount] = useState(""); const [total, setTotal] = useState("");
  const settle = () => { void qc.invalidateQueries({ queryKey: key }); onChanged(); };
  const classify = useMutation({ mutationFn: (v: { rowIds: string[] | null; classification: Classification }) => classifyFn({ data: { listId, ...v } }), onError: (e) => toast.error(err(e, "Opslaan mislukt")), onSettled: settle });
  const ack = useMutation({ mutationFn: (code: "duplicate_rows" | "correction") => ackFn({ data: { listId, code } }), onError: (e) => toast.error(err(e, "Opslaan mislukt")), onSettled: settle });
  const cents = typedCents(total);
  const approve = useMutation({
    mutationFn: () => approveFn({ data: { listId, periodMonth: period, payrollKind: kind as "loon", count: Number(count), totalCents: cents ?? 0 } }),
    onSuccess: () => toast.success("Lijst nagekeken"), onError: (e) => toast.error(err(e, "Nakijken mislukt")), onSettled: settle,
  });
  const d = detail.data;
  const editable = !!d && d.list.is_current && !d.frozen;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>Opdrachtenlijst {d?.list.run_id ?? ""}{d ? ` · versie ${d.list.version}` : ""}</DialogTitle>
          <DialogDescription>Vergelijk met het origineel. Rekeningen zijn hier afgeschermd; het bestand gebruikt de volledige nummers uit de lijst.</DialogDescription></DialogHeader>
        {detail.isPending ? <p role="status">Laden…</p> : detail.isError || !d ? <p role="alert" className="text-sm text-destructive">{err(detail.error, "Kon niet geladen worden.")}</p> : <div className="space-y-5">
          <p className="text-sm">{d.list.employer} · {d.list.parsed_count} betalingen · <span className="font-mono">{euroText(d.list.parsed_total_cents)}</span></p>
          {d.source_payer_matches === false && <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">De rekening van de opdrachtgever op de lijst is niet de goedgekeurde rekening van Riory. Kijk dit na voor je verder gaat.</p>}
          {d.list.issues.length > 0 && <section aria-label="Opmerkingen" className="space-y-2">
            <h3 className="font-bold">Opmerkingen bij het lezen</h3>
            <ul className="space-y-2 text-sm">{d.list.issues.map((i, n) => { const ackable = i.code === "duplicate_rows" || i.code === "correction"; const done = d.list.acknowledged.includes(i.code); return (
              <li key={`${i.code}-${n}`} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <span className={done ? "" : "text-destructive"}>{ISSUE_LABEL[i.code] ?? i.code}{i.detail ? ` (${i.detail})` : ""}{i.page ? ` · pagina ${i.page}` : ""}{done ? " — aanvaard" : ""}</span>
                {ackable && !done && editable && <Button type="button" size="sm" variant="outline" disabled={ack.isPending} onClick={() => ack.mutate(i.code as "correction")}>Nagekeken en aanvaard</Button>}
                {!ackable && <span className="text-xs text-muted-foreground">Blokkeert: vraag een nieuwe lijst</span>}
              </li>); })}</ul>
          </section>}
          <section aria-label="Betalingen" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold">Betalingen</h3>
              {editable && <Button type="button" size="sm" variant="outline" disabled={classify.isPending} onClick={() => classify.mutate({ rowIds: null, classification: "salary" })}>Alle rijen zijn loon</Button>}</div>
            <ul className="divide-y rounded-md border">{d.rows.map((r) => (
              <li key={r.id} className="grid gap-2 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto]">
                <div className="min-w-0 space-y-0.5">
                  <p className="break-words font-semibold">{r.seq}. {r.beneficiary_name} · <span className="font-mono">{euroText(r.amount_cents)}</span></p>
                  <p className={`font-mono text-xs ${r.iban_valid ? "text-muted-foreground" : "text-destructive"}`}>{r.iban_masked}{r.bic ? ` · ${r.bic}` : ""}{r.iban_valid ? "" : " · ongeldige IBAN"}</p>
                  <p className="break-words text-xs">Op de lijst: <span className="font-mono">{r.remittance_source || "(leeg)"}</span><br />In het bestand: <span className="font-mono">{r.remittance_out}</span>{r.remittance_kind === "structured" ? " (gestructureerde mededeling, ongewijzigd)" : ""}</p>
                </div>
                <div><Label htmlFor={`soort-${r.id}`} className="sr-only">Soort voor rij {r.seq}</Label>
                  <select id={`soort-${r.id}`} className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={r.classification} disabled={!editable || classify.isPending}
                    onChange={(e) => classify.mutate({ rowIds: [r.id], classification: e.target.value as Classification })}>
                    {(Object.keys(CLASSIFICATION_LABEL) as Classification[]).map((c) => <option key={c} value={c}>{CLASSIFICATION_LABEL[c]}</option>)}</select></div>
              </li>))}</ul>
            <p className="text-xs text-muted-foreground">Alleen rijen met soort "Loon" krijgen de looncode en de mededeling "Loon maand jaar". Een bestuurdersvergoeding of andere betaling houdt de tekst van de lijst.</p>
          </section>
          {d.frozen ? <p className="rounded-md border p-3 text-sm">Voor deze lijst bestaat al een bestand; ze kan niet meer wijzigen.</p>
            : !d.list.is_current ? <p className="rounded-md border p-3 text-sm">Deze versie is vervangen.</p>
            : d.list.status === "ready" ? <p role="status" className="rounded-md border border-primary p-3 text-sm">Nagekeken{d.list.period_month ? ` voor ${periodLabel(d.list.period_month)}` : ""}. Je kunt nu een SEPA-bestand aanmaken.</p>
            : <form className="space-y-3 rounded-md border bg-muted/40 p-3" onSubmit={(e) => { e.preventDefault(); approve.mutate(); }}>
                <h3 className="font-bold">Nakijken</h3>
                {d.blockers.length > 0 && <ul className="list-disc pl-5 text-sm text-destructive">{d.blockers.map((b) => <li key={b}>{BLOCKER_LABEL[b] ?? b}</li>)}</ul>}
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><Label htmlFor="loon-periode">Loonperiode (maand)</Label><Input id="loon-periode" type="month" value={period} onChange={(e) => setPeriod(e.target.value)} /></div>
                  <div><Label htmlFor="loon-soort">Soort lijst</Label><select id="loon-soort" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                  <div><Label htmlFor="loon-aantal">Aantal betalingen volgens het origineel</Label><Input id="loon-aantal" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} /></div>
                  <div><Label htmlFor="loon-totaal">Totaal bedrag volgens het origineel</Label><Input id="loon-totaal" inputMode="decimal" placeholder="1.234,56" value={total} onChange={(e) => setTotal(e.target.value)} /></div>
                </div>
                <Button type="submit" disabled={approve.isPending || d.blockers.length > 0 || !/^\d{4}-\d{2}$/.test(period) || !/^\d+$/.test(count) || cents === null}>{approve.isPending ? "Bezig…" : "Lijst is nagekeken"}</Button>
              </form>}
        </div>}
      </DialogContent>
    </Dialog>
  );
}

function SepaDialog({ list, payerMasked, payerConfirmed, onClose, onChanged }: { list: ListSummary; payerMasked: string; payerConfirmed: boolean; onClose: () => void; onChanged: () => void }) {
  const createFn = useServerFn(createSepaFile);
  const [date, setDate] = useState(""); const [last4, setLast4] = useState(""); const [checked, setChecked] = useState(false); const [reason, setReason] = useState("");
  const submitted = list.files.some((f) => f.submitted_at);
  const create = useMutation({
    mutationFn: () => createFn({ data: { listId: list.id, executionDate: date, count: list.parsed_count, totalCents: list.parsed_total_cents, payerLast4: last4, confirmed: true, ...(submitted && reason.trim() ? { exceptionReason: reason.trim() } : {}) } }),
    onError: (e) => toast.error(err(e, "Aanmaken mislukt")), onSettled: onChanged,
  });
  const result = create.data;
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>SEPA-bestand aanmaken</DialogTitle>
          <DialogDescription>Eén bestand voor deze lijst. Het bestand wordt niet naar de bank gestuurd en zegt niets over betaald.</DialogDescription></DialogHeader>
        {result ? <div className="space-y-3 text-sm">
          {result.created
            ? <p role="status" className="rounded-md border border-primary p-3"><strong>Bestand aangemaakt.</strong>{result.otherFiles > 0 ? " Let op: voor deze lijst bestaat ook een eerder bestand met een andere uitvoering. Laad er maar één op." : ""}</p>
            : <p role="alert" className="rounded-md border border-destructive p-3"><strong>Dit bestand bestond al</strong> (aangemaakt op {moment(result.createdAt)}, nu {result.downloads}× opgehaald). Je krijgt exact hetzelfde bestand. Laad het niet twee keer op bij de bank.</p>}
          <Button type="button" onClick={() => downloadBlob(new Blob([result.xml], { type: "application/xml" }), result.fileName)}><Download className="size-4" />{result.fileName} downloaden</Button>
          <p className="text-xs text-muted-foreground">Controlecode van het bestand: <span className="break-all font-mono">{result.sha256.slice(0, 16)}…</span></p>
          <p className="text-muted-foreground">{STATEMENT_NOTE}</p>
        </div> : <form className="space-y-4 text-sm" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-md border p-3">
            <dt className="text-muted-foreground">Lijst</dt><dd>Uitbetaling {list.run_id} · versie {list.version}{list.period_month ? ` · ${periodLabel(list.period_month)}` : ""}</dd>
            <dt className="text-muted-foreground">Betalingen</dt><dd>{list.parsed_count}</dd>
            <dt className="text-muted-foreground">Totaal</dt><dd className="font-mono">{euroText(list.parsed_total_cents)}</dd>
            <dt className="text-muted-foreground">Van rekening</dt><dd className="font-mono">{payerMasked || "niet ingesteld"}</dd>
          </dl>
          {!payerConfirmed && <p role="alert" className="text-destructive">Bevestig eerst de rekening van Riory bij de instellingen onderaan de pagina.</p>}
          <div><Label htmlFor="sepa-datum">Gewenste uitvoeringsdatum</Label><Input id="sepa-datum" type="date" min={today()} value={date} onChange={(e) => setDate(e.target.value)} />
            <p className="mt-1 text-xs text-muted-foreground">Kies zelf de dag. De afdrukdatum op de lijst wordt hiervoor nooit gebruikt.</p></div>
          <div><Label htmlFor="sepa-rekening">Laatste 4 tekens van de rekening van Riory</Label><Input id="sepa-rekening" maxLength={4} autoComplete="off" value={last4} onChange={(e) => setLast4(e.target.value)} /></div>
          {submitted && <div><Label htmlFor="sepa-reden">Er is al een bestand als ingediend genoteerd. Reden voor een nieuw bestand (verplicht)</Label><Input id="sepa-reden" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>}
          <label className="flex items-start gap-2"><Checkbox checked={checked} onCheckedChange={(v) => setChecked(v === true)} className="mt-0.5" /><span>Ik heb datum, rekening, aantal en totaal vergeleken met de opdrachtenlijst.</span></label>
          <p className="text-muted-foreground">{STATEMENT_NOTE}</p>
          <Button type="submit" disabled={create.isPending || !payerConfirmed || !date || last4.trim().length !== 4 || !checked || (submitted && !reason.trim())}>{create.isPending ? "Bezig…" : "Bestand aanmaken"}</Button>
        </form>}
      </DialogContent>
    </Dialog>
  );
}

function PayslipCard({ data, onChanged }: { data: Ready; onChanged: () => void }) {
  const linkFn = useServerFn(linkWorkerNumber), releaseFn = useServerFn(releaseHeldPayslip), revokeFn = useServerFn(revokeSharedPayslip), originalFn = useServerFn(getPayrollOriginalUrl);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const link = useMutation({ mutationFn: (v: { workerNo: string; employeeId: string }) => linkFn({ data: v }), onSuccess: (r) => toast.success(`Gekoppeld; ${r.published} loonbrief(ven) gedeeld`), onError: (e) => toast.error(err(e, "Koppelen mislukt")), onSettled: onChanged });
  const release = useMutation({ mutationFn: (id: string) => releaseFn({ data: { id } }), onSuccess: () => toast.success("Loonbrief gedeeld"), onError: (e) => toast.error(err(e, "Vrijgeven mislukt")), onSettled: onChanged });
  const revoke = useMutation({ mutationFn: (id: string) => revokeFn({ data: { id } }), onSuccess: () => toast.success("Loonbrief ingetrokken"), onError: (e) => toast.error(err(e, "Intrekken mislukt")), onSettled: onChanged });
  const original = useMutation({ mutationFn: (id: string) => originalFn({ data: { id } }), onSuccess: (r) => window.location.assign(r.url), onError: (e) => toast.error(err(e, "Openen mislukt")) });
  const waiting = data.payslips.filter((s) => s.status === "review");
  const shared = data.payslips.filter((s) => s.status === "published" || s.status === "superseded");
  const unknownNumbers = useMemo(() => [...new Set(waiting.filter((s) => s.reason === "unknown_worker").map((s) => s.worker_no))], [waiting]);
  const free = data.employees.filter((e) => !data.crosswalk.some((c) => c.employee_id === e.id));
  return (
    <Card id="loonbrieven" title="Loonbrieven" icon={<ShieldCheck className="size-4" aria-hidden />}>
      <p className="text-sm text-muted-foreground">Een loonbrief wordt alleen gedeeld met de medewerker van wie jij het werknemersnummer hebt bevestigd. Een naam of mailadres koppelt nooit iemand. Dit is een extra kopie: de officiële bezorging en het archief bij het sociaal secretariaat blijven ongewijzigd.</p>
      {unknownNumbers.length > 0 && <section aria-label="Werknemersnummers koppelen" className="space-y-2 rounded-md border border-destructive p-3">
        <h3 className="font-bold">Nog te koppelen werknemersnummers</h3>
        {!data.settings.employer_no && <p role="alert" className="text-sm text-destructive">Vul eerst het werkgeversnummer van Riory in bij de instellingen.</p>}
        <ul className="space-y-2">{unknownNumbers.map((no) => (
          <li key={no} className="grid gap-2 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
            <span className="font-mono text-sm">Nr.Wn. {no}</span>
            <div><Label htmlFor={`koppel-${no}`} className="sr-only">Medewerker voor werknemersnummer {no}</Label>
              <select id={`koppel-${no}`} className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={choice[no] ?? ""} onChange={(e) => setChoice({ ...choice, [no]: e.target.value })}>
                <option value="">Kies de medewerker…</option>{free.map((e) => <option key={e.id} value={e.id}>{e.name}{e.active ? "" : " (niet actief)"}</option>)}</select></div>
            <Button type="button" size="sm" disabled={!choice[no] || link.isPending || !data.settings.employer_no} onClick={() => { const employeeId = choice[no]; if (employeeId) link.mutate({ workerNo: no, employeeId }); }}>Bevestigen</Button>
          </li>))}</ul>
        <p className="text-xs text-muted-foreground">Open het origineel en vergelijk het nummer met het loondossier voor je bevestigt. Een bevestigd nummer kan niet stil naar iemand anders verhuizen.</p>
      </section>}
      {(waiting.length > 0 || data.held.length > 0) && <section aria-label="Vastgehouden" className="space-y-2">
        <h3 className="font-bold">Vastgehouden, met niemand gedeeld</h3>
        <ul className="divide-y rounded-md border text-sm">
          {waiting.map((s) => (
            <li key={s.id} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <span>Nr.Wn. <span className="font-mono">{s.worker_no}</span> · {dayText(s.period_from)} – {dayText(s.period_to)} · {reasonText(s.reason)}</span>
              <span className="flex flex-wrap gap-2">
                <Button type="button" size="sm" variant="outline" disabled={original.isPending} onClick={() => original.mutate(s.document_id)}>Origineel</Button>
                {s.reason === "untrusted_source" && <Button type="button" size="sm" variant="outline" disabled={release.isPending} onClick={() => release.mutate(s.id)}>Nagekeken: delen</Button>}
              </span>
            </li>))}
          {data.held.map((h) => (
            <li key={h.id} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <span className="min-w-0"><span className="break-all font-medium">{h.file_name}</span> · {reasonText(h.reason)}</span>
              <Button type="button" size="sm" variant="outline" disabled={original.isPending} onClick={() => original.mutate(h.id)}>Origineel</Button>
            </li>))}
        </ul>
      </section>}
      <section aria-label="Gedeelde loonbrieven" className="space-y-2">
        <h3 className="font-bold">Gedeeld met medewerkers</h3>
        {shared.length === 0 ? <p className="text-sm text-muted-foreground">Nog geen loonbrieven gedeeld.</p> : (
          <ul className="divide-y rounded-md border text-sm">{shared.map((s) => (
            <li key={s.id} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <span><strong>{s.employee_name}</strong> · {periodLabel(s.period_from)} · versie {s.version} · {s.is_current ? "huidige" : "vervangen door een nieuwere versie"}</span>
              <Button type="button" size="sm" variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate(s.id)}>Intrekken</Button>
            </li>))}</ul>)}
      </section>
    </Card>
  );
}

function SettingsCard({ data, onChanged }: { data: Ready; onChanged: () => void }) {
  const saveFn = useServerFn(savePayrollSetup);
  const s = data.settings;
  const [employerNo, setEmployerNo] = useState(s.employer_no); const [payerName, setPayerName] = useState(s.payer_name); const [iban, setIban] = useState(""); const [bic, setBic] = useState(s.payer_bic ?? "");
  const [confirm, setConfirm] = useState(false); const [sender, setSender] = useState(s.approved_senders.join(", ")); const [reference, setReference] = useState(s.customer_reference);
  const save = useMutation({ mutationFn: (v: PayrollSettingsInput) => saveFn({ data: v }), onSuccess: () => { toast.success("Bewaard"); setIban(""); setConfirm(false); }, onError: (e) => toast.error(err(e, "Bewaren mislukt")), onSettled: onChanged });
  return (
    <Card id="instellingen" title="Instellingen">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ employer_no: employerNo, payer_name: payerName, payer_bic: bic, ...(iban.trim() ? { payer_iban: iban, payer_confirmed: confirm } : {}) }); }}>
        <h3 className="font-bold">Riory als betaler</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="set-wg">Werkgeversnummer bij het sociaal secretariaat (Nr.Wg.)</Label><Input id="set-wg" value={employerNo} onChange={(e) => setEmployerNo(e.target.value)} /></div>
          <div><Label htmlFor="set-naam">Naam van de rekeninghouder</Label><Input id="set-naam" maxLength={70} value={payerName} onChange={(e) => setPayerName(e.target.value)} /></div>
          <div><Label htmlFor="set-iban">Rekening van Riory {s.payer_iban_masked ? `(nu ${s.payer_iban_masked}${s.payer_confirmed ? ", bevestigd" : ", niet bevestigd"})` : "(nog niet ingesteld)"}</Label><Input id="set-iban" autoComplete="off" placeholder="Alleen invullen om te wijzigen" value={iban} onChange={(e) => setIban(e.target.value)} /></div>
          <div><Label htmlFor="set-bic">BIC (optioneel)</Label><Input id="set-bic" maxLength={11} value={bic} onChange={(e) => setBic(e.target.value)} /></div>
        </div>
        {iban.trim() && <label className="flex items-start gap-2 text-sm"><Checkbox checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} className="mt-0.5" /><span>Ik bevestig dat dit de rekening van Riory is waarvan lonen betaald mogen worden.</span></label>}
        <Button type="submit" size="sm" disabled={save.isPending || (iban.trim() !== "" && !confirm)}>Bewaren</Button>
      </form>
      <form className="space-y-3 border-t pt-3" onSubmit={(e) => { e.preventDefault(); save.mutate({ approved_senders: sender.split(",").map((x) => x.trim()).filter(Boolean), customer_reference: reference }); }}>
        <h3 className="font-bold">Automatisch ophalen uit {s.mailbox}</h3>
        <p role="status" className="text-sm">Staat <strong>{s.intake_enabled ? "aan" : "uit"}</strong>. {s.last_run_at ? `Laatste keer: ${moment(s.last_run_at)} (${s.last_run_state ?? "onbekend"}).` : "Er is nog niets opgehaald."}</p>
        <p className="rounded-md border p-3 text-sm">Automatisch ophalen is voorbereid maar nog niet verbonden: er is eerst een aparte, alleen-lezen koppeling van de mailbox {s.mailbox} nodig. Tot dan laad je de bestanden hierboven zelf op. Er loopt geen geplande taak.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="set-afzender">Goedgekeurde afzender(s), gescheiden door komma</Label><Input id="set-afzender" value={sender} onChange={(e) => setSender(e.target.value)} /></div>
          <div><Label htmlFor="set-ref">Klantreferentie in het onderwerp</Label><Input id="set-ref" maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} /></div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" variant="outline" disabled={save.isPending}>Afzender en referentie bewaren</Button>
          <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate({ intake_enabled: !s.intake_enabled })}>{s.intake_enabled ? "Ophalen uitzetten" : "Ophalen toestaan"}</Button>
        </div>
      </form>
    </Card>
  );
}
