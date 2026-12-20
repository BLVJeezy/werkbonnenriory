import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { listCommunicationTimeline, playCommunicationRecording } from "@/lib/communication-timeline.functions";
import { DIRECTION_FILTERS, KIND_FILTERS, filterTimeline, formatDuration, mergeTimeline, statusLabel, type TimelineDirectionFilter, type TimelineKindFilter } from "@/lib/communication-timeline";

type ManualRow = { id: string; direction: "inbound" | "outbound"; counterpart_phone_e164: string | null; duration_seconds: number | null; recorded_at: string | null; created_at: string };

/** Admin-only timeline of one customer: linked mail and calls, plus the manually kept recordings. */
export function CommunicationTimeline({ customerId, manual }: { customerId: string; manual: readonly ManualRow[] }) {
  const fetchTimeline = useServerFn(listCommunicationTimeline);
  const play = useServerFn(playCommunicationRecording);
  const { data: auto = [], isPending, isError } = useQuery({ queryKey: ["communication-timeline", customerId], queryFn: () => fetchTimeline({ data: { customerId } }) });
  const [kind, setKind] = useState<TimelineKindFilter>("all");
  const [direction, setDirection] = useState<TimelineDirectionFilter>("all");
  const [playing, setPlaying] = useState<{ id: string; url: string } | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);

  // The audio only lives in this tab's memory and is released when it closes or another recording starts.
  useEffect(() => () => { if (playing) URL.revokeObjectURL(playing.url); }, [playing]);
  useEffect(() => { setPlaying(null); }, [customerId]);

  const all = useMemo(() => mergeTimeline(auto, manual), [auto, manual]);
  const shown = useMemo(() => filterTimeline(all, kind, direction), [all, kind, direction]);

  const listen = async (eventId: string) => {
    setLoadingId(eventId);
    try {
      const { base64, mimeType } = await play({ data: { eventId } });
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      setPlaying({ id: eventId, url: URL.createObjectURL(new Blob([bytes], { type: mimeType })) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "De opname kon niet worden geopend.");
    } finally { setLoadingId(null); }
  };

  return (
    <section className="space-y-3 rounded-md border border-border p-3" aria-label="Tijdlijn communicatie">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs font-semibold">Tijdlijn ({shown.length})</div>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Soort" className="h-8 rounded-md border border-input bg-background px-2 text-xs" value={kind} onChange={(e) => setKind(e.target.value as TimelineKindFilter)}>
            {KIND_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
          <select aria-label="Richting" className="h-8 rounded-md border border-input bg-background px-2 text-xs" value={direction} onChange={(e) => setDirection(e.target.value as TimelineDirectionFilter)}>
            {DIRECTION_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </div>
      </div>
      {isError ? <p role="alert" className="text-xs text-destructive">De tijdlijn kon niet geladen worden.</p>
        : isPending ? <p className="text-xs text-muted-foreground">Tijdlijn laden…</p>
        : shown.length === 0 ? <p className="text-xs text-muted-foreground">{all.length === 0 ? "Nog geen gekoppelde mails of gesprekken voor deze klant." : "Niets gevonden met deze filters."}</p>
        : (
          <ul className="space-y-2">
            {shown.map((i) => (
              <li key={i.id} className="space-y-1.5 rounded border border-border p-2.5 text-xs">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className={i.status === "missed" ? "font-semibold text-destructive" : "font-semibold"}>{statusLabel(i)}</span>
                      <time className="text-muted-foreground" dateTime={i.occurredAt}>{new Date(i.occurredAt).toLocaleString("nl-BE", { dateStyle: "short", timeStyle: "short" })}</time>
                    </div>
                    {i.kind === "mail" && <div className="truncate font-medium">{i.subject ?? "(geen onderwerp)"}</div>}
                    <div className="break-all text-muted-foreground">
                      {i.direction === "inbound" ? "Van " : "Naar "}<span className="font-mono">{i.counterpart || "onbekend nummer"}</span>
                      {i.account && <> · via {i.account}</>}
                      {i.kind === "call" && formatDuration(i.durationSeconds) && <> · duur {formatDuration(i.durationSeconds)}</>}
                      {i.hasAttachments && <> · met bijlage</>}
                    </div>
                    {i.removedAtProvider && <div className="text-muted-foreground">Niet meer aanwezig bij de aanbieder.</div>}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {i.kind === "mail" && i.webLink && !i.removedAtProvider && (
                      <a href={i.webLink} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground hover:bg-accent">Openen in Outlook</a>
                    )}
                    {i.manual ? <span className="text-muted-foreground">Handmatig bewaard, zie hieronder</span>
                      : i.recordingState === "available" ? <Button size="sm" variant="outline" disabled={loadingId === i.id} onClick={() => listen(i.id)}>{loadingId === i.id ? "Bezig…" : "Opname beluisteren"}</Button>
                      : i.recordingState === "unavailable" ? <span className="text-muted-foreground">Opname niet meer beschikbaar</span> : null}
                  </div>
                </div>
                {playing?.id === i.id && <audio controls autoPlay controlsList="nodownload" src={playing.url} className="w-full" aria-label="Opname van dit gesprek" />}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
