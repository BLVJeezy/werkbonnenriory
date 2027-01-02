import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, Clock, Info, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { shiftMonth } from "@/lib/employee-portal";
import { clockTime, dayShort, type ClockEntry, type CorrectionTarget, type ReportWarning } from "@/lib/tikklok/clock-checks";
import { ABSENCE_LABEL, hoursBoth, hoursDecimal, hoursMinutes, monthTitle, reportLegend, WEEK_STATUS_LABEL, type MonthReport, type ReportDay, type ReportWeek, type WeekStatus } from "@/lib/tikklok/month-report";
import { contractorLegend } from "@/lib/tikklok/contractor-month";
import { ContractorCards, ContractorGrid, ContractorTotals, DAYS, GRID_HEAD, type DayAction } from "./contractor-month";
import { useDayEditing } from "./time-entry-dialog";
import { getMonthReport } from "@/lib/tikklok/month-report.functions";

const TONE: Record<WeekStatus, string> = {
  ok: "bg-paid text-paid-foreground", short: "bg-overdue text-overdue-foreground", check: "bg-warning/15 text-foreground ring-2 ring-inset ring-warning",
  running: "bg-muted text-foreground", upcoming: "bg-muted text-muted-foreground", none: "bg-muted text-muted-foreground",
};
const ICON: Record<WeekStatus, typeof Clock> = { ok: CheckCircle2, short: CircleAlert, check: AlertTriangle, running: Clock, upcoming: Clock, none: Info };
const TARGET: Record<Exclude<CorrectionTarget, "entry">, string> = { requests: "Naar Aanvragen", staff: "Naar Personeel", overtime: "Naar Overuren", incidents: "Naar Vaststellingen" };
const weekday = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

function Row({ label, minutes, className = "" }: { label: string; minutes: number | null; className?: string }) {
  return (
    <div className={`flex flex-wrap justify-between gap-x-1 ${className}`}>
      <dt>{label}</dt>
      <dd className="ml-auto whitespace-nowrap text-right tabular-nums">{minutes == null ? <span aria-label="nog niet bepaald">—</span> : <><span className="font-semibold">{hoursDecimal(minutes)}</span> · {hoursMinutes(minutes)}</>}</dd>
    </div>
  );
}

function DayFigures({ day, weekly }: { day: ReportDay; weekly: boolean }) {
  const quiet = weekly ? "text-muted-foreground" : "";
  return (
    <>
      <dl className="space-y-0.5">
        <Row label="Te werken" minutes={day.scheduledMinutes} />
        <Row label="Gewerkt" minutes={day.timing === "future" && !day.workedMinutes ? null : day.workedMinutes} />
        {!!day.overMinutes && <Row label={weekly ? "Dag meer" : "Overuren"} minutes={day.overMinutes} className={quiet || "text-success"} />}
        {!!day.shortMinutes && <Row label={weekly ? "Dag minder" : "Te weinig"} minutes={day.shortMinutes} className={quiet || "text-overdue-foreground"} />}
        {day.coveredMinutes > 0 && <Row label="Gedekt" minutes={day.coveredMinutes} />}
      </dl>
      {day.labels.map((l) => <p key={l.text} className={`mt-1 break-words ${l.tone === "muted" ? "text-muted-foreground" : "font-semibold"}`}>{l.text}</p>)}
      {day.workingSince && <p className="mt-1">Nu aan het werk sinds {clockTime(day.workingSince)}</p>}
    </>
  );
}

function WeekFigures({ week }: { week: ReportWeek }) {
  const Icon = ICON[week.status];
  return (
    <>
      <p className="font-bold">Week {week.isoWeek} <span className="font-normal">({week.isoYear})</span></p>
      <p className="my-1 flex items-center gap-1 font-bold"><Icon className="size-3.5 shrink-0" aria-hidden />{WEEK_STATUS_LABEL[week.status]}</p>
      {week.partial && <p>Volledige week, ma–zo:</p>}
      <dl className="space-y-0.5">
        {week.full.scheduledMinutes == null && week.contractMinutes != null ? <Row label="Contract per week" minutes={week.contractMinutes} /> : <Row label="Te werken" minutes={week.full.scheduledMinutes} />}
        <Row label="Gewerkt" minutes={week.full.workedMinutes} />
        {week.full.coveredMinutes > 0 && <Row label="Gedekt" minutes={week.full.coveredMinutes} />}
        <Row label={week.historical ? "Historische overuren" : "Overuren"} minutes={week.overMinutes} />
        <Row label={week.historical ? "Historisch te weinig" : "Te weinig"} minutes={week.shortMinutes} />
        {week.extraMinutes > 0 && <Row label="Toegevoegd" minutes={week.extraMinutes} />}
        {week.recoveredMinutes > 0 && <Row label="Teruggenomen" minutes={week.recoveredMinutes} />}
        {week.paidMinutes > 0 && <Row label="Uitbetaald" minutes={week.paidMinutes} />}
      </dl>
      {week.partial && <p className="mt-1">Waarvan in deze maand: {hoursBoth(week.inMonth.workedMinutes)} gewerkt</p>}
      {week.explained && <p className="mt-1">Tekort verklaard</p>}
      {week.notes.map((n) => <p key={n} className="mt-1">{n}</p>)}
    </>
  );
}

const needsCheck = (report: MonthReport, day: ReportDay) => day.warningIds.some((id) => report.warnings.some((w) => w.id === id && w.level === "check"));

/** Kalender van maandag tot zondag met het weektotaal; op het scherm en op papier dezelfde. */
function MonthGrid({ report, dayAction }: { report: MonthReport; dayAction?: DayAction | undefined }) {
  const weekly = report.mode === "weekly";
  return (
    <table className="w-full table-fixed border-collapse text-[11px] leading-snug">
      <caption className="sr-only">Uren van {report.employee.name} in {monthTitle(report.month)}</caption>
      <thead><tr>{DAYS.map((d) => <th key={d} scope="col" className="border bg-muted px-1.5 py-1 text-left">{d}</th>)}<th scope="col" className="w-[15%] border bg-muted px-1.5 py-1 text-left">Weektotaal</th></tr></thead>
      <tbody>
        {report.weeks.map((week) => (
          <tr key={week.weekStart} data-week={week.weekStart} data-status={week.status} className="break-inside-avoid align-top">
            {week.days.map((day) => {
              const check = needsCheck(report, day);
              return (
                <td key={day.date} data-day={day.date} className={`border px-1.5 py-1 ${check ? "bg-warning/15 ring-2 ring-inset ring-warning" : day.inMonth ? "" : "bg-muted/60 text-muted-foreground"}`}>
                  <p className={GRID_HEAD(!!dayAction)}>
                    <span>{Number(day.date.slice(8))}{!day.inMonth && `/${day.date.slice(5, 7)}`}{day.timing === "today" && " · vandaag"}</span>
                    {check && <span data-check className="inline-flex items-center gap-0.5"><AlertTriangle className="size-3.5" aria-hidden />Nakijken</span>}
                    {dayAction?.(day)}
                  </p>
                  <DayFigures day={day} weekly={weekly} />
                </td>
              );
            })}
            <td className={`border px-1.5 py-1 ${TONE[week.status]}`}><WeekFigures week={week} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Zelfde gegevens als dagkaarten, voor een smal scherm. */
function MonthCards({ report, dayAction }: { report: MonthReport; dayAction?: DayAction | undefined }) {
  return (
    <div className="space-y-6">
      {report.weeks.map((week) => (
        <section key={week.weekStart} aria-label={`Week ${week.isoWeek}`} className="space-y-2">
          <div className={`rounded-lg p-3 text-sm ${TONE[week.status]}`}><WeekFigures week={week} /></div>
          <ul className="divide-y rounded-lg border">
            {week.days.map((day) => {
              const check = needsCheck(report, day);
              return (
                <li key={day.date} className={`p-3 text-sm ${check ? "bg-warning/15" : day.inMonth ? "" : "bg-muted/60 text-muted-foreground"}`}>
                  <p className="mb-1 flex flex-wrap items-center justify-between gap-2 font-bold">
                    <span>{DAYS[weekday(day.date)]} {dayShort(day.date).slice(0, 5)}{day.timing === "today" && " · vandaag"}{!day.inMonth && " · andere maand"}</span>
                    {check && <span className="inline-flex items-center gap-1"><AlertTriangle className="size-4" aria-hidden />Nakijken</span>}
                    {dayAction?.(day)}
                  </p>
                  <DayFigures day={day} weekly={report.mode === "weekly"} />
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function MonthTotals({ report }: { report: MonthReport }) {
  const t = report.month_totals;
  const items: [string, number | null][] = [
    ["Te werken", t.scheduledMinutes], ["Gewerkt", t.workedMinutes], ["Gedekte afwezigheid", t.coveredMinutes],
    ["Overuren deze maand", t.overMinutes], ["Te weinig deze maand (afgesloten weken)", t.shortMinutes], ["Openstaande overuren nu", report.balance?.balanceMinutes ?? null],
  ];
  return (
    <div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="maandtotalen">
        {items.map(([label, minutes]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="tabular-nums"><span className="block text-lg font-bold">{minutes == null ? "—" : hoursDecimal(minutes)}</span>{minutes != null && <span className="block text-sm">{hoursMinutes(minutes)}</span>}</dd>
          </div>
        ))}
      </dl>
      {t.coveredByKind.length > 0 && <p className="mt-2 text-sm text-muted-foreground">Gedekt: {t.coveredByKind.map((k) => `${ABSENCE_LABEL[k.kind].toLowerCase()} ${hoursBoth(k.minutes)}`).join(", ")}.</p>}
      {report.sources.length > 0 && <ul className="mt-2 text-sm" aria-label="Bron van de te werken uren" data-testid="contractbron">{report.sources.map((s) => <li key={s}>{s}</li>)}</ul>}
      {report.historicalNote && <p className="mt-2 rounded-md border p-2 text-sm" data-testid="historische-berekening">{report.historicalNote}</p>}
      {t.excludedWeeks.length > 0 && <p className="mt-2 text-sm">Nog niet meegeteld in overuren en tekort: week {t.excludedWeeks.join(", ")}, omdat daar nog iets open staat.</p>}
      {report.provisional && <p className="mt-2 text-sm font-semibold">Voorlopig: er is nog iets na te kijken. Totalen en saldo passen zich aan zodra je het verbetert.</p>}
    </div>
  );
}

/** Meldingen met de juiste dag en een rechtstreekse weg naar de correctie. */
export function WarningList({ warnings, entries, name, entryActions, onGo }: {
  warnings: (ReportWarning & { employeeName?: string })[];
  entries: ClockEntry[];
  name?: string;
  entryActions?: (entry: ClockEntry, warning: ReportWarning & { employeeName?: string }) => ReactNode;
  onGo?: (target: Exclude<CorrectionTarget, "entry">) => void;
}) {
  if (!warnings.length) return null;
  return (
    <ul className="divide-y" aria-label={name ?? "Meldingen"}>
      {warnings.map((w) => {
        const from = w.days[0], to = w.days.at(-1), target = w.target;
        return (
          <li key={`${w.employeeName ?? ""}${w.id}`} className="py-3 text-sm">
            <p className="flex items-start gap-2">
              {w.level === "check" ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden /> : <Info className="mt-0.5 size-4 shrink-0" aria-hidden />}
              <span className="min-w-0"><strong>{w.level === "check" ? "Na te kijken" : "Ter info"}{w.employeeName && ` · ${w.employeeName}`}{from && to && ` · ${from === to ? dayShort(from) : `${dayShort(from)} t/m ${dayShort(to)}`}`}</strong> <span className="block break-words">{w.text}</span></span>
            </p>
            {entryActions && target === "entry" && (
              <ul className="no-print ml-6 mt-1 space-y-1">
                {entries.filter((e) => w.entryIds.includes(e.id)).map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center gap-x-2">
                    <span>{dayShort(new Date(e.clock_in).toLocaleDateString("en-CA", { timeZone: "Europe/Brussels" }))} {clockTime(e.clock_in)}–{e.clock_out ? clockTime(e.clock_out) : "open"}</span>
                    {entryActions(e, w)}
                  </li>
                ))}
              </ul>
            )}
            {onGo && target && target !== "entry" && <Button type="button" variant="outline" size="sm" className="no-print ml-6 mt-2" onClick={() => onGo(target)}>{TARGET[target]}</Button>}
          </li>
        );
      })}
    </ul>
  );
}

type Loaded = Awaited<ReturnType<typeof getMonthReport>>;

function PrintSheet({ loaded, onDone }: { loaded: Loaded; onDone: () => void }) {
  const { report } = loaded;
  useEffect(() => {
    window.addEventListener("afterprint", onDone);
    const frame = requestAnimationFrame(() => window.print());
    return () => { cancelAnimationFrame(frame); window.removeEventListener("afterprint", onDone); };
  }, [onDone]);
  return createPortal(
    <div className="month-print" data-testid="month-print">
      <h1>Uittreksel {monthTitle(report.month)} — {report.employee.name}</h1>
      <p>Opgemaakt op {dayShort(report.today)} om {clockTime(report.generatedAt)}</p>
      {loaded.kind === "contractor" ? <><ContractorTotals report={loaded.report} /><ContractorGrid report={loaded.report} /></> : <><MonthTotals report={loaded.report} /><MonthGrid report={loaded.report} /></>}
      {report.warnings.length > 0 && <section><h2>Meldingen</h2><WarningList warnings={report.warnings} entries={report.entries} /></section>}
      {legendOf(loaded).map((t) => <p key={t}>{t}</p>)}
    </div>,
    document.body,
  );
}

const legendOf = (loaded: Loaded) => (loaded.kind === "contractor" ? contractorLegend(loaded.report.month) : reportLegend(loaded.report));

export const monthReportKey = (employeeId: string, month: string) => ["tikklok:monthReport", employeeId, month];

export function MonthReportPanel({ employeeId, employees, month, onMonth, onEmployee, entryActions, onGo, shownWarnings }: {
  employeeId: string;
  employees: { id: string; name: string }[];
  month: string;
  onMonth: (month: string) => void;
  onEmployee: (id: string) => void;
  entryActions: (entry: ClockEntry, name: string) => ReactNode;
  onGo: (target: Exclude<CorrectionTarget, "entry">) => void;
  /** Meldingen van een onderaannemer die al boven het rooster staan, met de weg naar de correctie. */
  shownWarnings: string[];
}) {
  const fetchReport = useServerFn(getMonthReport);
  const [printing, setPrinting] = useState<Loaded | null>(null);
  const [done] = useState(() => () => setPrinting(null));
  const query = useQuery({
    queryKey: monthReportKey(employeeId, month),
    queryFn: () => fetchReport({ data: { employeeId, month } }),
    enabled: /^\d{4}-\d{2}$/.test(month),
    refetchInterval: 10_000, refetchOnWindowFocus: true, refetchOnMount: "always",
  });
  const loaded = query.data, report = loaded?.report;
  const listed = report?.warnings.filter((w) => loaded?.kind === "employee" || !shownWarnings.includes(w.id)) ?? [];
  const index = employees.findIndex((e) => e.id === employeeId);
  const { dayAction, dialog } = useDayEditing({ id: employeeId, name: employees[index]?.name ?? "" }, report?.entries ?? []);
  const step = (delta: number) => { const next = employees[index + delta]; if (next) onEmployee(next.id); };
  return (
    <Card className="p-4 sm:p-6" role="region" aria-label="Maandrooster">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-lg font-semibold">Maandrooster {monthTitle(month)}</h3>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" aria-label="Vorige medewerker" disabled={index <= 0} onClick={() => step(-1)}><ChevronLeft className="size-4" /></Button>
            <span className="min-w-0 truncate font-medium">{employees[index]?.name}</span>
            <Button type="button" variant="ghost" size="icon" aria-label="Volgende medewerker" disabled={index < 0 || index >= employees.length - 1} onClick={() => step(1)}><ChevronRight className="size-4" /></Button>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button type="button" variant="outline" size="icon" aria-label="Vorige maand" onClick={() => onMonth(shiftMonth(month, -1))}><ChevronLeft className="size-4" /></Button>
          <div><Label htmlFor="maandrooster-maand">Maand</Label><Input id="maandrooster-maand" type="month" className="w-44" value={month} onChange={(e) => { if (/^\d{4}-\d{2}$/.test(e.target.value)) onMonth(e.target.value); }} /></div>
          <Button type="button" variant="outline" size="icon" aria-label="Volgende maand" onClick={() => onMonth(shiftMonth(month, 1))}><ChevronRight className="size-4" /></Button>
          <Button type="button" variant="secondary" disabled={!loaded} onClick={() => loaded && setPrinting(loaded)}><Printer className="mr-1 size-4" />Afdrukken</Button>
        </div>
      </div>
      {query.isError && <div role="alert" className="mb-4 text-sm text-destructive"><p>{query.error instanceof Error ? query.error.message : "Het maandrooster kon niet worden geladen"}{report && " De cijfers hieronder kunnen verouderd zijn."}</p><Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => query.refetch()}>Opnieuw proberen</Button></div>}
      {query.isPending && <p role="status" className="text-sm text-muted-foreground">Maandrooster laden…</p>}
      {loaded && report && (
        <div className="space-y-5">
          {loaded.kind === "contractor" ? <ContractorTotals report={loaded.report} /> : <MonthTotals report={loaded.report} />}
          {listed.length > 0 && <div className={`rounded-lg border px-4 ${report.provisional ? "border-destructive" : ""}`}><WarningList warnings={listed} entries={report.entries} entryActions={(entry) => entryActions(entry, report.employee.name)} onGo={onGo} /></div>}
          <div className="hidden overflow-x-auto lg:block"><div className={loaded.kind === "contractor" ? "min-w-[860px]" : "min-w-[960px]"}>{loaded.kind === "contractor" ? <ContractorGrid report={loaded.report} dayAction={dayAction} /> : <MonthGrid report={loaded.report} dayAction={dayAction} />}</div></div>
          <div className="lg:hidden">{loaded.kind === "contractor" ? <ContractorCards report={loaded.report} dayAction={dayAction} /> : <MonthCards report={loaded.report} dayAction={dayAction} />}</div>
          <div className="space-y-1 text-xs text-muted-foreground">{legendOf(loaded).map((t) => <p key={t}>{t}</p>)}</div>
        </div>
      )}
      {dialog}
      {printing && <PrintSheet loaded={printing} onDone={done} />}
    </Card>
  );
}
