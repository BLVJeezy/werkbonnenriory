import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAIL_COVERAGE_TEXT, blockerText } from "@/lib/communication-sync";
import {
  ackCommunicationAlert, authorizeCommunicationBackfill, communicationSyncStatus, confirmBulkTrustedContacts, previewBulkTrustedContacts, saveCommunicationPolicy, setCommunicationSync, verifyCommunicationSources,
  type SourceHealth, type VerifyResult,
} from "@/lib/communication-timeline.functions";

const FOLDER: Record<string, string> = { inbox: "Postvak IN", sentitems: "Verzonden", calls: "Gesprekken" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("nl-BE", { dateStyle: "short", timeStyle: "short" }) : "nog nooit");
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Dat is niet gelukt.");

/** Admin-only: policy, verification and health of automatic linking. Off until every check has passed. */
export function CommunicationSourceHealth() {
  const qc = useQueryClient();
  const fetchStatus = useServerFn(communicationSyncStatus);
  const savePolicy = useServerFn(saveCommunicationPolicy);
  const setSync = useServerFn(setCommunicationSync);
  const verify = useServerFn(verifyCommunicationSources);
  const backfill = useServerFn(authorizeCommunicationBackfill);
  const ack = useServerFn(ackCommunicationAlert);
  const bulkPreview = useServerFn(previewBulkTrustedContacts);
  const bulkConfirm = useServerFn(confirmBulkTrustedContacts);
  const { data: status, isError } = useQuery({ queryKey: ["communication-sync-status"], queryFn: () => fetchStatus() });
  const refresh = () => qc.invalidateQueries({ queryKey: ["communication-sync-status"] });

  const [allow, setAllow] = useState<string[]>([]);
  const [retention, setRetention] = useState("");
  const [policy, setPolicy] = useState(false);
  const [label, setLabel] = useState("");
  const [line, setLine] = useState("");
  const [results, setResults] = useState<VerifyResult[] | null>(null);
  const [open, setOpen] = useState(false);
  const [bulkAsk, setBulkAsk] = useState(false);
  // Counted only when the admin opens the section; nothing is confirmed by looking.
  const { data: bulk } = useQuery({ queryKey: ["communication-bulk-contacts"], queryFn: () => bulkPreview(), enabled: open });
  const [backfillDate, setBackfillDate] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!status) return;
    setAllow(status.mailAllowlist); setRetention(status.retentionDays ? String(status.retentionDays) : ""); setPolicy(status.recordingPolicyConfirmed);
    setLabel(status.telavoxLineLabel ?? ""); setLine(status.telavoxLine ?? "");
  }, [status]);

  const save = useMutation({
    mutationFn: () => savePolicy({ data: { mailAllowlist: allow, retentionDays: retention.trim() ? Number(retention) : null, recordingPolicyConfirmed: policy, telavoxLineLabel: label, telavoxLine: line } }),
    onSuccess: () => { toast.success("Beleid opgeslagen."); refresh(); }, onError: fail,
  });
  const check = useMutation({ mutationFn: () => verify(), onSuccess: (r) => { setResults(r); refresh(); }, onError: fail });
  const toggle = useMutation({ mutationFn: (enabled: boolean) => setSync({ data: { enabled } }), onSuccess: (_r, enabled) => { toast.success(enabled ? "Automatisch koppelen staat aan." : "Automatisch koppelen staat uit."); refresh(); }, onError: fail });
  const allowBackfill = useMutation({ mutationFn: (v: { sourceId: string; from: string }) => backfill({ data: v }), onSuccess: () => { toast.success("Toestemming vastgelegd."); refresh(); }, onError: fail });
  const confirmBulk = useMutation({ mutationFn: () => bulkConfirm({ data: { confirm: true } }), onSuccess: (r) => { toast.success(`${r.confirmed} adres${r.confirmed === 1 ? "" : "sen"} bevestigd.`); setBulkAsk(false); refresh(); qc.invalidateQueries({ queryKey: ["communication-bulk-contacts"] }); qc.invalidateQueries({ queryKey: ["communication-trusted-contacts"] }); }, onError: fail });
  const seen = useMutation({ mutationFn: (sourceId: string) => ack({ data: { sourceId } }), onSuccess: refresh, onError: fail });

  if (isError) return <p role="alert" className="text-xs text-destructive">De status van automatisch koppelen kon niet geladen worden.</p>;
  if (!status) return null;
  const alerts = status.sources.filter((s) => s.alert);
  const canEnable = status.retentionDays !== null && status.sources.some((s) => s.verified && !s.blockers.some((b) => b !== "sync_disabled"));

  return (
    <section className="space-y-3 rounded-md border border-border p-3" aria-label="Automatisch koppelen">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold">Automatisch koppelen: <span className={status.enabled ? "text-primary" : "text-muted-foreground"}>{status.enabled ? "aan" : "uit"}</span></div>
        {status.enabled
          ? <Button size="sm" variant="outline" disabled={toggle.isPending} onClick={() => toggle.mutate(false)}>Uitzetten</Button>
          : <Button size="sm" disabled={!canEnable || toggle.isPending} onClick={() => toggle.mutate(true)}>Aanzetten</Button>}
      </div>
      {!status.enabled && !canEnable && <p className="text-xs text-muted-foreground">Aanzetten kan pas met een bewaartermijn en minstens één gecontroleerde, toegelaten bron.</p>}

      {alerts.map((s) => (
        <div key={s.id} role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded border border-destructive/50 bg-destructive/10 p-2 text-xs text-foreground">
          <span>{s.account} ({FOLDER[s.folder] ?? s.folder}): {s.errorText}</span>
          <Button size="sm" variant="outline" onClick={() => seen.mutate(s.id)}>Gezien</Button>
        </div>
      ))}

      {status.trustedContacts === 0 && <p className="text-xs text-muted-foreground">Er is nog geen enkel contactgegeven bevestigd. Zolang dat zo is, wordt er niets gekoppeld en wordt geen mailbox of telefoonlijn geraadpleegd.</p>}

      <details className="text-xs" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="cursor-pointer font-medium">Beleid en bronnen</summary>
        <div className="mt-3 space-y-4">
          <div className="space-y-1.5">
            <div className="font-medium">Vertrouwde contactgegevens ({status.trustedContacts})</div>
            <p className="text-muted-foreground">Koppelen gebeurt alleen via een bevestigd adres of nummer. Per klant bevestig je dat onder “Vertrouwde contactgegevens”. Eénmalig kun je hier de adressen bevestigen waarvoor al bewijs bestaat: de klant meldde zich ermee aan in het klantportaal, of een betaalde factuur van die klant werd ernaar verstuurd. Ze gelden vanaf de datum van dat bewijs. Telefoonnummers en adressen zonder zulk bewijs bevestig je per klant.</p>
            {bulk && bulk.total === 0 && <p className="text-muted-foreground">Er zijn geen (nieuwe) adressen met zulk bewijs.</p>}
            {bulk && bulk.total > 0 && (bulkAsk
              ? <div className="flex flex-wrap items-center gap-2"><span>{bulk.total} adres{bulk.total === 1 ? "" : "sen"} bevestigen ({bulk.portal} via klantportaal, {bulk.invoice} via betaalde factuur)?</span><Button size="sm" disabled={confirmBulk.isPending} onClick={() => confirmBulk.mutate()}>Ja, bevestigen</Button><Button size="sm" variant="outline" onClick={() => setBulkAsk(false)}>Annuleren</Button></div>
              : <Button size="sm" variant="outline" onClick={() => setBulkAsk(true)}>{bulk.total} adres{bulk.total === 1 ? "" : "sen"} met bewijs bevestigen</Button>)}
          </div>

          <fieldset className="space-y-1.5">
            <legend className="font-medium">Toegelaten zakelijke mailboxen</legend>
            {status.ownMailboxes.length === 0 && <p className="text-muted-foreground">Er is nog geen zakelijke mailbox ingesteld voor dit bedrijf.</p>}
            {status.ownMailboxes.map((m) => (
              <label key={m} className="flex items-center gap-2">
                <input type="checkbox" className="h-4 w-4 accent-primary" checked={allow.includes(m)} onChange={(e) => setAllow((a) => (e.target.checked ? [...a, m] : a.filter((x) => x !== m)))} />
                <span className="font-mono">{m}</span>
              </label>
            ))}
            <p className="text-muted-foreground">Alleen deze mailboxen van het bedrijf zelf. Persoonlijke mailboxen en mailboxen van anderen kunnen niet worden toegevoegd. Van een mail worden alleen afzender, ontvangers, onderwerp en tijdstip gelezen, nooit de inhoud of bijlagen.</p>
            <p className="text-muted-foreground">{MAIL_COVERAGE_TEXT}</p>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="comm-retention">Bewaartermijn tijdlijn (dagen)</Label>
              <Input id="comm-retention" inputMode="numeric" placeholder="bv. 730" value={retention} onChange={(e) => setRetention(e.target.value.replace(/\D/g, ""))} />
            </div>
          </div>

          {status.telavoxAvailable && (
            <fieldset className="space-y-2">
              <legend className="font-medium">Telavox</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1"><Label htmlFor="comm-line-label">Naam van de zakelijke lijn</Label><Input id="comm-line-label" placeholder="bv. Algemeen nummer" value={label} onChange={(e) => setLabel(e.target.value)} /></div>
                <div className="space-y-1"><Label htmlFor="comm-line">Nummer van die lijn</Label><Input id="comm-line" placeholder="bv. +32 89 12 34 56" value={line} onChange={(e) => setLine(e.target.value)} /></div>
              </div>
              <p className="text-muted-foreground">Telavox geeft per sleutel alleen de gesprekken van één gebruiker. Vul hier de zakelijke lijn in die gevolgd mag worden; hiermee bevestig je dat het geen privé- of persoonlijke medewerkerslijn is. {status.telavoxSecretSet ? "De Telavox-sleutel is ingesteld." : "De Telavox-sleutel is nog niet ingesteld."}</p>
              <p role="note" className="rounded border border-border bg-muted p-2 text-foreground">Telavox blijft voorlopig dicht, ook met sleutel en bevestigde lijn. De app vraagt pas gesprekken of opnames op nadat Telavox zelf heeft aangetoond dat de sleutel bij precies deze lijn hoort, en de officiële Telavox-koppeling biedt daar vandaag geen manier voor. Tot dan worden er geen gesprekken opgehaald en kan er geen opname beluisterd worden.</p>
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={policy} onChange={(e) => setPolicy(e.target.checked)} />
                <span>Ik bevestig dat opnames op deze lijn al rechtmatig door Telavox worden gemaakt en dat beheerders ze mogen beluisteren. De app start zelf nooit een opname en maakt geen transcripties.</span>
              </label>
            </fieldset>
          )}

          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Opslaan…" : "Beleid opslaan"}</Button>
            <Button size="sm" variant="outline" disabled={check.isPending} onClick={() => check.mutate()}>{check.isPending ? "Controleren…" : "Verbindingen controleren"}</Button>
          </div>
          {results && (
            <ul className="space-y-1" aria-label="Resultaat van de controle">
              {results.length === 0 && <li className="text-muted-foreground">Er is niets om te controleren: laat eerst een mailbox toe of vul de Telavox-lijn in.</li>}
              {results.map((r, i) => <li key={i} className={r.ok ? "" : "text-destructive"}>{r.account ?? "Mailbox"}: {r.ok ? "gecontroleerd" : r.reason}</li>)}
            </ul>
          )}

          <div className="space-y-2">
            <div className="font-medium">Bronnen</div>
            {status.sources.length === 0 ? <p className="text-muted-foreground">Nog geen gecontroleerde bron.</p> : status.sources.map((s) => <SourceRow key={s.id} s={s} date={backfillDate[s.id] ?? ""} onDate={(v) => setBackfillDate((d) => ({ ...d, [s.id]: v }))} onBackfill={() => allowBackfill.mutate({ sourceId: s.id, from: backfillDate[s.id] ?? "" })} busy={allowBackfill.isPending} />)}
          </div>
        </div>
      </details>
    </section>
  );
}

function SourceRow({ s, date, onDate, onBackfill, busy }: { s: SourceHealth; date: string; onDate: (v: string) => void; onBackfill: () => void; busy: boolean }) {
  const waiting = s.blockers.filter((b) => b !== "sync_disabled");
  return (
    <div className="space-y-1 rounded border border-border p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-all font-medium">{s.account} · {FOLDER[s.folder] ?? s.folder}</span>
        <span className={s.verified && waiting.length === 0 ? "text-primary" : "text-muted-foreground"}>{s.verified && waiting.length === 0 ? "Gecontroleerd" : "Nog niet klaar"}</span>
      </div>
      <div className="text-muted-foreground">Laatst gelukt: {when(s.lastSuccessAt)} · gezien {s.seen} · gekoppeld {s.linked} · overgeslagen {s.skipped} · dubbel {s.duplicates}</div>
      {waiting.map((b) => <div key={b} className="text-muted-foreground">{blockerText(b)}</div>)}
      {s.errorText && <div className="text-destructive">{s.errorText}{s.nextAttemptAt ? ` Volgende poging: ${when(s.nextAttemptAt)}.` : ""}</div>}
      {s.verified && (
        <div className="flex flex-wrap items-end gap-2 pt-1">
          <div className="space-y-1"><Label htmlFor={`comm-backfill-${s.id}`}>Eenmalig ouder ophalen vanaf</Label><Input id={`comm-backfill-${s.id}`} type="date" className="h-8 w-40" value={date} onChange={(e) => onDate(e.target.value)} /></div>
          <Button size="sm" variant="outline" disabled={!date || busy} onClick={onBackfill}>Toestemming geven</Button>
          {s.backfillFrom && <span className="text-muted-foreground">Toegestaan vanaf {s.backfillFrom}{s.backfillDone ? " (klaar)" : " (wacht op volgende controle)"}</span>}
        </div>
      )}
    </div>
  );
}
