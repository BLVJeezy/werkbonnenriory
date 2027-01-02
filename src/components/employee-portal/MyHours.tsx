import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { currentPortalMonth, formatWorked, monthWindow, shiftMonth, summarizeHours } from "@/lib/employee-portal";
import { getMyHoursWindow, getMyWork } from "@/lib/employee-portal.functions";
import { checkClock } from "@/lib/tikklok/clock-checks";
import { BalanceCard, useMyBalance } from "./Balance";
import { ContractorHours } from "./ContractorHours";
import { HourRequests } from "./HourRequests";
import { PortalNotice, PortalShell, portalKeys, timeOf, usePortalNow } from "./shared";

const monthLabel = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, 1).toLocaleDateString("nl-BE", { month: "long", year: "numeric" });
};
const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long" });

export function MyHours() {
  const fetchWork = useServerFn(getMyWork);
  const fetchHours = useServerFn(getMyHoursWindow);
  const [month, setMonth] = useState(currentPortalMonth);
  const now = usePortalNow();
  const window = monthWindow(month);

  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork() });
  const hours = useQuery({
    queryKey: portalKeys.hours(window.from, window.to),
    queryFn: () => fetchHours({ data: window }),
    enabled: work.data?.status === "ok",
    refetchInterval: 10_000,
  });

  const balance = useMyBalance(work.data?.status === "ok");

  if (work.isPending) return <PortalShell title="Mijn uren" back><PortalNotice kind="loading" /></PortalShell>;
  if (work.isError) return <PortalShell title="Mijn uren" back><PortalNotice kind="error" /></PortalShell>;
  if (work.data.status !== "ok") return <PortalShell title="Mijn uren" back><PortalNotice kind={work.data.status} /></PortalShell>;

  const summary = hours.data ? summarizeHours(hours.data, now) : null;
  // Waarschuwen mag voor iedereen; alleen bij vaste medewerkers telt dubbele tijd één keer. Onderaannemers houden hun bestaande telling.
  const clock = hours.data ? checkClock(hours.data, now) : null;
  const double = balance.data?.kind === "employee" ? (clock?.counted ?? []).reduce((n, c) => n + c.rawMinutes - c.minutes, 0) * 60_000 : 0;
  // Een open registratie telt live door. Die tijd is voorlopig en staat apart; na 12 uur is het een vergeten uittik en telt ze niet.
  const live = (summary?.days ?? []).flatMap((d) => d.entries).filter((e) => e.open), liveMs = live.reduce((n, e) => n + e.ms, 0);
  const running = new Set(clock?.working.map((e) => e.id)), runningMs = live.filter((e) => running.has(e.id)).reduce((n, e) => n + e.ms, 0);
  const isCurrent = month === currentPortalMonth(new Date(now));

  return (
    <PortalShell title="Mijn uren" intro="Je geregistreerde in- en uittikken. Vergeten te tikken? Vraag die uren hier aan." back>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border bg-card p-2">
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Vorige maand" onClick={() => setMonth((m) => shiftMonth(m, -1))}>
          <ChevronLeft className="size-5" />
        </Button>
        <div className="min-w-0 text-center">
          <p className="truncate font-bold capitalize">{monthLabel(month)}</p>
          <p className="font-mono text-sm text-muted-foreground">{summary ? `Totaal ${formatWorked(summary.totalMs - liveMs - double)}` : "…"}</p>
          {live.length > 0 && <p className="text-xs text-muted-foreground" data-testid="voorlopig">{runningMs > 0 ? `Alleen afgesloten uren. Loopt nog: ${formatWorked(runningMs)} (voorlopig)` : "Alleen afgesloten uren. Een vergeten uittik telt nog niet mee."}</p>}
        </div>
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Volgende maand" disabled={isCurrent} onClick={() => setMonth((m) => shiftMonth(m, 1))}>
          <ChevronRight className="size-5" />
        </Button>
      </div>

      {balance.isError && <p role="alert" className="rounded-lg border bg-card p-4 text-sm">Je overuren konden niet geladen worden. Probeer het later opnieuw.</p>}
      {balance.data?.kind === "employee" && <BalanceCard balance={balance.data.balance} detail />}
      {clock && clock.warnings.length > 0 && (
        <div role="status" className="rounded-lg border border-warning bg-warning/15 p-4 text-sm">
          <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4 shrink-0" aria-hidden />Na te kijken: meld dit aan de beheerder</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">{clock.warnings.map((w) => <li key={w.id}>{w.days[0] && `${w.days[0].split("-").reverse().join("/")}: `}{w.text}</li>)}</ul>
          {double > 0 && <p className="mt-1">Dubbele tijd telt één keer in je maandtotaal.</p>}
        </div>
      )}

      {balance.data?.kind === "contractor" && <ContractorHours month={month} />}

      <HourRequests />

      {hours.isPending && <PortalNotice kind="loading" />}
      {hours.isError && <PortalNotice kind="error" />}
      {summary && summary.days.length === 0 && <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Geen uren geregistreerd in deze maand.</p>}
      {summary && summary.days.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card">
          {summary.days.map((day) => (
            <li key={day.day} className="space-y-1 p-3">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3">
                <span className="truncate font-semibold capitalize">{dayLabel(day.day)}</span>
                <span className="shrink-0 font-mono font-bold">{formatWorked(day.entries.reduce((n, e) => n + (e.open ? 0 : e.ms), 0))}</span>
              </div>
              <ul className="space-y-0.5 text-sm text-muted-foreground">
                {day.entries.map((entry) => (
                  <li key={entry.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
                    <span>{timeOf(entry.clock_in)} – {entry.clock_out ? timeOf(entry.clock_out) : <strong className="text-primary">{running.has(entry.id) ? "loopt nog" : "niet uitgetikt"}</strong>}</span>
                    <span className="shrink-0 font-mono">{!entry.open ? formatWorked(entry.ms) : running.has(entry.id) ? `${formatWorked(entry.ms)} voorlopig` : "telt nog niet"}</span>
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
