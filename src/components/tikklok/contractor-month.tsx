import type { ReactNode } from "react";
import { AlertTriangle, CalendarDays, Info, Moon, PartyPopper, Sun } from "lucide-react";
import { clockTime, dayShort } from "@/lib/tikklok/clock-checks";
import { clockAndDecimal, registeredNote, WORK_PARTS, type ContractorDay, type ContractorMonth, type ContractorWeek, type WorkSplit } from "@/lib/tikklok/contractor-month";
import { hoursDecimal, hoursMinutes, monthTitle } from "@/lib/tikklok/month-report";

export const DAYS = ["Maandag", "Dinsdag", "Woensdag", "Donderdag", "Vrijdag", "Zaterdag", "Zondag"];
/** Met een knop erbij krijgt "Nakijken" een eigen regel, zodat niets buiten de smalle dag valt. */
export const GRID_HEAD = (action: boolean) => `mb-0.5 flex items-center justify-between font-bold ${action ? "flex-wrap [&>[data-check]]:order-last [&>[data-check]]:w-full" : ""}`;
/** Knop per dag, alleen voor de beheerder. */
export type DayAction = (day: { date: string; timing: string }) => ReactNode;
const ICON = { day: Sun, evening: Moon, weekend: CalendarDays, holiday: PartyPopper } as const;

/** Totaal in de twee notaties, met daaronder de soort uren. Alleen soorten met uren worden getoond. */
function Work({ split }: { split: WorkSplit }) {
  return (
    <dl className="space-y-0.5 tabular-nums">
      <div className="flex flex-wrap justify-between gap-x-1"><dt>uren en minuten</dt><dd className="ml-auto font-bold">{hoursMinutes(split.worked)}</dd></div>
      <div className="flex flex-wrap justify-between gap-x-1"><dt>decimale uren</dt><dd className="ml-auto whitespace-nowrap font-bold">{hoursDecimal(split.worked)}</dd></div>
      {split.worked > 0 && <p className="pt-0.5 text-muted-foreground">Tariefsoort</p>}
      {WORK_PARTS.filter(([, key]) => split[key]).map(([label, key]) => {
        const Icon = ICON[key];
        return <div key={key} data-soort={key} className={`flex flex-wrap justify-between gap-x-1 border-t pt-0.5 ${key === "day" ? "" : "font-semibold"}`}><dt className="inline-flex items-center gap-1"><Icon className="size-3 shrink-0" aria-hidden />{label}</dt><dd className="ml-auto whitespace-nowrap">{clockAndDecimal(split[key])}</dd></div>;
      })}
      {split.oldHoliday > 0 && <div data-soort="oldHoliday" className="flex flex-wrap justify-between gap-x-1 italic"><dt>waarvan feestdag</dt><dd className="ml-auto whitespace-nowrap">{clockAndDecimal(split.oldHoliday)}</dd></div>}
    </dl>
  );
}

function DayFigures({ day }: { day: ContractorDay }) {
  return (
    <>
      {day.worked > 0 ? <><p>Effectief gewerkt</p><Work split={day} /></> : day.timing !== "future" && !day.workingSince && <p className="text-muted-foreground">{day.check ? "Nog geen getelde uren" : "Niet gewerkt"}</p>}
      {day.holidays.map((h) => <p key={h} className="mt-1 flex items-center gap-1 font-semibold"><PartyPopper className="size-3 shrink-0" aria-hidden />{h}</p>)}
      {day.workingSince && <p className="mt-1">Nu aan het werk sinds {clockTime(day.workingSince)}</p>}
    </>
  );
}

function WeekFigures({ week }: { week: ContractorWeek }) {
  return (
    <>
      <p className="font-bold">Week {week.isoWeek} <span className="font-normal">({week.isoYear})</span></p>
      {week.check && <p className="my-1 flex items-center gap-1 font-bold"><AlertTriangle className="size-3.5 shrink-0" aria-hidden />Na te kijken</p>}
      <p className="mt-1">{week.partial ? "Gewerkt, volledige week ma–zo" : "Effectief gewerkt"}</p>
      <Work split={week.full} />
      {week.full.worked !== week.inMonth.worked && <div data-deel="maand" className="mt-2"><p>Waarvan in deze maand</p><Work split={week.inMonth} /></div>}
    </>
  );
}

const CHECK = "bg-warning/15 ring-2 ring-inset ring-warning";

/** Kalender van maandag tot zondag met het weektotaal; op het scherm en op papier dezelfde. */
export function ContractorGrid({ report, dayAction }: { report: ContractorMonth; dayAction?: DayAction | undefined }) {
  return (
    <table className="w-full table-fixed border-collapse text-[11px] leading-snug">
      <caption className="sr-only">Gewerkte uren van {report.employee.name} in {monthTitle(report.month)}</caption>
      <thead><tr>{DAYS.map((d) => <th key={d} scope="col" className="border bg-muted px-1.5 py-1 text-left">{d}</th>)}<th scope="col" className="w-[15%] border bg-muted px-1.5 py-1 text-left">Weektotaal</th></tr></thead>
      <tbody>
        {report.weeks.map((week) => (
          <tr key={week.weekStart} data-week={week.weekStart} className="break-inside-avoid align-top">
            {week.days.map((day) => (
              <td key={day.date} data-day={day.date} className={`border px-1.5 py-1 ${day.check ? CHECK : day.inMonth ? "" : "bg-muted/60 text-muted-foreground"}`}>
                <p className={GRID_HEAD(!!dayAction)}>
                  <span>{Number(day.date.slice(8))}{!day.inMonth && `/${day.date.slice(5, 7)}`}{day.timing === "today" && " · vandaag"}</span>
                  {day.check && <span data-check className="inline-flex items-center gap-0.5"><AlertTriangle className="size-3.5" aria-hidden />Nakijken</span>}
                  {dayAction?.(day)}
                </p>
                <DayFigures day={day} />
              </td>
            ))}
            <td className={`border px-1.5 py-1 ${week.check ? CHECK : "bg-muted"}`}><WeekFigures week={week} /></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Zelfde gegevens als dagkaarten, voor een smal scherm. */
export function ContractorCards({ report, dayAction }: { report: ContractorMonth; dayAction?: DayAction | undefined }) {
  return (
    <div className="space-y-6">
      {report.weeks.map((week) => (
        <section key={week.weekStart} aria-label={`Week ${week.isoWeek}`} className="space-y-2">
          <div className={`rounded-lg p-3 text-sm ${week.check ? CHECK : "bg-muted"}`}><WeekFigures week={week} /></div>
          <ul className="divide-y rounded-lg border">
            {week.days.map((day, i) => (
              <li key={day.date} data-dag={day.date} className={`p-3 text-sm ${day.check ? "bg-warning/15" : day.inMonth ? "" : "bg-muted/60 text-muted-foreground"}`}>
                <p className="mb-1 flex flex-wrap items-center justify-between gap-2 font-bold">
                  <span>{DAYS[i]} {dayShort(day.date).slice(0, 5)}{day.timing === "today" && " · vandaag"}{!day.inMonth && " · andere maand"}</span>
                  {day.check && <span className="inline-flex items-center gap-1"><AlertTriangle className="size-4" aria-hidden />Nakijken</span>}
                  {dayAction?.(day)}
                </p>
                <DayFigures day={day} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function ContractorTotals({ report }: { report: ContractorMonth }) {
  const t = report.totals, note = registeredNote(report);
  const items: [string, string, string?][] = [
    ["Effectief gewerkt", hoursMinutes(t.worked), "uren en minuten"], ["Effectief gewerkt", hoursDecimal(t.worked), "decimale uren"],
    ...WORK_PARTS.map(([label, key]): [string, string, string] => [`Tariefsoort ${label.toLowerCase()}`, hoursMinutes(t[key]), hoursDecimal(t[key])]),
    ...(t.oldHoliday ? [["Waarvan op een feestdag", hoursMinutes(t.oldHoliday), hoursDecimal(t.oldHoliday)] as [string, string, string]] : []),
  ];
  return (
    <div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="maandtotalen">
        {items.map(([label, value, unit]) => (
          <div key={label + unit} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="tabular-nums"><span className="block text-lg font-bold">{value}</span><span className="block text-sm">{unit}</span></dd>
          </div>
        ))}
      </dl>
      {note && <p className="mt-3 flex items-start gap-2 rounded-md border p-2 text-sm" data-testid="telling-per-registratie"><Info className="mt-0.5 size-4 shrink-0" aria-hidden />{note}</p>}
      {report.provisional && <p className="mt-2 text-sm font-semibold">Voorlopig: er is nog iets na te kijken. De totalen passen zich aan zodra de registratie verbeterd is.</p>}
    </div>
  );
}
