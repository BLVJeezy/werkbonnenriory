import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, CircleAlert, Download, FileLock2, FileUp, History, ListChecks, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CUTOVER_CATEGORY_ORDER, EXCLUDE_REASON_MIN, EXCLUDE_WORDS, EXPORT_FORMAT, HELD_LABEL, sha256Hex, type CutoverReport, type ShownDifference, type ExportProof, type FileCheck, type ReviewDigests, type ReviewInput } from "@/lib/tikklok/cutover-plan";
import { applyCutoverCategory, excludeCutoverEntries, getCutoverState, reconcileCutoverCategory, rollbackCutoverRun, runCutoverDryRun, stageCutoverDocument } from "@/lib/tikklok/cutover.functions";
import { deliverFile } from "@/lib/tikklok/file-download";

const ROLLBACK_WORDS = "OVERNAME TERUGDRAAIEN";
const LABEL: Record<string, string> = {
  tk_employees: "Medewerkers", tk_company_settings: "Firmagegevens", tk_payroll_settings: "Looninstellingen", tk_calendar_settings: "Agenda-instellingen",
  tk_time_entries: "Klokregistraties", tk_employee_profiles: "Personeelsfiches", tk_employee_absences: "Afwezigheden", tk_employee_documents: "Documenten",
  tk_employee_notes: "Notities", tk_payroll_profiles: "Loonprofielen", tk_payroll_runs: "Loonberekeningen", tk_leave_requests: "Verlofaanvragen",
  tk_employee_messages: "Berichten", tk_employee_message_reads: "Gelezen berichten", tk_employment_contracts: "Contracten", tk_overtime_adjustments: "Overurenboekingen",
  tk_overtime_week_notes: "Weeknotities", tk_employee_hours_history: "Urenhistoriek", tk_calendar_events: "Agenda", tk_calendar_notification_reads: "Gelezen meldingen",
  tk_employee_incidents: "Vaststellingen", tk_time_entry_requests: "Correctieverzoeken", tk_approved_devices: "Toestellen", tk_birthday_email_jobs: "Verjaardagsmails",
  tk_monthly_report_jobs: "Maandrapporten", tk_user_roles: "Logins oude tikklok", tk_source_user_roles: "Logins oude tikklok",
};
const label = (table: string | null) => (table ? LABEL[table] ?? table : "—");
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", dateStyle: "short", timeStyle: "short" }) : "—");
const hm = (minutes: number) => `${Math.floor(minutes / 60)} u ${String(minutes % 60).padStart(2, "0")}`;
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "De bewerking is mislukt. Er is niets gewijzigd.");
const emptyDecisions = (): ReviewInput => ({ reviews: [], users: {}, targetOnly: [], clockReview: null, exclusions: [], authors: {} });
/** Oorspronkelijk tijdstip, onvertaald in UTC, met daarnaast de Belgische tijd. */
const utc = (iso: string | null) => (iso ? `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC` : "nog open");
const shown = (value: string | null | undefined) => (!value ? "(leeg)" : value.length > 400 ? `${value.slice(0, 400)}…` : value);
/** Gewone namen voor de velden die een beheerder het vaakst moet vergelijken; de rest toont de veldnaam. */
const FIELD: Record<string, string> = {
  name: "Naam", active: "Actief", clock_in: "Ingetikt (UTC)", clock_out: "Uitgetikt (UTC)", phone: "Telefoon", email: "E-mail", street_address: "Straat en nummer", postal_code: "Postcode", city: "Plaats", iban: "Rekeningnummer",
  national_number: "Rijksregisternummer", weekly_hours: "Uren per week", daily_schedule: "Uurrooster", job_title: "Functie", job_tasks: "Taken", hourly_wage: "Uurloon", monthly_wage: "Maandloon", barema: "Barema", status: "Status", gross: "Bruto", net: "Netto",
  worked_minutes: "Gewerkte minuten", body: "Tekst", starts_on: "Begindatum", ends_on: "Einddatum", notes: "Notities", note: "Opmerking", updated_at: "Laatst gewijzigd", created_at: "Aangemaakt", created_by: "Ingevoerd door", title: "Titel",
};
const VERDICT = { candidate: "over te nemen", overlap: "overlapt: blijft achter", open: "nog open: blijft achter", blocked: "blijft achter" } as const;
const FILE_STATE: Record<FileCheck, string> = { ok: "staat klaar en klopt", missing: "ontbreekt nog", mismatch: "er staat een ander bestand op dit pad", unverified: "geen vingerafdruk in de export" };
const bytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} kB` : `${n} bytes`);

function Check({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 py-1.5 text-sm">
      {ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-label="In orde" /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-label="Nog niet in orde" />}
      <span className="min-w-0">{children}</span>
    </li>
  );
}

type DocumentRow = { id: string; employee_id: string; path: string; sha256: string | null; size: number; mime: string; state: FileCheck; in_target: boolean };
type DryRun = { runId: string; sourceHash: string; planHash: string; proof: ExportProof; report: CutoverReport; documents: DocumentRow[]; digests: ReviewDigests; clockHashes: Record<string, { hash: string; paid: boolean }>; expired: string[]; differingRows: ShownDifference[] };
type FileResult = { name: string; ok: boolean; text: string };

export function CutoverPanel() {
  const qc = useQueryClient();
  const stateFn = useServerFn(getCutoverState);
  const dryRunFn = useServerFn(runCutoverDryRun);
  const applyFn = useServerFn(applyCutoverCategory);
  const rollbackFn = useServerFn(rollbackCutoverRun);
  const stageFn = useServerFn(stageCutoverDocument);
  const reconcileFn = useServerFn(reconcileCutoverCategory);
  const excludeFn = useServerFn(excludeCutoverEntries);
  const state = useQuery({ queryKey: ["tikklok:cutover"], queryFn: () => stateFn() });
  const fileRef = useRef<HTMLInputElement>(null);
  const [exportData, setExportData] = useState<Record<string, unknown> | null>(null);
  const [fileName, setFileName] = useState("");
  const [sourceConfirmed, setSourceConfirmed] = useState(false);
  const [fileResults, setFileResults] = useState<FileResult[]>([]);
  const [decisions, setDecisions] = useState<ReviewInput>(emptyDecisions);
  const [result, setResult] = useState<DryRun | null>(null);
  const [stale, setStale] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [rollbackRun, setRollbackRun] = useState<string | null>(null);
  const [words, setWords] = useState("");
  const [excludeWords, setExcludeWords] = useState("");
  const [authorPick, setAuthorPick] = useState<Record<string, string>>({});
  const refresh = () => qc.invalidateQueries({ queryKey: ["tikklok:cutover"] });

  const dryRun = useMutation({
    mutationFn: () => {
      if (!exportData) throw new Error("Kies eerst het exportbestand van de oude tikklok");
      return dryRunFn({ data: { export: exportData, decisions, sourceConfirmed: isEnvelope && sourceConfirmed } });
    },
    onSuccess: (data) => { setResult(data as DryRun); setStale(false); setFileResults([]); toast.success("Proefrun klaar. Er is niets overgenomen."); },
    onError: (e) => toast.error(message(e)),
    onSettled: refresh,
  });
  const apply = useMutation({
    mutationFn: (category: string) => {
      if (!exportData || !result) throw new Error("Doe eerst een proefrun");
      return applyFn({ data: { export: exportData, decisions, planHash: result.planHash, category } });
    },
    onSuccess: (data, category) => {
      toast.success(data.already ? `${label(category)} was al overgenomen: er is niets extra geschreven.` : `${label(category)}: ${data.written} rijen overgenomen.`);
      setConfirming(null); setStale(true);
    },
    onError: (e) => toast.error(message(e)),
    onSettled: refresh,
  });
  const rollback = useMutation({
    mutationFn: (runId: string) => rollbackFn({ data: { runId, confirmation: words } }),
    onSuccess: (data) => { toast.success(data.already ? "Deze overname was al teruggedraaid." : `${data.deleted} rijen teruggedraaid.`); setRollbackRun(null); setWords(""); setStale(true); },
    onError: (e) => toast.error(message(e)),
    onSettled: refresh,
  });

  // Originele bestanden: de browser rekent de vingerafdruk uit en koppelt elk bestand aan exact één document uit de export.
  // Wat niet past wordt niet verstuurd; de server rekent alles opnieuw na vóór er iets bewaard wordt.
  const stage = useMutation({
    mutationFn: async (files: File[]) => {
      if (!result) throw new Error("Doe eerst een proefrun");
      const out: FileResult[] = [];
      const used = new Set<string>();
      for (const file of files) {
        if (file.size === 0 || file.size > 20 * 1024 * 1024) { out.push({ name: file.name, ok: false, text: "leeg of groter dan 20 MB: niet opgeladen" }); continue; }
        const hash = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
        const doc = result.documents.find((d) => d.sha256 === hash && d.size === file.size && !used.has(d.id));
        if (!doc) { out.push({ name: file.name, ok: false, text: "hoort bij geen enkel document uit de export (andere inhoud of grootte): niet opgeladen" }); continue; }
        used.add(doc.id);
        try {
          const form = new FormData();
          form.set("runId", result.runId); form.set("documentId", doc.id); form.set("file", file);
          const done = await stageFn({ data: form });
          out.push({ name: file.name, ok: true, text: done.state === "already" ? `stond al klaar op ${doc.path}` : `klaargezet op ${doc.path}` });
        } catch (e) { out.push({ name: file.name, ok: false, text: message(e) }); }
      }
      return out;
    },
    onSuccess: (out) => { setFileResults(out); if (out.some((r) => r.ok)) setStale(true); },
    onError: (e) => toast.error(message(e)),
    onSettled: refresh,
  });
  const reconcile = useMutation({
    mutationFn: (category: string) => {
      if (!exportData || !result) throw new Error("Doe eerst een proefrun");
      return reconcileFn({ data: { export: exportData, decisions, planHash: result.planHash, category } });
    },
    onSuccess: (data, category) => { toast.success(`${label(category)}: ${data.written} ${data.written === 1 ? "rij" : "rijen"} aangepast.`); setConfirming(null); setStale(true); },
    onError: (e) => toast.error(message(e)),
    onSettled: refresh,
  });
  const exclude = useMutation({
    mutationFn: () => {
      if (!exportData || !result) throw new Error("Doe eerst een proefrun");
      return excludeFn({ data: { export: exportData, decisions, planHash: result.planHash, confirmation: excludeWords } });
    },
    onSuccess: (data) => { toast.success(`${data.written} ${data.written === 1 ? "registratie" : "registraties"} uitgesloten. De originele gegevens staan in het logboek.`); setExcludeWords(""); setDecisions((d) => ({ ...d, exclusions: [] })); setStale(true); },
    onError: (e) => toast.error(message(e)),
    onSettled: refresh,
  });

  async function pickFile(file: File | undefined) {
    setResult(null); setExportData(null); setFileName(""); setDecisions(emptyDecisions()); setAuthorPick({}); setExcludeWords(""); setSourceConfirmed(false); setFileResults([]);
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) { toast.error("Het exportbestand is groter dan 25 MB"); return; }
    try {
      const parsed: unknown = JSON.parse(await file.text());
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("vorm");
      setExportData(parsed as Record<string, unknown>); setFileName(file.name);
    } catch { toast.error("Dit bestand is geen leesbare export (JSON) van de oude tikklok"); }
  }
  const changeDecision = (next: ReviewInput) => { setDecisions(next); setStale(true); };
  const meta = exportData && typeof exportData["meta"] === "object" && exportData["meta"] !== null ? (exportData["meta"] as Record<string, unknown>) : null;
  const isEnvelope = meta?.["format"] === EXPORT_FORMAT;
  const pre = state.data?.preflight;
  const admins = state.data?.admins ?? [];
  const proof = result?.proof;
  const staged = state.data?.files ?? [];
  const report = result?.report;
  const applied = new Set((state.data?.runs ?? []).filter((r) => r.kind === "apply" && !r.rolled_back && r.plan_hash === result?.planHash).map((r) => r.category));
  const categories = CUTOVER_CATEGORY_ORDER.filter((c) => (report?.insertKeys[c]?.length ?? 0) > 0);
  const nextCategory = categories.find((c) => !applied.has(c));
  const updateTables = [...new Set((report?.updateKeys ?? []).map((u) => u.table))];
  const clockFixPending = updateTables.includes("tk_time_entries");
  const waitsFor = (table: string) => [...new Set((report?.waits ?? []).filter((w) => w.table === table).map((w) => label(w.parent)))].join(", ");
  const clockDigest = result?.digests.clockReview ?? null;
  const exclusions = decisions.exclusions ?? [];
  const reasonMissing = exclusions.some((e) => e.reason.trim().length < EXCLUDE_REASON_MIN);
  const planned = report?.exclusions ?? [];
  const setExclusion = (id: string, hash: string, reason: string | null) => {
    const rest = exclusions.filter((e) => e.id !== id);
    changeDecision({ ...decisions, exclusions: reason === null ? rest : [...rest, { id, hash, reason }] });
  };
  const setAuthor = (source: string, target: string | null | undefined, email?: string) => {
    const users = { ...decisions.users }, authors = { ...(decisions.authors ?? {}) };
    delete users[source]; delete authors[source];
    if (target !== undefined) users[source] = target;
    if (target && email) authors[source] = email;
    changeDecision({ ...decisions, users, authors });
  };
  const setReview = (d: ShownDifference, columns: string[] | null) => {
    const key = `${d.table}:${d.key}`, digest = result?.digests.differing[key];
    if (!digest) return;
    const rest = decisions.reviews.filter((v) => v.key !== key);
    changeDecision({ ...decisions, reviews: columns === null ? rest : [...rest, { key, digest, columns }] });
  };

  return (
    <div className="space-y-8">
      <section aria-labelledby="overstap-stand">
        <h2 id="overstap-stand" className="flex items-center gap-2 text-xl font-bold"><ListChecks className="size-5 shrink-0" /> Overstap op 1 januari 2027</h2>
        <p className="mt-2 text-sm text-muted-foreground">Eén klok tegelijk. Zolang niet alles hieronder groen is, blijft de oude tikklok de enige klok en kan er niet overgeschakeld worden.</p>
        {state.isPending && <p role="status" className="mt-3 text-sm">Controleren…</p>}
        {state.isError && <p role="alert" className="mt-3 text-sm text-destructive">{message(state.error)}</p>}
        {pre && (
          <>
            <p role="status" className="mt-3 rounded-lg border bg-card p-3 text-sm font-semibold">
              {pre.writer === "integrated" ? "Werkbonnen is de tikklok. De oude tikklok mag alleen nog gelezen worden." : pre.ready ? "Alles is groen: overschakelen kan onder Instellingen → Ploegen → knop ‘Tikklok: nog de losse tikklok’." : "Nog niet klaar om over te schakelen. De oude tikklok blijft de klok."}
            </p>
            {pre.writer !== "integrated" && <ul className="mt-2 divide-y">
              <Check ok={pre.dry_run?.frozen === true}>
                Gecontroleerde finale export van de stilgezette oude tikklok, bevestigd door de beheerder
                {pre.dry_run ? (pre.dry_run.frozen ? ` (stilgezet ${when(pre.dry_run.source_frozen_at)}, export ${when(pre.dry_run.source_exported_at)})` : pre.dry_run.source_format === EXPORT_FORMAT ? " (de laatste proefrun is geen geldig eindbewijs)" : " (de laatste proefrun was een oefening)") : ""}
              </Check>
              <Check ok={pre.dry_run?.source_fresh === true}>De finale export is op dit moment jonger dan 12 uur{pre.dry_run?.source_exported_at ? ` (${when(pre.dry_run.source_exported_at)})` : ""}</Check>
              <Check ok={pre.dry_run?.current === true}>Niets veranderd in Werkbonnen sinds de laatste proefrun (gegevens, documenten, overnames)</Check>
              <Check ok={pre.foreign_rows === 0}>Geen gegevens die bij een ander bedrijf horen ({pre.foreign_rows})</Check>
              <Check ok={pre.dry_run?.fresh === true}>Proefrun van minder dan 6 uur geleden{pre.dry_run ? ` (laatste: ${when(pre.dry_run.created_at)})` : " (nog geen proefrun)"}</Check>
              <Check ok={pre.dry_run?.clean === true}>Volledig gelijk met de oude tikklok{pre.dry_run ? `: ${pre.dry_run.to_insert} over te nemen, ${pre.dry_run.held} tegengehouden, ${pre.dry_run.blockers} blokkerend` : ""}</Check>
              <Check ok={pre.open_shifts === 0 && pre.multiple_open === 0}>Geen open registraties in Werkbonnen ({pre.open_shifts} open)</Check>
              <Check ok={pre.overlaps === 0}>Geen overlappende registraties in Werkbonnen ({pre.overlaps})</Check>
              <Check ok={pre.undecided === 0}>Voor elke tikker beslist of die mag in- en uittikken ({pre.undecided} zonder beslissing)</Check>
              <Check ok={pre.allowed >= 1}>{pre.allowed} van {pre.active_employees} actieve medewerkers mogen tikken; {pre.logins} hebben een eigen login</Check>
            </ul>}
          </>
        )}
      </section>

      <section aria-labelledby="overstap-proefrun" className="border-t pt-6">
        <h3 id="overstap-proefrun" className="flex items-center gap-2 font-semibold"><FileUp className="size-4 shrink-0" /> 1. Proefrun</h3>
        <p className="mt-2 text-sm text-muted-foreground">Vergelijkt de export met wat hier al staat. Er wordt niets overgenomen. Pincodes, logins, toestellen en mailwachtrijen worden niet gelezen.</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="overstap-bestand">Exportbestand van de oude tikklok (JSON)</Label>
            <Input id="overstap-bestand" ref={fileRef} type="file" accept="application/json,.json" onChange={(e) => void pickFile(e.target.files?.[0])} />
            {fileName && <p className="truncate text-xs text-muted-foreground">Gekozen: {fileName}</p>}
          </div>
          <div className="space-y-2 text-sm">
            {exportData && !isEnvelope && <p role="status" className="rounded-lg border p-3">Dit is een oud of los exportformaat. Het blijft bruikbaar als <strong>oefening</strong>, maar telt nooit als bewijs om over te schakelen.</p>}
            {isEnvelope && (
              <label className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 rounded-lg border p-3">
                <input type="checkbox" className="mt-1 size-4" checked={sourceConfirmed} onChange={(e) => { setSourceConfirmed(e.target.checked); setStale(true); }} />
                <span className="min-w-0">Ik bevestig dat de oude tikklok op <strong>alleen-lezen</strong> staat en dat deze export daarna gemaakt is. Het tijdstip van stilzetten wordt uit de export zelf gelezen, niet ingetypt.</span>
              </label>
            )}
          </div>
        </div>
        <Button className="mt-4" disabled={!exportData || dryRun.isPending || reasonMissing} onClick={() => dryRun.mutate()}>{dryRun.isPending ? "Vergelijken…" : "Proefrun starten"}</Button>
        {stale && result && <p role="status" className="mt-3 text-sm font-semibold text-destructive">De stand is veranderd. Start een nieuwe proefrun voor je verder gaat.</p>}
        {reasonMissing && <p role="status" className="mt-2 text-sm">Geef eerst per uit te sluiten registratie een reden van minstens {EXCLUDE_REASON_MIN} tekens.</p>}
      </section>

      {report && result && (
        <section aria-labelledby="overstap-rapport" className="space-y-6 border-t pt-6">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
            <div className="min-w-0">
              <h3 id="overstap-rapport" className="font-semibold">Rapport van de proefrun</h3>
              <p className="mt-1 text-sm">
                <strong>{report.toInsert}</strong> over te nemen · <strong>{report.held.length}</strong> tegengehouden · <strong>{report.blockers.length}</strong> blokkerend
              </p>
              <p className="mt-1 break-all font-mono text-xs text-muted-foreground">Plan {result.planHash.slice(0, 16)} · omgezette gegevens {result.sourceHash.slice(0, 16)}{proof?.manifestHash ? ` · exportbestand ${proof.manifestHash.slice(0, 16)}` : ""}{proof?.sourceCommit ? ` · versie ${proof.sourceCommit.slice(0, 8)}` : ""}</p>
            </div>
            <Button variant="outline" size="sm" className="shrink-0" onClick={() => void deliverFile(new Blob([JSON.stringify({ ...result, differingRows: undefined, digests: undefined, documents: result.documents.map((d) => ({ id: d.id, state: d.state, in_target: d.in_target, size: d.size })) }, null, 2)], { type: "application/json" }), `tikklok-proefrun-${result.planHash.slice(0, 8)}.json`)}>
              <Download className="mr-1 size-4" /> Rapport
            </Button>
          </div>

          {proof && (
            <div role="status" aria-label="Controle van het exportbestand" className={`rounded-lg border p-3 text-sm ${proof.final ? "border-emerald-600" : ""}`}>
              <p className="font-semibold">{proof.final ? "Geldig eindbewijs: finale export van de stilgezette oude tikklok" : proof.format === "legacy" ? "Oefening: dit bestand is geen bewijs voor de overschakeling" : "Nog geen eindbewijs voor de overschakeling"}</p>
              {proof.format !== "legacy" && (
                <p className="mt-1 text-muted-foreground">
                  Vingerafdruk van het bestand klopt · {proof.kind === "final" ? "finale export" : "geen finale export"} · stilgezet {when(proof.frozenAt)} · export {when(proof.exportedAt)}
                </p>
              )}
              {proof.notFinal.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5">{proof.notFinal.map((n) => <li key={n} className="break-words">{n}</li>)}</ul>}
              <p className="mt-2 text-xs text-muted-foreground">De vingerafdruk toont aan dat het bestand volledig en ongewijzigd is. Ze bewijst niet wie het gemaakt heeft: daarom jouw bevestiging hierboven.</p>
            </div>
          )}

          {report.blockers.length > 0 && (
            <div role="alert" className="rounded-lg border border-destructive p-3">
              <p className="font-semibold text-destructive">Blokkerend: eerst oplossen, er kan niets overgenomen worden</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{report.blockers.map((b) => <li key={b} className="break-words">{b}</li>)}</ul>
            </div>
          )}

          {result.differingRows.length > 0 && (
            <div>
              <p className="font-semibold">Bestaat op beide plaatsen, met andere inhoud</p>
              <p className="text-sm text-muted-foreground">Kies per veld welke waarde juist is en bevestig de rij. Zonder bevestiging wordt niets aangepast en kan er niet overgeschakeld worden. Verandert één van beide kanten, dan moet je opnieuw kiezen.</p>
              {result.expired.length > 0 && <p role="alert" className="mt-2 text-sm font-semibold text-destructive">{result.expired.length} eerdere keuze(s) gelden niet meer: de inhoud is intussen veranderd.</p>}
              <ul className="mt-2 divide-y" aria-label="Te beoordelen verschillen">
                {result.differingRows.map((d) => {
                  const key = `${d.table}:${d.key}`, review = decisions.reviews.find((v) => v.key === key && v.digest === result.digests.differing[key]);
                  return (
                    <li key={key} className="py-3 text-sm">
                      <p><strong>{label(d.table)}</strong> <span className="break-all font-mono text-xs">{d.key}</span></p>
                      <ul className="mt-2 space-y-2">
                        {d.columns.map((c) => {
                          const fromSource = review?.columns.includes(c) === true;
                          return (
                            <li key={c} className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_auto]">
                              <span className="break-words text-xs font-semibold">{FIELD[c] ?? c}</span>
                              <span className="min-w-0 break-words text-xs">Werkbonnen: <strong>{shown(d.target[c])}</strong><br />Oude tikklok: <strong>{shown(d.source[c])}</strong>{d.locked[c] && <><br /><span className="text-muted-foreground">Blijft van Werkbonnen: {d.locked[c]}</span></>}</span>
                              <select aria-label={`${label(d.table)} ${d.key} ${c}`} className="h-9 rounded-md border bg-background px-2 text-sm" disabled={!!d.locked[c]} value={fromSource ? "source" : "target"}
                                onChange={(e) => {
                                  // Begin en einde van een registratie horen samen: kies je het ene, dan volgt het andere.
                                  const times = ["clock_in", "clock_out"], group = d.table === "tk_time_entries" && times.includes(c) ? times.filter((x) => d.columns.includes(x)) : [c];
                                  const others = (review?.columns ?? []).filter((x) => !group.includes(x));
                                  setReview(d, e.target.value === "source" ? [...others, ...group] : others);
                                }}>
                                <option value="target">Werkbonnen behouden</option>
                                <option value="source">Oude tikklok overnemen</option>
                              </select>
                            </li>
                          );
                        })}
                      </ul>
                      <label className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
                        <input type="checkbox" className="mt-1 size-4" aria-label={`Nagekeken: ${label(d.table)} ${d.key}`} checked={!!review} onChange={(e) => setReview(d, e.target.checked ? [] : null)} />
                        <span className="min-w-0">Nagekeken: {review && review.columns.length > 0 ? `${review.columns.length} veld(en) uit de oude tikklok, de rest blijft` : "alles van Werkbonnen behouden"}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {report.clockReview.length > 0 && (
            <div>
              <p className="font-semibold">Registraties die alleen in de oude tikklok staan ({report.clockReview.length})</p>
              <p className="text-sm text-muted-foreground">
                {report.clockReview.filter((c) => c.verdict === "candidate").length} over te nemen, {report.clockReview.filter((c) => c.verdict === "overlap").length} overlappend en {report.clockReview.filter((c) => c.verdict === "open").length} nog open. Overlappende en open registraties verbeter je in de oude tikklok; maak daarna een nieuwe export. Hier wordt nooit een einduur verzonnen.
              </p>
              <ul className="mt-2 max-h-96 divide-y overflow-y-auto rounded-lg border px-3" aria-label="Registraties alleen in de oude tikklok" tabIndex={0}>
                {report.clockReview.map((c) => (
                  <li key={c.id} className="grid gap-x-4 py-2 text-xs sm:grid-cols-[minmax(0,1fr)_auto]">
                    <span className="min-w-0"><span className="font-mono">{utc(c.clockIn)} → {utc(c.clockOut)}</span><br />Belgische tijd {when(c.clockIn)} – {when(c.clockOut)}<br /><span className="break-all font-mono text-muted-foreground">{c.id} · medewerker {c.employee}</span>{c.with.length > 0 && <><br /><span className="break-all text-destructive">overlapt met {c.with.join(", ")}</span></>}</span>
                    <span className={c.verdict === "candidate" ? "text-emerald-700" : "font-semibold text-destructive"}>{c.minutes === null ? "" : `${hm(c.minutes)} · `}{VERDICT[c.verdict]}</span>
                  </li>
                ))}
              </ul>
              {report.clockReview.some((c) => c.verdict === "candidate") && clockDigest && (
                <label className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1 size-4" checked={decisions.clockReview === clockDigest} onChange={(e) => changeDecision({ ...decisions, clockReview: e.target.checked ? clockDigest : null })} />
                  <span className="min-w-0">Ik heb deze lijst nagekeken; de over te nemen registraties kloppen.</span>
                </label>
              )}
            </div>
          )}

          {report.targetOnly.length > 0 && (
            <div>
              <p className="font-semibold">Bestaat alleen in Werkbonnen</p>
              <p className="text-sm text-muted-foreground">Deze rijen staan niet in de export. Bevestig per onderdeel dat ze blijven. Alleen een foutieve klokregistratie kun je hieronder één voor één uitsluiten.</p>
              <ul className="mt-2 divide-y">
                {report.targetOnly.map((t) => {
                  const key = `${t.table}:${t.count}@${result.digests.targetOnly[t.table] ?? ""}`;
                  const list = decisions.targetOnly;
                  return (
                    <li key={key} className="py-2 text-sm">
                      <label className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
                        <input type="checkbox" className="mt-1 size-4" checked={list.includes(key)}
                          onChange={(e) => changeDecision({ ...decisions, targetOnly: e.target.checked ? [...list, key] : list.filter((k) => k !== key) })} />
                        <span className="min-w-0"><strong>{label(t.table)}</strong> · {t.count} {t.count === 1 ? "rij" : "rijen"} — blijft in Werkbonnen<br /><span className="break-all font-mono text-xs text-muted-foreground">{t.keys.slice(0, 20).join(", ")}{t.keys.length > 20 ? ` en ${t.keys.length - 20} andere` : ""}</span></span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {report.targetOnlyClocks.length > 0 && (
            <div>
              <p className="font-semibold">Foutieve klokregistratie uitsluiten</p>
              <p className="text-sm text-muted-foreground">Deze registraties staan niet in de oude tikklok. Sluit er alleen een uit als je zeker weet dat ze fout is. De volledige originele rij blijft in het logboek; ze telt daarna niet meer mee als gewerkte tijd. Betaalde loonberekeningen veranderen niet.</p>
              <ul className="mt-2 divide-y" aria-label="Registraties alleen in Werkbonnen">
                {report.targetOnlyClocks.map((c) => {
                  const info = result.clockHashes[c.id], choice = exclusions.find((e) => e.id === c.id && e.hash === info?.hash);
                  return (
                    <li key={c.id} className="space-y-2 py-3 text-sm">
                      <label className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2">
                        <input type="checkbox" className="mt-1 size-4" aria-label={`Uitsluiten ${c.id}`} disabled={!!c.locked || !info} checked={!!choice} onChange={(e) => info && setExclusion(c.id, info.hash, e.target.checked ? "" : null)} />
                        <span className="min-w-0">
                          <strong>{when(c.clockIn)} – {when(c.clockOut)}</strong>{c.minutes === null ? "" : ` · ${hm(c.minutes)}`}<br />
                          <span className="font-mono text-xs">{utc(c.clockIn)} → {utc(c.clockOut)}</span><br />
                          <span className="break-all font-mono text-xs text-muted-foreground">{c.id} · medewerker {c.employee}{info ? ` · vingerafdruk ${info.hash.slice(0, 16)}` : ""}</span>
                          {c.locked && <><br /><span className="text-muted-foreground">Kan niet uitgesloten worden: {c.locked}.</span></>}
                          {info?.paid && <><br /><span className="font-semibold">Deze maand is al betaald; die loonberekening blijft ongewijzigd.</span></>}
                        </span>
                      </label>
                      {choice && (
                        <div className="space-y-1 pl-6">
                          <Label htmlFor={`reden-${c.id}`}>Waarom is deze registratie fout?</Label>
                          <Input id={`reden-${c.id}`} maxLength={500} value={choice.reason} onChange={(e) => setExclusion(c.id, choice.hash, e.target.value)} />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {planned.length > 0 && !stale && (
                <div className="mt-3 space-y-3 rounded-lg border p-3 text-sm">
                  <p className="font-semibold">{planned.length} {planned.length === 1 ? "registratie" : "registraties"} klaar om uit te sluiten</p>
                  {!proof?.final ? <p role="status">Uitsluiten kan pas met een geldig eindbewijs: een volledige, finale export van de stilgezette oude tikklok.</p>
                    : !report.ready ? <p role="status">Los eerst de blokkerende punten hierboven op.</p> : (
                      <div className="space-y-2">
                        <Label htmlFor="uitsluiten-bevestigen">Typ "{EXCLUDE_WORDS}"</Label>
                        <Input id="uitsluiten-bevestigen" value={excludeWords} autoComplete="off" onChange={(e) => setExcludeWords(e.target.value)} />
                        <Button variant="destructive" disabled={excludeWords !== EXCLUDE_WORDS || exclude.isPending} onClick={() => exclude.mutate()}>{exclude.isPending ? "Bezig…" : "Uitsluiten"}</Button>
                      </div>
                    )}
                </div>
              )}
            </div>
          )}

          {report.defaulted.length > 0 && (
            <div>
              <p className="font-semibold">Leeg in de oude tikklok, hier verplicht</p>
              <p className="text-sm text-muted-foreground">Deze velden krijgen de standaardwaarde van Werkbonnen. Er wordt niets anders aangepast.</p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm" aria-label="Aangevulde velden">
                {report.defaulted.map((d) => <li key={`${d.table}.${d.column}`}><strong>{label(d.table)}</strong> · veld <span className="font-mono text-xs">{d.column}</span> · {d.rows} {d.rows === 1 ? "rij" : "rijen"}</li>)}
              </ul>
            </div>
          )}

          {report.userRefs.length > 0 && (
            <div>
              <p className="font-semibold">Auteurs uit de oude tikklok</p>
              <p className="text-sm text-muted-foreground">Logins van de oude tikklok komen niet mee. Kies per login wat er bij "ingevoerd door" komt te staan. Het oorspronkelijke nummer blijft altijd in het logboek.</p>
              <ul className="mt-2 divide-y">
                {report.userRefs.map((u) => (
                  <li key={u} className="grid gap-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <span className="min-w-0 break-all font-mono text-xs">{u}</span>
                    <select aria-label={`Auteur ${u}`} className="h-9 rounded-md border bg-background px-2 text-sm"
                      value={authorPick[u] ?? (u in decisions.users ? (decisions.users[u] === null ? "leeg" : "ik") : "")}
                      onChange={(e) => {
                        const v = e.target.value, other = admins.some((a) => a.id === v);
                        setAuthorPick((p) => { const next = { ...p }; if (other) next[u] = v; else delete next[u]; return next; });
                        // Een andere beheerder telt pas na de uitdrukkelijke bevestiging hieronder.
                        setAuthor(u, v === "leeg" ? null : v === "ik" ? state.data?.me : undefined);
                      }}>
                      <option value="">Kies…</option>
                      <option value="leeg">Leeg laten</option>
                      <option value="ik">Mijn login</option>
                      {admins.map((a) => <option key={a.id} value={a.id}>Beheerder {a.email}</option>)}
                    </select>
                    {admins.filter((a) => a.id === authorPick[u]).map((a) => (
                      <label key={a.id} className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-2 sm:col-span-2">
                        <input type="checkbox" className="mt-1 size-4" checked={decisions.users[u] === a.id} onChange={(e) => setAuthor(u, e.target.checked ? a.id : undefined, a.email)} />
                        <span className="min-w-0">Ik heb in de oude tikklok nagekeken dat deze login exact hetzelfde e-mailadres heeft: <strong className="break-all">{a.email}</strong>. De export zelf bevat geen e-mailadressen.</span>
                      </label>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div>
            <p className="font-semibold">Vergelijking per onderdeel</p>
            <ul className="mt-2 divide-y" aria-label="Vergelijking per onderdeel">
              {report.matrix.filter((m) => m.source > 0 || m.target > 0).map((m) => (
                <li key={m.table} className="grid gap-x-4 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto]">
                  <span className="min-w-0"><strong>{label(m.table)}</strong><br /><span className="text-muted-foreground">{m.status}</span></span>
                  <span className="font-mono text-xs sm:text-right">bron {m.source} · hier {m.target} · gelijk {m.identical}<br />nieuw {m.toInsert} · tegengehouden {m.held} · afwijkend {m.differing}{m.targetOnly ? ` · alleen hier ${m.targetOnly}` : ""}</span>
                </li>
              ))}
            </ul>
          </div>

          {report.held.length > 0 && (
            <div>
              <p className="font-semibold">Tegengehouden: eerst oplossen</p>
              <p className="text-sm text-muted-foreground">Deze rijen worden nooit automatisch overgenomen, afgesloten of aangepast.</p>
              <ul className="mt-2 divide-y" aria-label="Tegengehouden rijen">
                {report.held.map((h) => (
                  <li key={`${h.table}:${h.key}`} className="py-2 text-sm">
                    <strong>{label(h.table)}</strong> <span className="break-all font-mono text-xs">{h.key}</span><br />
                    <span className="text-muted-foreground">{HELD_LABEL[h.reason]}{h.with ? ` (${h.with})` : ""}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {report.minutes.length > 0 && (
            <div>
              <p className="font-semibold">Uren per medewerker, tot op de minuut</p>
              <ul className="mt-2 divide-y" aria-label="Uren per medewerker">
                {report.minutes.map((m) => (
                  <li key={m.employee} className="grid gap-x-4 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto]">
                    <span className="min-w-0 break-all font-mono text-xs">{m.employee}</span>
                    <span className="font-mono text-xs sm:text-right">
                      bron {hm(m.sourceMinutes)} · hier {hm(m.targetBeforeMinutes)} · erbij {hm(m.insertMinutes)} ({m.insertEntries}) · tegengehouden {hm(m.heldMinutes)} ({m.heldEntries})<br />
                      na overname {hm(m.targetAfterMinutes)} · <span className={m.exact ? "text-emerald-700" : "font-bold text-destructive"}>{m.exact ? "klopt exact" : "klopt niet"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.documents.length > 0 && (
            <div className="border-t pt-6">
              <h3 className="flex items-center gap-2 font-semibold"><FileLock2 className="size-4 shrink-0" /> 2. Private documenten klaarzetten</h3>
              <p className="mt-1 text-sm text-muted-foreground">
                Download de originelen in de oude tikklok en kies ze hier. Een bestand wordt alleen bewaard als grootte en vingerafdruk exact kloppen met de export, op exact hetzelfde pad in de private opslag. Er wordt nooit iets overschreven.
              </p>
              <ul className="mt-2 divide-y" aria-label="Documenten uit de export">
                {result.documents.map((d) => (
                  <li key={d.id} className="grid gap-x-4 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto]">
                    <span className="min-w-0"><span className="break-all font-mono text-xs">{d.path}</span><br /><span className="text-muted-foreground">{bytes(d.size)}{d.in_target ? " · document staat al in Werkbonnen" : ""}</span></span>
                    <span className={d.state === "ok" ? "text-emerald-700" : "font-semibold text-destructive"}>{d.sha256 === null && d.state !== "ok" && proof?.format !== "legacy" ? "ontbreekt ook in de oude tikklok: herstel het daar en maak een nieuwe export" : FILE_STATE[d.state]}</span>
                  </li>
                ))}
              </ul>
              {proof?.format === "legacy" ? <p className="mt-3 text-sm">Klaarzetten kan alleen met een gecontroleerde export: een oud formaat bevat geen betrouwbare vingerafdrukken.</p> : (
                <div className="mt-3 space-y-2">
                  <Label htmlFor="overstap-originelen">Originele bestanden uit de oude tikklok</Label>
                  <Input id="overstap-originelen" type="file" multiple disabled={stage.isPending} onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ""; if (files.length) stage.mutate(files); }} />
                  {stage.isPending && <p role="status" className="text-sm">Controleren en opladen…</p>}
                </div>
              )}
              {fileResults.length > 0 && (
                <ul className="mt-3 space-y-1 text-sm" aria-label="Resultaat van het opladen">
                  {fileResults.map((r, i) => <li key={`${r.name}-${i}`} className={r.ok ? "" : "text-destructive"}><span className="break-all font-mono text-xs">{r.name}</span>: {r.text}</li>)}
                </ul>
              )}
            </div>
          )}

          <div className="border-t pt-6">
            <h3 className="font-semibold">{result.documents.length > 0 ? "3" : "2"}. Overnemen per onderdeel</h3>
            <p className="mt-1 text-sm text-muted-foreground">In deze volgorde. Elk onderdeel lukt volledig of er gebeurt niets; opnieuw klikken schrijft niets dubbel.</p>
            {categories.length === 0 && updateTables.length === 0 && <p className="mt-3 text-sm">Er is niets over te nemen.</p>}
            {updateTables.length > 0 && (
              <ul className="mt-2 divide-y" aria-label="Beoordeelde aanpassingen">
                {updateTables.map((t) => {
                  const count = (report.updateKeys ?? []).filter((u) => u.table === t).length, id = `update:${t}`;
                  return (
                    <li key={t} className="grid gap-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                      <span className="min-w-0"><strong>{label(t)} aanpassen</strong> · {count} {count === 1 ? "rij" : "rijen"}, alleen de gekozen velden{t === "tk_time_entries" && !proof?.final && <span role="status" className="mt-1 block">Uren corrigeren kan pas met een geldig eindbewijs: een volledige, finale export van de stilgezette oude tikklok.</span>}{waitsFor(t) && <span role="status" className="mt-1 block">Neem eerst {waitsFor(t)} over en start een nieuwe proefrun.</span>}</span>
                      {confirming === id ? (
                        <span className="flex flex-wrap gap-2">
                          <Button size="sm" disabled={reconcile.isPending} onClick={() => reconcile.mutate(t)}>{reconcile.isPending ? "Bezig…" : `Ja, ${count} ${count === 1 ? "rij" : "rijen"} aanpassen`}</Button>
                          <Button size="sm" variant="outline" disabled={reconcile.isPending} onClick={() => setConfirming(null)}>Annuleren</Button>
                        </span>
                      ) : <Button size="sm" variant="outline" disabled={!report.ready || stale || planned.length > 0 || reconcile.isPending || !!waitsFor(t) || (t === "tk_time_entries" && !proof?.final)} onClick={() => setConfirming(id)}>Aanpassen</Button>}
                    </li>
                  );
                })}
              </ul>
            )}
            <ul className="mt-2 divide-y">
              {categories.map((c) => {
                const count = report.insertKeys[c]?.length ?? 0;
                const done = applied.has(c);
                return (
                  <li key={c} className="grid gap-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                    <span className="min-w-0"><strong>{label(c)}</strong> · {count} {count === 1 ? "rij" : "rijen"}{done ? " · overgenomen" : ""}{c === "tk_time_entries" && clockFixPending && <span role="status" className="mt-1 block">Pas eerst de nagekeken uren hierboven aan en start een nieuwe proefrun.</span>}</span>
                    {done ? <CheckCircle2 className="size-4 text-emerald-600" aria-label="Overgenomen" /> : confirming === c ? (
                      <span className="flex flex-wrap gap-2">
                        <Button size="sm" disabled={apply.isPending} onClick={() => apply.mutate(c)}>{apply.isPending ? "Bezig…" : `Ja, ${count} ${count === 1 ? "rij" : "rijen"} overnemen`}</Button>
                        <Button size="sm" variant="outline" disabled={apply.isPending} onClick={() => setConfirming(null)}>Annuleren</Button>
                      </span>
                    ) : (
                      <Button size="sm" variant="outline" disabled={!report.ready || stale || planned.length > 0 || c !== nextCategory || (c === "tk_time_entries" && clockFixPending) || !!waitsFor(c) || apply.isPending} onClick={() => setConfirming(c)}>Overnemen</Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      )}

      {staged.some((f) => f.kind === "staged") && (
        <section aria-labelledby="overstap-bestanden" className="border-t pt-6">
          <h3 id="overstap-bestanden" className="flex items-center gap-2 font-semibold"><FileLock2 className="size-4 shrink-0" /> Via de overname klaargezette bestanden</h3>
          <p className="mt-1 text-sm text-muted-foreground">Klaargezette bestanden blijven altijd in de private opslag staan; de overdracht verwijdert nooit een bestand. Bestanden die er al stonden, komen hier niet voor.</p>
          <ul className="mt-2 divide-y" aria-label="Klaargezette bestanden">
            {staged.filter((f) => f.kind === "staged").map((f) => (
              <li key={f.path} className="grid gap-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <span className="min-w-0"><span className="break-all font-mono text-xs">{f.path}</span><br /><span className="text-muted-foreground">{bytes(f.byte_size)} · {when(f.at)} · {f.referenced ? "in gebruik door een document" : f.present ? "nog niet in gebruik" : "bestand ontbreekt in de opslag"}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="overstap-logboek" className="border-t pt-6">
        <h3 id="overstap-logboek" className="flex items-center gap-2 font-semibold"><History className="size-4 shrink-0" /> Logboek</h3>
        <p className="mt-1 text-sm text-muted-foreground">Elke proefrun, overname en terugdraai. Het logboek kan niet gewijzigd worden.</p>
        {state.data && state.data.runs.length === 0 && <p className="mt-3 text-sm">Nog niets vastgelegd.</p>}
        <ul className="mt-2 divide-y" aria-label="Logboek van de overname">
          {(state.data?.runs ?? []).map((r) => (
            <li key={r.id} className="grid gap-2 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <span className="min-w-0">
                <strong>{r.kind === "dry_run" ? (r.proof_final ? "Proefrun met eindbewijs" : r.source_format === "legacy" ? "Proefrun (oefening)" : "Proefrun") : r.kind === "apply" ? `Overname ${label(r.category)}` : r.kind === "reconcile" ? `Aanpassing ${label(r.category)}` : r.kind === "exclude" ? "Foutieve registraties uitgesloten" : r.kind === "activate" ? "Overgeschakeld naar Werkbonnen" : `Teruggedraaid ${label(r.category)}`}</strong> · {when(r.created_at)}<br />
                <span className="text-muted-foreground">
                  {r.kind === "dry_run" ? `${r.to_insert} over te nemen, ${r.held} tegengehouden, ${r.blockers} blokkerend` : `${r.rows_written} rijen`}{r.rolled_back ? " · teruggedraaid" : ""} · plan {r.plan_hash.slice(0, 8)}
                </span>
                {(r.excluded ?? []).map((x) => <span key={x.id} className="mt-1 block text-xs">{when(x.clock_in)} – {when(x.clock_out)} · {x.reason}<br /><span className="break-all font-mono text-muted-foreground">{x.id} · medewerker {x.employee}</span></span>)}
              </span>
              {(r.kind === "apply" || r.kind === "reconcile" || r.kind === "exclude") && !r.rolled_back && (rollbackRun === r.id ? (
                <span className="grid gap-2">
                  <Label htmlFor={`terug-${r.id}`}>Typ "{ROLLBACK_WORDS}"</Label>
                  <Input id={`terug-${r.id}`} value={words} autoComplete="off" onChange={(e) => setWords(e.target.value)} />
                  <span className="flex flex-wrap gap-2">
                    <Button size="sm" variant="destructive" disabled={words !== ROLLBACK_WORDS || rollback.isPending} onClick={() => rollback.mutate(r.id)}>Terugdraaien</Button>
                    <Button size="sm" variant="outline" onClick={() => { setRollbackRun(null); setWords(""); }}>Annuleren</Button>
                  </span>
                </span>
              ) : (
                <Button size="sm" variant="outline" onClick={() => { setRollbackRun(r.id); setWords(""); }}><Undo2 className="mr-1 size-4" /> Terugdraaien</Button>
              ))}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
