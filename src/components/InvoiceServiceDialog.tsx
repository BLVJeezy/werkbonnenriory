import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ServiceDatePicker } from "@/components/ServiceDatePicker";
import { invoiceMergeKey } from "@/lib/invoice";
import { brusselsDay, formatDay, proposedService, serviceLabel, serviceText, type ServiceRange, type ServiceSource, type ServiceWorkOrder } from "@/lib/service-date";
import { werkbonNr } from "@/lib/werkbon-number";

export type InvoiceWorkOrderRow = ServiceWorkOrder & { id: string; number: number | null; customer_name: string; customer_id?: string | null; vat_rate: number };
const SOURCE: Record<ServiceSource, string> = { uren: "volgens de gewerkte uren", aftekening: "volgens de aftekening", planning: "volgens de planning" };

/** Controle vóór het aanmaken: factuurdatum (vast, vandaag) naast de prestatiedatum per werkbon. */
export function InvoiceServiceDialog({ rows, merge, autoSend, busy, onCancel, onConfirm }: { rows: InvoiceWorkOrderRow[]; merge: boolean; autoSend: number; busy: boolean; onCancel: () => void; onConfirm: (dates: Record<string, ServiceRange>) => void }) {
  const today = brusselsDay();
  const proposals = useMemo(() => new Map(rows.map((r) => [r.id, proposedService(r)])), [rows]);
  const [changed, setChanged] = useState<Record<string, ServiceRange>>({});
  const dateOf = (id: string): ServiceRange | null => changed[id] ?? proposals.get(id) ?? null;
  const groups = useMemo(() => {
    const map = new Map<string, InvoiceWorkOrderRow[]>();
    for (const r of rows) { const key = merge ? invoiceMergeKey(r) : r.id; map.set(key, [...(map.get(key) ?? []), r]); }
    return [...map.values()];
  }, [rows, merge]);
  const missing = rows.filter((r) => !dateOf(r.id)).length;

  function confirm() {
    const dates: Record<string, ServiceRange> = {};
    for (const r of rows) { const d = dateOf(r.id); if (d) dates[r.id] = { start: d.start, end: d.end }; }
    onConfirm(dates);
  }

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !busy) onCancel(); }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100vw_-_1rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{groups.length === 1 ? "Factuur maken" : `${groups.length} facturen maken`}</DialogTitle>
          <DialogDescription>Controleer wanneer het werk echt is uitgevoerd. Je kunt de prestatiedatum per werkbon aanpassen.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-md border bg-muted/40 p-3"><p className="text-xs font-semibold text-muted-foreground">Factuurdatum vandaag</p><p className="font-mono text-lg font-bold">{formatDay(today)}</p><p className="text-xs text-muted-foreground">Vast. Bepaalt de vervaldag. Verzend de factuur ook vandaag.</p></div>
          <div className="rounded-md border border-primary/50 p-3"><p className="text-xs font-semibold text-muted-foreground">Prestatiedatum</p><p className="text-sm">De dag waarop het werk gebeurde. Komt apart op de factuur en verandert de factuurdatum niet.</p></div>
        </div>
        <div className="space-y-3">
          {groups.map((group, i) => {
            const dates = group.map((r) => dateOf(r.id)).filter((d): d is ServiceRange => !!d);
            const all = dates.length ? { start: dates.map((d) => d.start).sort()[0] ?? "", end: dates.map((d) => d.end).sort().at(-1) ?? "" } : null;
            return (
              <section key={group[0]?.id ?? i} aria-label={`Voorbeeld factuur ${i + 1}`} className="space-y-3 rounded-md border p-3">
                <div><p className="break-words font-bold">{group[0]?.customer_name}</p>
                  <p className="text-xs text-muted-foreground">{group.length > 1 ? `${group.length} werkbonnen op één factuur` : "1 werkbon"}{all ? ` · ${serviceLabel(all)} ${serviceText(all)}` : ""} · Factuurdatum {formatDay(today)}</p></div>
                {group.map((r) => {
                  const proposal = proposals.get(r.id);
                  return (
                    <div key={r.id} className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
                      <div className="text-sm"><span className="font-mono font-bold">Werkbon {werkbonNr(r.number)}</span>
                        <p className={dateOf(r.id) ? "text-xs text-muted-foreground" : "text-xs font-semibold text-destructive"}>{changed[r.id] ? "zelf gekozen" : proposal ? SOURCE[proposal.source] : "Uitvoering niet geregistreerd: kies de datum"}</p></div>
                      <ServiceDatePicker label={`Prestatiedatum werkbon ${werkbonNr(r.number)}`} value={dateOf(r.id)} disabled={busy} onChange={(v) => { if (v) setChanged((c) => ({ ...c, [r.id]: v })); }} />
                    </div>
                  );
                })}
                {all && all.start.slice(0, 4) !== all.end.slice(0, 4) && <p className="rounded bg-muted px-2 py-1 text-xs">Deze factuur bevat werk uit twee jaren. Elke werkbon behoudt zijn eigen datum in het overzicht voor de boekhouder.</p>}
              </section>
            );
          })}
        </div>
        {autoSend > 0 && <p className="text-sm font-semibold">{autoSend} van deze werkbonnen {autoSend === 1 ? "is" : "zijn"} al afgerekend; een volledig betaalde factuur wordt meteen naar de klant verzonden.</p>}
        <p className="text-xs text-muted-foreground">In welk boekjaar de opbrengst valt en wanneer de btw opeisbaar is, beoordeelt de boekhouder.</p>
        <DialogFooter className="gap-2">
          <Button variant="outline" disabled={busy} onClick={onCancel}>Annuleren</Button>
          <Button disabled={busy || missing > 0} onClick={confirm}>{busy ? "Bezig…" : missing ? `Nog ${missing} datum${missing === 1 ? "" : "s"} kiezen` : groups.length === 1 ? "Factuur aanmaken" : `${groups.length} facturen aanmaken`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
