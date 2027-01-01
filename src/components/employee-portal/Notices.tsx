import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell, Cake, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BirthdayFireworks } from "@/components/tikklok/birthday-fireworks";
import { acknowledgeMyMessages, acknowledgeMyNotices, getMyNotices } from "@/lib/tikklok/notices.functions";
import type { StaffNotice } from "@/lib/tikklok/notice-rules";
import type { EmployeeMessage } from "@/lib/tikklok/notices.server";
import { PortalShell, errorText, portalKeys } from "./shared";

const idOf = (n: { key: string; date: string }) => `${n.key}|${n.date}`;
const moment = (iso: string) => new Date(iso).toLocaleString("nl-BE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });

/**
 * The notices of the signed-in employee. Its own query, separate from the clock and the hours:
 * a failure here never blocks tikking. It refreshes on a timer, when the tab becomes visible
 * again and when the window regains focus, so a notice acknowledged on another device
 * disappears here without a reload.
 */
export function useMyNotices(enabled = true) {
  const load = useServerFn(getMyNotices);
  const qc = useQueryClient();
  const query = useQuery({ queryKey: portalKeys.notices, queryFn: () => load(), enabled, refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false });
  useEffect(() => {
    if (!enabled) return;
    const wake = () => { if (document.visibilityState === "visible") void qc.invalidateQueries({ queryKey: portalKeys.notices }); };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    return () => { document.removeEventListener("visibilitychange", wake); window.removeEventListener("pageshow", wake); };
  }, [enabled, qc]);
  return query;
}

function useAcknowledge() {
  const ack = useServerFn(acknowledgeMyNotices);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: { key: string; date: string }[]) => ack({ data: { items } }),
    onError: (e) => toast.error(errorText(e, "Bevestigen mislukt. Probeer opnieuw.")),
    // Also after a failure: the other device may already have acknowledged it.
    onSettled: () => qc.invalidateQueries({ queryKey: portalKeys.notices }),
  });
}

function useReadMessage() {
  const ack = useServerFn(acknowledgeMyMessages);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => ack({ data: { ids: [id] } }),
    onError: (e) => toast.error(errorText(e, "Bevestigen mislukt. Probeer opnieuw.")),
    onSettled: () => qc.invalidateQueries({ queryKey: portalKeys.notices }),
  });
}

/** Eén bericht met een eigen leesbevestiging: niets wordt samen of vanzelf als gelezen gezet. */
function MessageItem({ message }: { message: EmployeeMessage }) {
  const read = useReadMessage();
  return (
    <div className="space-y-2">
      <p className="flex items-start gap-2 font-bold"><MessageSquare className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /><span className="min-w-0 break-words">{message.title}</span></p>
      <p className="whitespace-pre-wrap break-words text-sm">{message.body}</p>
      <p className="text-xs text-muted-foreground">{moment(message.created_at)} · {message.for_all ? "voor alle medewerkers" : "alleen voor jou"}</p>
      <Button type="button" size="sm" disabled={read.isPending} onClick={() => read.mutate(message.id)} aria-label={`${message.title} gelezen`}>{read.isPending ? "Bevestigen…" : "Gelezen"}</Button>
    </div>
  );
}

function NoticeText({ notice }: { notice: StaffNotice }) {
  return (
    <div className="min-w-0 space-y-1">
      <p className="flex items-start gap-2 font-bold">{notice.birthday ? <Cake className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : <Bell className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />}<span className="min-w-0 break-words">{notice.title}</span></p>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{notice.label}{notice.forAll ? " · voor alle medewerkers" : notice.birthday ? "" : " · alleen voor jou"}</p>
      {notice.body && <p className="whitespace-pre-wrap break-words text-sm">{notice.body}</p>}
    </div>
  );
}

/**
 * Pop-up for unread notices. "Later" closes it for this visit only (the notices stay in the
 * inbox); a notice that arrives afterwards opens it again, a snoozed one does not, so a failed
 * or postponed acknowledgement never loops.
 */
export function NoticeCenter({ enabled }: { enabled: boolean }) {
  const query = useMyNotices(enabled);
  const acknowledge = useAcknowledge();
  const [snoozed, setSnoozed] = useState<Set<string>>(() => new Set());
  const due = useMemo(() => (query.data?.due ?? []).filter((n) => !snoozed.has(idOf(n))), [query.data, snoozed]);
  const messages = (query.data?.messages?.unread ?? []).filter((m) => !snoozed.has(m.id));
  if (!enabled) return null;
  // Eerst de agenda van vandaag, daarna de berichten; nooit twee pop-ups over elkaar.
  if (due.length === 0) return messages.length === 0 ? null : (
    <Dialog open onOpenChange={(open) => { if (!open) setSnoozed((prev) => new Set([...prev, ...messages.map((m) => m.id)])); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>{messages.length === 1 ? "Bericht van je werkgever" : `${messages.length} berichten van je werkgever`}</DialogTitle><DialogDescription>Bevestig elk bericht dat je gelezen hebt. Je werkgever ziet die bevestiging.</DialogDescription></DialogHeader>
        <ul className="divide-y">{messages.map((m) => <li key={m.id} className="py-3 first:pt-0"><MessageItem message={m} /></li>)}</ul>
        <DialogFooter><Button type="button" variant="outline" onClick={() => setSnoozed((prev) => new Set([...prev, ...messages.map((m) => m.id)]))}>Later</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
  const snooze = () => setSnoozed((prev) => new Set([...prev, ...due.map(idOf)]));
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !acknowledge.isPending) snooze(); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{due.length === 1 ? "1 melding uit de agenda" : `${due.length} meldingen uit de agenda`}</DialogTitle>
          <DialogDescription>Druk op "Gelezen" om te bevestigen. Dat geldt meteen op al je toestellen.</DialogDescription>
        </DialogHeader>
        {due.some((n) => n.birthday) && <BirthdayFireworks />}
        <ul className="divide-y">{due.map((n) => <li key={idOf(n)} className="py-3 first:pt-0"><NoticeText notice={n} /></li>)}</ul>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={acknowledge.isPending} onClick={snooze}>Later</Button>
          <Button type="button" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate(due.map((n) => ({ key: n.key, date: n.date })))}>{acknowledge.isPending ? "Bevestigen…" : "Gelezen"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Inbox: everything still to acknowledge, and what was acknowledged before. */
export function MyNotices() {
  const query = useMyNotices();
  const acknowledge = useAcknowledge();
  return (
    <PortalShell title="Meldingen" intro="Berichten van je werkgever en herinneringen uit de personeelsagenda. Alleen in de app: je krijgt hiervoor geen mail of sms." back>
      {query.isPending ? <p role="status">Laden…</p>
        : query.isError ? <div className="space-y-2"><p role="alert" className="text-sm text-destructive">Meldingen konden niet geladen worden.</p><Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Opnieuw proberen</Button></div>
        : !query.data.employee ? <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Deze login is niet aan een actieve medewerker gekoppeld.</p>
        : <>
            {(query.data.messages?.unread.length ?? 0) > 0 && (
              <section aria-labelledby="berichten-open" className="space-y-2">
                <h2 id="berichten-open" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Berichten te lezen ({query.data.messages.unread.length})</h2>
                <ul className="space-y-2">{query.data.messages.unread.map((m) => <li key={m.id} className="rounded-lg border-2 border-primary bg-card p-4"><MessageItem message={m} /></li>)}</ul>
              </section>
            )}
            <section aria-labelledby="meldingen-open" className="space-y-2">
              <h2 id="meldingen-open" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Te lezen ({query.data.due.length})</h2>
              {query.data.due.length === 0 ? <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Geen nieuwe meldingen.</p> : (
                <ul className="space-y-2">
                  {query.data.due.map((n) => (
                    <li key={idOf(n)} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 rounded-lg border-2 border-primary bg-card p-4">
                      <NoticeText notice={n} />
                      <Button type="button" size="sm" className="shrink-0" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate([{ key: n.key, date: n.date }])}>Gelezen</Button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section aria-labelledby="meldingen-gelezen" className="space-y-2">
              <h2 id="meldingen-gelezen" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Al gelezen</h2>
              {query.data.history.length === 0 ? <p className="text-sm text-muted-foreground">Nog niets.</p> : (
                <ul className="divide-y rounded-lg border bg-card">
                  {query.data.history.map((h) => (
                    <li key={idOf(h)} className="p-3 text-sm">
                      <p className="break-words font-medium">{h.title}</p>
                      <p className="text-xs text-muted-foreground">{h.label} · gelezen op {moment(h.readAt)}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {(query.data.messages?.history.length ?? 0) > 0 && (
              <section aria-labelledby="berichten-gelezen" className="space-y-2">
                <h2 id="berichten-gelezen" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Gelezen berichten</h2>
                <ul className="divide-y rounded-lg border bg-card">{query.data.messages.history.map((m) => <li key={m.id}><details className="p-3 text-sm"><summary className="cursor-pointer break-words font-medium">{m.title}</summary><p className="mt-1 whitespace-pre-wrap break-words">{m.body}</p></details><p className="px-3 pb-3 text-xs text-muted-foreground">Gelezen op {m.read_at && moment(m.read_at)}</p></li>)}</ul>
              </section>
            )}
          </>}
    </PortalShell>
  );
}
