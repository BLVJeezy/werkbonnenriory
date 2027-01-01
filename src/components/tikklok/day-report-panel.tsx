import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getClockDayReport } from "@/lib/tikklok/cutover.functions";
import { addDays, brusselsDay, correctionSummary, dayReport, dayTraceCsv, weekBasis } from "@/lib/tikklok/day-report";
import { deliverFile } from "@/lib/tikklok/file-download";

const hm = (minutes: number) => `${Math.floor(minutes / 60)} u ${String(minutes % 60).padStart(2, "0")}`;
const dayNl = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("nl-BE", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const ABSENCE: Record<string, string> = { vacation: "Verlof", sick: "Ziekte", unpaid: "Onbetaald verlof", other: "Afwezig" };

export function DayReportPanel() {
  const today = brusselsDay(Date.now());
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const fetchReport = useServerFn(getClockDayReport);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const q = useQuery({ queryKey: ["tikklok:day-report", from, to], queryFn: () => fetchReport({ data: { from, to } }), enabled: valid });
  const view = useMemo(() => {
    if (!q.data) return null;
    const names = new Map(q.data.employees.map((e) => [e.id, e.name]));
    const report = dayReport(q.data.entries, { from, to });
    return { names, report, weeks: weekBasis(q.data.entries), corrections: correctionSummary(q.data.requests, q.data.entries), absences: q.data.absences.filter((a) => a.status === "approved") };
  }, [q.data, from, to]);
  const name = (id: string) => view?.names.get(id) ?? id;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold">Dagrapport</h2>
        <p className="mt-1 text-sm text-muted-foreground">Gewerkte minuten per kalenderdag in Belgische tijd. Een registratie over middernacht wordt per dag getoond; voor het loon telt ze volledig in de week waarin ze begon. Overuren worden per week vergeleken, nooit per dag.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-[auto_auto_minmax(0,1fr)] sm:items-end">
        <div className="space-y-2"><Label htmlFor="dag-van">Van</Label><Input id="dag-van" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="space-y-2"><Label htmlFor="dag-tot">Tot en met</Label><Input id="dag-tot" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <div>
          <Button variant="outline" disabled={!q.data} onClick={() => q.data && void deliverFile(new Blob([dayTraceCsv(q.data.entries, { from, to })], { type: "text/csv;charset=utf-8" }), `tikklok-dagrapport-${from}-${to}.csv`)}>
            <Download className="mr-1 size-4" /> CSV met registratienummers
          </Button>
        </div>
      </div>
      {!valid && <p role="alert" className="text-sm text-destructive">Kies een geldige periode.</p>}
      {q.isPending && valid && <p role="status" className="text-sm">Laden…</p>}
      {q.isError && <p role="alert" className="text-sm text-destructive">{q.error instanceof Error ? q.error.message : "Het dagrapport kon niet worden geladen"}</p>}
      {view && (
        <>
          {view.report.open.length > 0 && (
            <section aria-label="Open registraties" className="rounded-lg border border-destructive p-3">
              <p className="font-semibold">Open registraties: nog geen einde, tellen niet mee</p>
              <ul className="mt-2 space-y-1 text-sm">
                {view.report.open.map((o) => <li key={o.entryId}>{name(o.employeeId)} · ingetikt {new Date(o.clockIn).toLocaleString("nl-BE", { timeZone: "Europe/Brussels", dateStyle: "short", timeStyle: "short" })}</li>)}
              </ul>
            </section>
          )}
          <section aria-label="Gewerkte minuten per dag">
            {view.report.rows.length === 0 ? <p className="text-sm">Geen gewerkte uren in deze periode.</p> : (
              <ul className="divide-y">
                {view.report.rows.map((r) => (
                  <li key={`${r.employeeId}|${r.day}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-2 text-sm">
                    <span className="min-w-0"><strong className="block truncate">{name(r.employeeId)}</strong><span className="text-muted-foreground">{dayNl(r.day)} · {r.entryIds.length} {r.entryIds.length === 1 ? "registratie" : "registraties"}</span></span>
                    <span className="shrink-0 text-right font-mono"><strong>{hm(r.minutes)}</strong>{r.carriedInMinutes > 0 && <span className="block text-xs text-muted-foreground">waarvan {r.carriedInMinutes} min van de vorige dag</span>}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-label="Loonbasis per week">
            <h3 className="font-semibold">Loonbasis per week (maandag–zondag)</h3>
            <ul className="mt-2 divide-y">
              {view.weeks.map((w) => (
                <li key={`${w.employeeId}|${w.weekStart}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-2 text-sm">
                  <span className="min-w-0 truncate">{name(w.employeeId)} · week van {dayNl(w.weekStart)}</span>
                  <span className="shrink-0 font-mono">{hm(w.minutes)}</span>
                </li>
              ))}
            </ul>
          </section>
          {(view.corrections.pending.length > 0 || view.absences.length > 0) && (
            <section aria-label="Niet meegeteld" className="space-y-3">
              <h3 className="font-semibold">Niet als gewerkt meegeteld</h3>
              {view.corrections.pending.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {view.corrections.pending.map((p) => <li key={p.id}>Correctieverzoek in behandeling · {name(p.employeeId)} · {dayNl(p.day)} · {hm(p.minutes)}</li>)}
                </ul>
              )}
              {view.absences.length > 0 && (
                <ul className="space-y-1 text-sm">
                  {view.absences.map((a) => <li key={a.id}>{ABSENCE[a.absence_type] ?? "Afwezig"} · {name(a.employee_id)} · {dayNl(a.starts_on)}{a.ends_on !== a.starts_on ? ` t/m ${dayNl(a.ends_on)}` : ""}</li>)}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
