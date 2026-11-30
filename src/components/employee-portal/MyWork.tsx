import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { CalendarDays, Camera, ChevronRight, Clock, FolderOpen, Mail, Timer, Users } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { formatWorked, summarizeHours } from "@/lib/employee-portal";
import { clockMyself, getMyHoursWindow, getMyWork } from "@/lib/employee-portal.functions";
import { useEmployeeCrews, usePortalSections } from "@/lib/use-role";
import { PortalNotice, PortalShell, errorText, portalKeys, timeOf } from "./shared";

/** Monday 00:00 of this week up to next Monday, in device time. */
function thisWeek(now: Date) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7);
  return { from: start.toISOString(), to: end.toISOString() };
}

function Tile({ to, icon, title, text }: { to: "/kalender" | "/mijn-uren" | "/mijn-documenten" | "/nieuwsbrieven" | "/klanten" | "/fotos"; icon: ReactNode; title: string; text: string }) {
  return (
    <Link to={to} className="grid min-h-16 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border bg-card p-4 transition-colors hover:border-primary">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">{icon}</span>
      <span className="min-w-0">
        <span className="block font-bold">{title}</span>
        <span className="block text-sm text-muted-foreground">{text}</span>
      </span>
      <ChevronRight className="size-5 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  );
}

export function MyWork() {
  const qc = useQueryClient();
  const fetchWork = useServerFn(getMyWork);
  const fetchHours = useServerFn(getMyHoursWindow);
  const clock = useServerFn(clockMyself);
  const sections = usePortalSections();
  const { activeCrewId, allowedCrews } = useEmployeeCrews();
  const week = thisWeek(new Date());

  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork(), refetchInterval: 60_000 });
  const ready = work.data?.status === "ok";
  const hours = useQuery({
    queryKey: portalKeys.hours(week.from, week.to),
    queryFn: () => fetchHours({ data: week }),
    enabled: ready,
    refetchInterval: 60_000,
  });

  const tik = useMutation({
    mutationFn: (action: "in" | "out") => clock({ data: { action } }),
    onSuccess: (res) => {
      toast.success(res.action === "in" ? `Ingetikt om ${timeOf(res.clockIn)}` : `Uitgetikt om ${timeOf(res.clockOut ?? new Date().toISOString())}`);
    },
    onError: (error) => toast.error(errorText(error, "Tikken mislukt. Probeer opnieuw.")),
    // Also after a refusal: another device (the PIN terminal) may have changed the state.
    onSettled: () => qc.invalidateQueries({ queryKey: ["employee-portal"] }),
  });

  if (work.isPending) return <PortalShell title="Mijn werk"><PortalNotice kind="loading" /></PortalShell>;
  if (work.isError) return <PortalShell title="Mijn werk"><PortalNotice kind="error" /></PortalShell>;
  if (work.data.status !== "ok") return <PortalShell title="Mijn werk"><PortalNotice kind={work.data.status} /></PortalShell>;

  const { name, openClockIn } = work.data;
  const clockedIn = openClockIn !== null;
  const weekTotal = hours.data ? summarizeHours(hours.data, Date.now()).totalMs : null;
  const activeCrew = allowedCrews.find((c) => c.id === activeCrewId);

  return (
    <PortalShell title="Mijn werk" intro={`Dag ${name}. Hier vind je alles wat voor jou bestemd is.`}>
      <section aria-labelledby="tikklok-titel" className="space-y-3 rounded-lg border-2 border-primary bg-card p-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
          <div className="min-w-0">
            <h2 id="tikklok-titel" className="flex items-center gap-2 text-base font-bold"><Clock className="size-4 shrink-0" />Tikklok</h2>
            <p role="status" className="mt-1 text-sm">
              {clockedIn ? <>Je bent <strong>ingetikt</strong> sinds {timeOf(openClockIn)}.</> : <>Je bent <strong>niet ingetikt</strong>.</>}
            </p>
          </div>
          {weekTotal !== null && (
            <p className="shrink-0 text-right text-xs text-muted-foreground">
              Deze week<br /><span className="font-mono text-base font-bold text-foreground">{formatWorked(weekTotal)}</span>
            </p>
          )}
        </div>
        <Button
          type="button"
          size="lg"
          variant={clockedIn ? "secondary" : "default"}
          className="h-16 w-full text-xl font-black uppercase"
          disabled={tik.isPending}
          onClick={() => tik.mutate(clockedIn ? "out" : "in")}
        >
          {tik.isPending ? "Even geduld…" : clockedIn ? "Tik uit" : "Tik in"}
        </Button>
      </section>

      <nav aria-label="Mijn werk" className="space-y-2">
        {sections.tasks && (
          <Tile
            to="/kalender"
            icon={<CalendarDays className="size-5" />}
            title="Mijn taken"
            text={activeCrew ? `Taken van ${activeCrew.name} uitvoeren` : "Kies bovenaan je actieve ploeg om je taken te zien"}
          />
        )}
        <Tile to="/mijn-uren" icon={<Timer className="size-5" />} title="Mijn uren" text="Je in- en uittikken per dag en per maand" />
        <Tile to="/mijn-documenten" icon={<FolderOpen className="size-5" />} title="Mijn documenten" text="Je contract en de documenten die met jou gedeeld zijn" />
      </nav>

      {!sections.tasks && (
        <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
          Je bent aan geen ploeg gekoppeld. Taken worden door de beheerder aangemaakt en aan een ploeg toegewezen.
        </p>
      )}

      {sections.marketing && (
        <nav aria-label="Marketing" className="space-y-2">
          <h2 className="pt-2 text-xs font-bold uppercase tracking-wider text-muted-foreground">Marketing</h2>
          <Tile to="/nieuwsbrieven" icon={<Mail className="size-5" />} title="Nieuwsbrieven" text="Nieuwsbrieven voorbereiden" />
          <Tile to="/klanten" icon={<Users className="size-5" />} title="Klanten" text="Klantgegevens voor marketing" />
          <Tile to="/fotos" icon={<Camera className="size-5" />} title="Foto's" text="Foto's van interventies" />
        </nav>
      )}
    </PortalShell>
  );
}
