import type { TimelineItem } from "@/lib/communication-timeline.functions";

export type TimelineEntry = TimelineItem & { manual?: boolean };
export type TimelineKindFilter = "all" | "mail" | "call" | "missed" | "recording";
export type TimelineDirectionFilter = "all" | "inbound" | "outbound";

export const KIND_FILTERS: { value: TimelineKindFilter; label: string }[] = [
  { value: "all", label: "Alles" }, { value: "mail", label: "Mail" }, { value: "call", label: "Gesprekken" }, { value: "missed", label: "Gemist" }, { value: "recording", label: "Met opname" },
];
export const DIRECTION_FILTERS: { value: TimelineDirectionFilter; label: string }[] = [
  { value: "all", label: "Beide richtingen" }, { value: "inbound", label: "Inkomend" }, { value: "outbound", label: "Uitgaand" },
];

type ManualRecording = { id: string; direction: "inbound" | "outbound"; counterpart_phone_e164: string | null; duration_seconds: number | null; recorded_at: string | null; created_at: string };

/**
 * Manually kept recordings join the automatic items in one list, newest first. The automatic items arrive one page at
 * a time and already filtered; while older pages are still to come, a manual recording older than the oldest loaded
 * item waits, so the list never shows a gap that a later page would fill in above it.
 */
export function mergeTimeline(auto: readonly TimelineItem[], manual: readonly ManualRecording[], opts: { kind?: TimelineKindFilter; direction?: TimelineDirectionFilter; hasMore?: boolean } = {}): TimelineEntry[] {
  const kind = opts.kind ?? "all", direction = opts.direction ?? "all";
  const oldest = opts.hasMore ? auto[auto.length - 1]?.occurredAt : undefined;
  const extra: TimelineEntry[] = kind === "mail" || kind === "missed" ? [] : manual
    .filter((m) => direction === "all" || m.direction === direction)
    .map((m): TimelineEntry => ({
      id: `manual-${m.id}`, kind: "call", direction: m.direction, status: "answered", occurredAt: m.recorded_at ?? m.created_at, subject: null, webLink: null, hasAttachments: false,
      counterpart: m.counterpart_phone_e164 ?? "", durationSeconds: m.duration_seconds, recordingState: "available", removedAtProvider: false, account: null, manual: true,
    }))
    .filter((m) => oldest === undefined || Date.parse(m.occurredAt) >= Date.parse(oldest));
  return [...auto, ...extra].sort((a, b) => { const x = Date.parse(a.occurredAt), y = Date.parse(b.occurredAt); return x < y ? 1 : x > y ? -1 : a.id.localeCompare(b.id); });
}

export function statusLabel(i: Pick<TimelineEntry, "kind" | "status" | "direction">): string {
  if (i.kind === "mail") return i.status === "sent" ? "Mail verzonden" : "Mail ontvangen";
  if (i.status === "missed") return "Gemiste oproep";
  return i.direction === "outbound" ? "Uitgaand gesprek" : "Inkomend gesprek";
}

export function formatDuration(seconds: number | null | undefined): string | null {
  if (seconds == null || seconds < 0) return null;
  const m = Math.floor(seconds / 60), s = seconds % 60;
  return m ? `${m} min ${String(s).padStart(2, "0")} s` : `${s} s`;
}
