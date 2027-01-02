import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { Briefcase, Cake, CalendarDays, CalendarOff, ChevronLeft, ChevronRight, HeartPulse, PartyPopper } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { currentPortalMonth, shiftMonth } from "@/lib/employee-portal";
import { getMyWork } from "@/lib/employee-portal.functions";
import { daysBetween } from "@/lib/tikklok/clock-checks";
import { monthGrid, monthTitle } from "@/lib/tikklok/month-report";
import { brusselsDay } from "@/lib/tikklok/overtime-rules";
import { getMyAgenda } from "@/lib/tikklok/my-portal.functions";
import type { AgendaItem } from "@/lib/tikklok/my-portal.server";
import { LeaveDialog, rangeText, RequestList, SickDialog, type Range, type SickForm } from "./Absence";
import { useMyBalance } from "./Balance";
import { PortalNotice, PortalShell, portalKeys, usePortalNow } from "./shared";

const WEEKDAYS = ["ma", "di", "wo", "do", "vr", "za", "zo"];
const KIND: Record<AgendaItem["kind"], { icon: typeof Cake; dot: string; label: string }> = {
  holiday: { icon: PartyPopper, dot: "bg-destructive", label: "Feestdag" },
  task: { icon: Briefcase, dot: "bg-primary", label: "Taak" }, event: { icon: CalendarDays, dot: "bg-foreground", label: "Agenda" },
  birthday: { icon: Cake, dot: "bg-success", label: "Verjaardag" }, absence: { icon: CalendarOff, dot: "bg-muted-foreground", label: "Afwezigheid" },
};
const longDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("nl-BE", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

function ItemDialog({ item, onClose }: { item: AgendaItem | null; onClose: () => void }) {
  return (
    <Dialog open={!!item} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        {item && <>
          <DialogHeader><DialogTitle className="break-words pr-6">{item.title}</DialogTitle><DialogDescription>{KIND[item.kind].label} · {longDay(item.date)}{item.time && ` · ${item.time}`}</DialogDescription></DialogHeader>
          {item.status && <p className="text-sm font-semibold">{item.status}</p>}
          {item.details.map((d) => <p key={d.label} className="text-sm"><span className="block text-xs text-muted-foreground">{d.label}</span>{d.value}</p>)}
          {item.body && <p className="whitespace-pre-wrap break-words text-sm">{item.body}</p>}
          {item.taskId && <Button asChild className="w-full"><Link to="/werkbonnen/$id" params={{ id: item.taskId }}>Taak openen</Link></Button>}
        </>}
      </DialogContent>
    </Dialog>
  );
}

export function MyCalendar() {
  const fetchWork = useServerFn(getMyWork);
  const fetchAgenda = useServerFn(getMyAgenda);
  const [month, setMonth] = useState(currentPortalMonth);
  const [range, setRange] = useState<Range | null>(null);
  const [item, setItem] = useState<AgendaItem | null>(null);
  const [leave, setLeave] = useState<Range | null>(null);
  const [sick, setSick] = useState<SickForm | null>(null);
  const today = brusselsDay(usePortalNow());
  const { gridStart, gridEnd } = monthGrid(month);
  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork() });
  const ready = work.data?.status === "ok";
  const agenda = useQuery({ queryKey: portalKeys.agenda(gridStart, gridEnd), queryFn: () => fetchAgenda({ data: { from: gridStart, to: gridEnd } }), enabled: ready, refetchInterval: 30_000 });
  const balance = useMyBalance(ready);

  const shell = (kind: "loading" | "error" | "none" | "unavailable") => <PortalShell title="Mijn kalender" back><PortalNotice kind={kind} /></PortalShell>;
  if (work.isPending) return shell("loading");
  if (work.isError) return shell("error");
  if (work.data.status !== "ok") return shell(work.data.status);
  if (agenda.data?.kind === "contractor") return <PortalShell title="Mijn kalender" back><p className="rounded-lg border bg-card p-4 text-sm">De kalender en verlofaanvragen zijn er voor vaste medewerkers. Je uren vind je bij Mijn uren.</p></PortalShell>;

  const items = agenda.data?.kind === "employee" ? agenda.data.items : [];
  const on = (day: string) => items.filter((i) => i.date === day);
  // Eerste tik kiest een dag, een latere dag maakt er een periode van, daarna begint de keuze opnieuw.
  const pick = (day: string) => setRange((r) => (r && r.from === r.to && day > r.from ? { from: r.from, to: day } : { from: day, to: day }));
  const picked = range ?? { from: today, to: today };
  const listed = range ? items.filter((i) => i.date >= range.from && i.date <= range.to) : on(today);
  const open = (i: AgendaItem) => setItem(i);

  return (
    <PortalShell title="Mijn kalender" intro="Tik een dag aan, of een eerste en laatste dag, om verlof te vragen. Tik een taak of activiteit aan voor de details." back wide>
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 rounded-lg border bg-card p-2">
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Vorige maand" onClick={() => setMonth((m) => shiftMonth(m, -1))}><ChevronLeft className="size-5" /></Button>
        <p className="truncate text-center font-bold capitalize" aria-live="polite">{monthTitle(month)}</p>
        <Button type="button" variant="outline" size="icon" className="size-11" aria-label="Volgende maand" onClick={() => setMonth((m) => shiftMonth(m, 1))}><ChevronRight className="size-5" /></Button>
      </div>
      {agenda.isError && <div role="alert" className="rounded-lg border bg-card p-4 text-sm"><p>Je agenda kon niet geladen worden. Je kunt wel verlof aanvragen.</p><Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => agenda.refetch()}>Opnieuw proberen</Button></div>}
      <div className="overflow-hidden rounded-lg border bg-card" role="group" aria-label={`Kalender ${monthTitle(month)}`} aria-busy={agenda.isPending}>
        <div className="grid grid-cols-7 border-b bg-muted text-center text-xs font-semibold">{WEEKDAYS.map((d) => <span key={d} className="py-2">{d}</span>)}</div>
        <div className="grid grid-cols-7">
          {daysBetween(gridStart, gridEnd).map((day) => {
            const mine = on(day), chosen = !!range && day >= range.from && day <= range.to;
            return (
              <div key={day} data-day={day} className={`min-w-0 border-b border-r p-0.5 [&:nth-child(7n)]:border-r-0 sm:min-h-24 ${chosen ? "bg-primary/15" : day.startsWith(month) ? "" : "bg-muted/50 text-muted-foreground"}`}>
                <button type="button" aria-pressed={chosen} aria-label={`${longDay(day)}${mine.filter((i) => i.kind === "holiday").map((i) => `, ${i.title}`).join("")}${mine.length ? `, ${mine.length} ${mine.length === 1 ? "item" : "items"}` : ""}`} onClick={() => pick(day)} className="flex min-h-12 w-full flex-col items-center gap-1 rounded-md pt-1 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:min-h-8 sm:items-start sm:px-1">
                  <span className={`flex size-7 items-center justify-center rounded-full ${day === today ? "bg-primary font-bold text-primary-foreground" : ""}`}>{Number(day.slice(8))}</span>
                  <span className="flex h-1.5 gap-0.5 sm:hidden" aria-hidden>{[...new Set(mine.map((i) => i.kind))].map((k) => <span key={k} className={`size-1.5 rounded-full ${KIND[k].dot}`} />)}</span>
                </button>
                <div className="hidden space-y-0.5 sm:block">
                  {mine.slice(0, 3).map((i) => <button key={i.id} type="button" onClick={() => open(i)} className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left text-xs text-foreground hover:bg-muted"><span className={`size-1.5 shrink-0 rounded-full ${KIND[i.kind].dot}`} aria-hidden /><span className="truncate">{i.time && `${i.time.slice(0, 5)} `}{i.title}</span></button>)}
                  {mine.length > 3 && <button type="button" onClick={() => setRange({ from: day, to: day })} className="px-1 text-xs font-semibold text-foreground underline">nog {mine.length - 3}</button>}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {items.some((i) => i.kind === "holiday" && i.date.startsWith(month)) && (
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="feestdagen"><PartyPopper className="size-4 shrink-0" aria-hidden />{items.filter((i) => i.kind === "holiday" && i.date.startsWith(month)).map((i) => <span key={i.id}><strong>{i.title}</strong> {longDay(i.date)}</span>)}</p>
      )}

      <section aria-label="Gekozen dagen" className="space-y-3 rounded-lg border bg-card p-4">
        <h2 className="font-bold">{range ? rangeText(range) : `Vandaag, ${longDay(today)}`}</h2>
        <div className="grid gap-2 sm:grid-cols-2">
          <Button type="button" className="h-11" onClick={() => setLeave(picked)}><CalendarOff className="mr-2 size-4" />Verlof aanvragen</Button>
          <Button type="button" variant="outline" className="h-11" onClick={() => setSick({ ...picked, mode: "report" })}><HeartPulse className="mr-2 size-4" />Ziek melden</Button>
        </div>
        {listed.length === 0 ? <p className="text-sm text-muted-foreground">{agenda.isPending ? "Agenda laden…" : agenda.isError ? "" : "Niets gepland."}</p> : (
          <ul className="divide-y" aria-label="Agenda van de gekozen dagen">
            {listed.map((i) => { const Icon = KIND[i.kind].icon; return (
              <li key={i.id}><button type="button" onClick={() => open(i)} className="grid min-h-12 w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-2 text-left text-sm hover:bg-muted">
                <Icon className="size-4 shrink-0" aria-hidden /><span className="min-w-0"><span className="block truncate font-semibold">{i.title}</span><span className="block text-xs text-muted-foreground">{KIND[i.kind].label}{range && range.from !== range.to && ` · ${rangeText({ from: i.date, to: i.date })}`}{i.time && ` · ${i.time}`}{i.status && ` · ${i.status}`}</span></span><ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              </button></li>
            ); })}
          </ul>
        )}
      </section>

      <section aria-labelledby="aanvragen-titel" className="rounded-lg border bg-card p-4">
        <h2 id="aanvragen-titel" className="font-bold">Mijn aanvragen</h2>
        {balance.isError && <p role="alert" className="text-sm">Je aanvragen konden niet geladen worden.</p>}
        {balance.data?.kind === "employee" && <RequestList requests={balance.data.requests} onSick={setSick} />}
      </section>

      <ItemDialog item={item} onClose={() => setItem(null)} />
      <LeaveDialog range={leave} onClose={() => setLeave(null)} />
      <SickDialog form={sick} onClose={() => setSick(null)} />
    </PortalShell>
  );
}
