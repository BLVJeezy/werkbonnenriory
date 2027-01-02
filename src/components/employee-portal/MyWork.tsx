import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Bell, CalendarClock, CalendarDays, CalendarRange, Camera, ChevronRight, Clock, FolderOpen, Gift, HeartPulse, Mail, Timer, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { currentPortalWeek, formatWorked, summarizeHours } from "@/lib/employee-portal";
import { endDayText, myClockButton } from "@/lib/clock-access";
import { clockMyself, getMyHoursWindow, getMyWork } from "@/lib/employee-portal.functions";
import { useEmployeeCrews, usePortalSections } from "@/lib/use-role";
import { brusselsDay } from "@/lib/tikklok/overtime-rules";
import { RequestList, SickDialog, type SickForm } from "./Absence";
import { BalanceCard, staffPart, useMyBalance } from "./Balance";
import { PortalNotice, PortalShell, errorText, portalKeys, timeOf, usePortalNow } from "./shared";

function Tile({ to, icon, title, text }: { to: "/kalender" | "/planning" | "/meldingen" | "/mijn-kalender" | "/mijn-uren" | "/mijn-documenten" | "/rondbrengen" | "/nieuwsbrieven" | "/klanten" | "/fotos"; icon: ReactNode; title: string; text: string }) {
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
  const clockFn = useServerFn(clockMyself);
  const sections = usePortalSections();
  const { activeCrewId, allowedCrews } = useEmployeeCrews();
  const now = usePortalNow();
  const week = currentPortalWeek(new Date(now));

  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork(), refetchInterval: 10_000 });
  const ready = work.data?.status === "ok";
  const hours = useQuery({
    queryKey: portalKeys.hours(week.from, week.to),
    queryFn: () => fetchHours({ data: week }),
    enabled: ready,
    refetchInterval: 10_000,
  });

  const balance = useMyBalance(ready);
  const staff = staffPart(balance.data);
  const [sick, setSick] = useState<SickForm | null>(null);

  const tik = useMutation({
    mutationFn: (action: "in" | "out") => clockFn({ data: { action } }),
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

  const { name, openClockIn, clock } = work.data;
  const clockedIn = openClockIn !== null;
  const button = myClockButton(clock, clockedIn);
  const weekTotal = hours.data ? summarizeHours(hours.data, now).totalMs : null;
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
        {button.action && (
          <Button
            type="button"
            size="lg"
            variant={button.action === "out" ? "secondary" : "default"}
            className="h-16 w-full text-xl font-black uppercase"
            disabled={tik.isPending}
            onClick={() => button.action && tik.mutate(button.action)}
          >
            {tik.isPending ? "Even geduld…" : button.action === "out" ? "Tik uit" : "Tik in"}
          </Button>
        )}
        {button.reason && <p role="note" className="text-sm text-muted-foreground">{button.reason}</p>}
        <Link to="/mijn-uren" className="inline-flex min-h-9 items-center text-sm font-semibold underline">Vergeten te tikken?</Link>
        {button.action && clock.endsOn && <p className="text-xs text-muted-foreground">Tikken met je eigen login kan {endDayText(clock.endsOn).replace("tot je het intrekt", "")}.</p>}
      </section>

      {balance.isError && <p role="alert" className="rounded-lg border bg-card p-4 text-sm">Je overuren en aanvragen konden niet geladen worden. Probeer het later opnieuw.</p>}
      {staff && <BalanceCard balance={staff.balance} />}

      {staff && (
        <section aria-labelledby="ziek-titel" className="space-y-3 rounded-lg border bg-card p-4">
          <h2 id="ziek-titel" className="flex items-center gap-2 font-bold"><HeartPulse className="size-4 shrink-0" />Ziek</h2>
          <div className="grid gap-2 min-[420px]:grid-cols-2">
            {([["report", "Ziek melden"], ["note", "Ziektebriefje doorgeven"]] as const).map(([mode, label]) => <Button key={mode} type="button" variant="outline" className="h-11" onClick={() => { const today = brusselsDay(Date.now()); setSick({ from: today, to: today, mode }); }}>{label}</Button>)}
          </div>
          {staff.requests.some((r) => r.type === "sick") && <RequestList requests={staff.requests.filter((r) => r.type === "sick").slice(0, 3)} only="sick" onSick={setSick} />}
          <SickDialog form={sick} onClose={() => setSick(null)} />
        </section>
      )}

      <nav aria-label="Mijn werk" className="space-y-2">
        {staff && <Tile to="/mijn-kalender" icon={<CalendarRange className="size-5" />} title="Mijn kalender" text="Verlof aanvragen, je taken en activiteiten" />}
        {sections.tasks && (
          <Tile
            to="/kalender"
            icon={<CalendarDays className="size-5" />}
            title="Mijn taken"
            text={activeCrew ? `Taken van ${activeCrew.name} uitvoeren` : "Kies bovenaan je actieve ploeg om je taken te zien"}
          />
        )}
        {sections.planning && (
          <Tile to="/planning" icon={<CalendarClock className="size-5" />} title="Planning" text="Tijdelijk: bestaande taken inplannen en verplaatsen" />
        )}
        <Tile to="/meldingen" icon={<Bell className="size-5" />} title="Meldingen" text="Berichten van je werkgever en herinneringen uit de agenda" />
        <Tile to="/mijn-uren" icon={<Timer className="size-5" />} title="Mijn uren" text="Je in- en uittikken, en vergeten uren aanvragen" />
        <Tile to="/mijn-documenten" icon={<FolderOpen className="size-5" />} title="Mijn dossier" text="Je gegevens, contract, loon en documenten" />
        <Tile to="/rondbrengen" icon={<Gift className="size-5" />} title="Rondbrengen" text="Lijsten die jij rondbrengt: route openen en afvinken" />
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
