import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CalendarClock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  END_DAY_NOTE,
  ENTITLEMENT_ROLES,
  ENTITLEMENT_ROLE_KEYS,
  GRANT_STATUS_LABEL,
  ROLE_GRANTS_NOT_READY,
  brusselsDay,
  formatGrantPeriod,
  grantPeriodProblem,
  isEntitlementRole,
  shortDay,
  slotLabel,
  type EntitlementRole,
  type GrantStatus,
  type PlanningSnapshot,
  type RoleEvent,
  type RoleGrant,
} from "@/lib/role-grants";
import { getRoleGrants, getRoleHistory, grantEmployeeRole, revokeEmployeeRole } from "@/lib/role-grants.functions";

const allKey = ["tk_role_grants", "all"] as const;
const historyKey = (employeeId: string) => ["tk_role_grants", "history", employeeId] as const;
const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);
const moment = (iso: string) => new Date(iso).toLocaleString("nl-BE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });

const STATUS_STYLE: Record<GrantStatus, string> = {
  active: "border-primary bg-primary text-primary-foreground",
  scheduled: "border-primary bg-primary/10 text-foreground",
  expired: "border-border bg-muted text-muted-foreground",
  revoked: "border-destructive bg-destructive/10 text-destructive",
};

export function StatusBadge({ status }: { status: GrantStatus }) {
  return <span className={`inline-block shrink-0 rounded border px-1.5 py-0.5 text-xs font-bold uppercase ${STATUS_STYLE[status]}`}>{GRANT_STATUS_LABEL[status]}</span>;
}

/** One line for the button: the grant that matters most right now for this employee. */
export function grantHeadline(grants: RoleGrant[]): string | null {
  const active = grants.find((g) => g.status === "active");
  if (active && isEntitlementRole(active.role)) return `${ENTITLEMENT_ROLES[active.role].label} actief t.e.m. ${shortDay(active.ends_on)}`;
  const next = grants.filter((g) => g.status === "scheduled").sort((a, b) => a.starts_on.localeCompare(b.starts_on))[0];
  if (next && isEntitlementRole(next.role)) return `${ENTITLEMENT_ROLES[next.role].label} gepland vanaf ${shortDay(next.starts_on)}`;
  return null;
}

/** Admin-only entry in the employee manager: temporary extra roles with a start and an end day. */
export function RoleGrants({ employeeId, employeeName, hasLogin, active }: { employeeId: string; employeeName: string; hasLogin: boolean; active: boolean }) {
  const [open, setOpen] = useState(false);
  const load = useServerFn(getRoleGrants);
  const all = useQuery({ queryKey: allKey, queryFn: () => load({ data: { employeeId: null } }) });
  const mine = (all.data?.grants ?? []).filter((g) => g.employee_id === employeeId);
  const headline = grantHeadline(mine);
  return <>
    <Button type="button" variant={headline ? "default" : "outline"} size="sm" onClick={() => setOpen(true)}>
      <CalendarClock className="size-4" />{headline ?? "Tijdelijke rollen"}
    </Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Tijdelijke rollen van {employeeName}</DialogTitle>
          <DialogDescription>Een extra rol geldt alleen tussen de begin- en einddag die je kiest en stopt daarna vanzelf. Ze geeft nooit beheerders- of personeelsrechten.</DialogDescription>
        </DialogHeader>
        {open && (all.isPending ? <p role="status">Laden…</p>
          : all.isError ? <p role="alert" className="text-sm text-destructive">{errorText(all.error, "Rollen konden niet geladen worden.")}</p>
          : !all.data.ready ? <p role="alert" className="text-sm text-destructive">{ROLE_GRANTS_NOT_READY}</p>
          : <div className="space-y-6">
              {ENTITLEMENT_ROLE_KEYS.map((role) => (
                <RoleSection key={role} role={role} employeeId={employeeId} employeeName={employeeName} grants={mine.filter((g) => g.role === role)} canGrant={hasLogin && active}
                  blocked={!active ? "Deze medewerker is niet actief." : !hasLogin ? "Maak eerst een persoonlijke login aan voor deze medewerker." : null} />
              ))}
              <History employeeId={employeeId} />
            </div>)}
      </DialogContent>
    </Dialog>
  </>;
}

function RoleSection({ role, employeeId, employeeName, grants, canGrant, blocked }: { role: EntitlementRole; employeeId: string; employeeName: string; grants: RoleGrant[]; canGrant: boolean; blocked: string | null }) {
  const info = ENTITLEMENT_ROLES[role];
  const qc = useQueryClient();
  const grantFn = useServerFn(grantEmployeeRole);
  const revokeFn = useServerFn(revokeEmployeeRole);
  const today = brusselsDay();
  const [startsOn, setStartsOn] = useState(today);
  const [endsOn, setEndsOn] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const problem = endsOn ? grantPeriodProblem(startsOn, endsOn, today) : null;
  const refresh = () => qc.invalidateQueries({ queryKey: ["tk_role_grants"] });

  const grant = useMutation({
    mutationFn: () => grantFn({ data: { employeeId, role, startsOn, endsOn } }),
    onSuccess: () => { toast.success(`${info.label} toegekend aan ${employeeName}`); setEndsOn(""); },
    onError: (e) => toast.error(errorText(e, "Toekennen mislukt")),
    onSettled: refresh,
  });
  const revoke = useMutation({
    mutationFn: (grantId: string) => revokeFn({ data: { grantId } }),
    onSuccess: () => { toast.success(`${info.label} van ${employeeName} ingetrokken`); setConfirmRevoke(null); },
    onError: (e) => toast.error(errorText(e, "Intrekken mislukt")),
    onSettled: refresh,
  });

  return (
    <section aria-labelledby={`rol-${role}`} className="space-y-3">
      <div>
        <h3 id={`rol-${role}`} className="font-bold">{info.label}</h3>
        <p className="text-sm text-muted-foreground">{info.summary}</p>
      </div>
      <div className="grid gap-3 text-xs sm:grid-cols-2">
        <div><p className="font-bold">Mag wel</p><ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">{info.can.map((c) => <li key={c}>{c}</li>)}</ul></div>
        <div><p className="font-bold">Mag niet</p><ul className="list-disc space-y-0.5 pl-4 text-muted-foreground">{info.cannot.map((c) => <li key={c}>{c}</li>)}</ul></div>
      </div>

      {grants.length === 0 ? <p className="text-sm text-muted-foreground">Nog nooit toegekend.</p> : (
        <ul className="divide-y rounded-md border" aria-label={`Toekenningen ${info.label}`}>
          {grants.map((g) => (
            <li key={g.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 p-3">
              <div className="min-w-0 space-y-1">
                <StatusBadge status={g.status} />
                <p className="break-words text-sm">{formatGrantPeriod(g.starts_on, g.ends_on)}</p>
                {g.status === "revoked" && g.revoked_at && <p className="text-xs text-muted-foreground">Ingetrokken op {moment(g.revoked_at)}{g.revoke_reason ? ` — ${g.revoke_reason}` : ""}</p>}
              </div>
              {(g.status === "active" || g.status === "scheduled") && (
                confirmRevoke === g.id
                  ? <div className="flex shrink-0 flex-col gap-1">
                      <Button type="button" size="sm" variant="destructive" disabled={revoke.isPending} onClick={() => revoke.mutate(g.id)}>Ja, nu intrekken</Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setConfirmRevoke(null)}>Annuleren</Button>
                    </div>
                  : <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => setConfirmRevoke(g.id)}>Intrekken</Button>
              )}
            </li>
          ))}
        </ul>
      )}

      <form className="space-y-3 rounded-md border bg-muted/40 p-3" onSubmit={(e) => { e.preventDefault(); if (canGrant && endsOn && !problem) grant.mutate(); }}>
        <p className="text-sm font-bold">{info.label} toekennen</p>
        {blocked && <p role="alert" className="text-sm text-destructive">{blocked}</p>}
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0 space-y-1">
            <Label htmlFor={`van-${role}-${employeeId}`}>Begindatum</Label>
            <Input id={`van-${role}-${employeeId}`} type="date" value={startsOn} disabled={!canGrant} onChange={(e) => setStartsOn(e.target.value)} />
          </div>
          <div className="min-w-0 space-y-1">
            <Label htmlFor={`tot-${role}-${employeeId}`}>Einddatum (inbegrepen)</Label>
            <Input id={`tot-${role}-${employeeId}`} type="date" value={endsOn} min={startsOn > today ? startsOn : today} disabled={!canGrant} onChange={(e) => setEndsOn(e.target.value)} />
          </div>
        </div>
        {problem ? <p role="alert" className="text-sm text-destructive">{problem}</p>
          : endsOn ? <p role="status" className="text-sm">Geldig {formatGrantPeriod(startsOn, endsOn)}. {END_DAY_NOTE}</p>
          : <p className="text-xs text-muted-foreground">{END_DAY_NOTE}</p>}
        <Button type="submit" size="sm" disabled={!canGrant || !endsOn || !!problem || grant.isPending}>{grant.isPending ? "Bezig…" : `${info.label} toekennen`}</Button>
      </form>
    </section>
  );
}

const EVENT_LABEL: Record<RoleEvent["action"], string> = {
  granted: "Toegekend door de beheerder",
  revoked: "Ingetrokken door de beheerder",
  auto_revoked: "Automatisch ingetrokken",
};

const snapshotText = (s: PlanningSnapshot, crew: string | null) =>
  [s.scheduled_date ? shortDay(s.scheduled_date) : "geen dag", slotLabel(s.scheduled_from, s.scheduled_until), crew ?? "geen ploeg"].filter(Boolean).join(" · ");

function History({ employeeId }: { employeeId: string }) {
  const load = useServerFn(getRoleHistory);
  const history = useQuery({ queryKey: historyKey(employeeId), queryFn: () => load({ data: { employeeId } }) });
  if (history.isPending) return <p role="status" className="text-sm">Historiek laden…</p>;
  if (history.isError) return <p role="alert" className="text-sm text-destructive">Historiek kon niet geladen worden.</p>;
  const { events, moves } = history.data;
  return (
    <section aria-labelledby="rol-historiek" className="space-y-2">
      <h3 id="rol-historiek" className="font-bold">Historiek</h3>
      {events.length === 0 ? <p className="text-sm text-muted-foreground">Nog geen wijzigingen.</p> : (
        <ol className="space-y-1.5 text-sm">
          {events.map((e) => (
            <li key={e.id} className="break-words">
              <span className="font-mono text-xs text-muted-foreground">{moment(e.created_at)}</span><br />
              {EVENT_LABEL[e.action]}: {isEntitlementRole(e.role) ? ENTITLEMENT_ROLES[e.role].label : e.role} {formatGrantPeriod(e.starts_on, e.ends_on)}{e.detail ? ` (${e.detail})` : ""}
            </li>
          ))}
        </ol>
      )}
      {moves.length > 0 && <>
        <h4 className="pt-2 text-sm font-bold">Laatste verplaatsingen door deze medewerker</h4>
        <ol className="space-y-1.5 text-sm">
          {moves.map((m) => (
            <li key={m.id} className="break-words">
              <span className="font-mono text-xs text-muted-foreground">{moment(m.created_at)}</span><br />
              {m.customer_name ?? "Verwijderde taak"}: {snapshotText(m.before, m.before_crew)} → {snapshotText(m.after, m.after_crew)}
            </li>
          ))}
        </ol>
      </>}
    </section>
  );
}
