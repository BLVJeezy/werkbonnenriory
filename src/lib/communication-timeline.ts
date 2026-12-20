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

/** Manually kept recordings join the automatic items in one list, newest first. */
export function mergeTimeline(auto: readonly TimelineItem[], manual: readonly { id: string; direction: "inbound" | "outbound"; counterpart_phone_e164: string | null; duration_seconds: number | null; recorded_at: string | null; created_at: string }[]): TimelineEntry[] {
  const extra: TimelineEntry[] = manual.map((m) => ({
    id: `manual-${m.id}`, kind: "call", direction: m.direction, status: "answered", occurredAt: m.recorded_at ?? m.created_at, subject: null, webLink: null, hasAttachments: false,
    counterpart: m.counterpart_phone_e164 ?? "", durationSeconds: m.duration_seconds, recordingState: "available", removedAtProvider: false, account: null, manual: true,
  }));
  return [...auto, ...extra].sort((a, b) => (a.occurredAt < b.occurredAt ? 1 : a.occurredAt > b.occurredAt ? -1 : a.id.localeCompare(b.id)));
}

export function filterTimeline(items: readonly TimelineEntry[], kind: TimelineKindFilter, direction: TimelineDirectionFilter): TimelineEntry[] {
  return items.filter((i) => {
    if (direction !== "all" && i.direction !== direction) return false;
    if (kind === "mail") return i.kind === "mail";
    if (kind === "call") return i.kind === "call";
    if (kind === "missed") return i.status === "missed";
    if (kind === "recording") return i.recordingState !== "none";
    return true;
  });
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
