import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatWorked, monthWindow, shiftMonth, summarizeHours } from "@/lib/employee-portal";
import { getMyHoursWindow, getMyWork } from "@/lib/employee-portal.functions";
import { PortalNotice, PortalShell, portalKeys, timeOf } from "./shared";

const currentMonth = () => shiftMonth(`${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, "0")}`, 0);
const monthLabel = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, 1).toLocaleDateString("nl-BE", { month: "long", year: "numeric" });
};
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long" });

export function MyHours() {
  const fetchWork = useServerFn(getMyWork);
  const fetchHours = useServerFn(getMyHoursWindow);
  const [month, setMonth] = useState(currentMonth);
  const window = monthWindow(month);

  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork() });
  const hours = useQuery({
    queryKey: portalKeys.hours(window.from, window.to),
    queryFn: () => fetchHours({ data: window }),
    enabled: work.data?.status === "ok",
  });

  if (work.isPending) return <PortalShell title="Mijn uren" back><PortalNotice kind="loading" /></PortalShell>;
  if (work.isError) return <PortalShell title="Mijn uren" back><PortalNotice kind="error" /></PortalShell>;
  if (work.data.status !== "ok") return <PortalShell title="Mijn uren" back><PortalNotice kind={work.data.status} /></PortalShell>;

  const summary = hours.data ? summarizeHours(hours.data, Date.now()) : null;
  const isCurrent = month === currentMonth();

  return (
    <PortalShell title="Mijn uren" intro="Je geregistreerde in- en uittikken. Klopt er iets niet, meld het aan de beheerder." back>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border bg-card p-2">
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Vorige maand" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
          <ChevronLeft className="size-5" />
        </Button>
        <div className="min-w-0 text-center">
          <p className="truncate font-bold capitalize">{monthLabel(month)}</p>
          <p className="font-mono text-sm text-muted-foreground">{summary ? `Totaal ${formatWorked(summary.totalMs)}` : "…"}</p>
        </div>
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Volgende maand" disabled={isCurrent} onClick={() => setMonth((m) => shiftMonth(m, 1))}>
          <ChevronRight className="size-5" />
        </Button>
      </div>

      {hours.isPending && <PortalNotice kind="loading" />}
      {hours.isError && <PortalNotice kind="error" />}
      {summary && summary.days.length === 0 && <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Geen uren geregistreerd in deze maand.</p>}
      {summary && summary.days.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card">
          {summary.days.map((day) => (
            <li key={day.day} className="space-y-1 p-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
                <span className="truncate font-semibold capitalize">{dayLabel(day.day)}</span>
                <span className="shrink-0 font-mono font-bold">{formatWorked(day.ms)}</span>
              </div>
              <ul className="space-y-0.5 text-sm text-muted-foreground">
                {day.entries.map((entry) => (
                  <li key={entry.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                    <span>{timeOf(entry.clock_in)} – {entry.clock_out ? timeOf(entry.clock_out) : <strong className="text-primary">loopt nog</strong>}</span>
                    <span className="shrink-0 font-mono">{formatWorked(entry.ms)}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </PortalShell>
  );
}
