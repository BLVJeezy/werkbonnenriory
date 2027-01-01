import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AlertTriangle, Check, FileText, X } from "lucide-react";
import { refreshHours } from "@/lib/tikklok/hours-queries";
import { LEAVE_LABEL } from "@/lib/tikklok/leave";
import { getSickNoteUrl, listLeaveRequests, reviewLeaveRequest, type LeaveRequestRow } from "@/lib/tikklok/admin.functions";

const formatDate = (value: string) => new Date(value).toLocaleDateString("nl-BE");

/** Aantal verlofaanvragen en ziektebriefjes dat op een beslissing wacht. */
export function PendingLeaveCount() {
  const list = useServerFn(listLeaveRequests);
  const { data } = useQuery({ queryKey: ["tikklok:leaveRequests", "pending"], queryFn: () => list({ data: { status: "pending" } }) as Promise<LeaveRequestRow[]>, refetchInterval: 30_000 });
  if (!data?.length) return null;
  return <span className="ml-1.5 rounded-full bg-primary px-1.5 text-xs font-bold text-primary-foreground" aria-label={`${data.length} te beoordelen`}>{data.length}</span>;
}

export function LeaveRequestsPanel() {
  const qc = useQueryClient();
  const list = useServerFn(listLeaveRequests);
  const review = useServerFn(reviewLeaveRequest);
  const [filter, setFilter] = useState<"pending" | "approved" | "rejected" | "all">("pending");
  const fetchNote = useServerFn(getSickNoteUrl);
  /** Wat de beheerder nog moet bevestigen voor een aanvraag goedgekeurd wordt. */
  const [confirm, setConfirm] = useState<Record<string, string[]>>({});
  const openNote = useMutation({
    mutationFn: (documentId: string) => fetchNote({ data: { documentId } }),
    onSuccess: ({ url }) => { const a = document.createElement("a"); a.href = url; a.rel = "noopener"; a.click(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Ziektebriefje kon niet worden geopend"),
  });
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});

  const reqQ = useQuery({
    queryKey: ["tikklok:leaveRequests", filter],
    queryFn: () => list({ data: { status: filter } }) as Promise<LeaveRequestRow[]>,
    refetchInterval: 30_000,
  });

  const reviewM = useMutation({
    mutationFn: (vars: { id: string; action: "approve" | "reject"; confirmed?: boolean }) =>
      review({ data: { id: vars.id, action: vars.action, confirmed: vars.confirmed === true, review_note: reviewNote[vars.id] ?? "" } }),
    onSuccess: (d, vars) => {
      if (!d.ok) { setConfirm((c) => ({ ...c, [vars.id]: d.warnings })); return; }
      setConfirm(({ [vars.id]: _done, ...rest }) => rest);
      toast.success(vars.action === "approve" ? "Aanvraag goedgekeurd" : "Aanvraag afgewezen");
      qc.invalidateQueries({ queryKey: ["tikklok:leaveRequests"] });
      qc.invalidateQueries({ queryKey: ["tikklok:sickNotes"] });
      qc.invalidateQueries({ queryKey: ["tikklok:dossier"] });
      refreshHours(qc);
      setReviewNote((n) => {
        const next = { ...n };
        delete next[vars.id];
        return next;
      });
    },
    onError: (e: any) => toast.error(e?.message ?? "Actie mislukt"),
  });

  const rows = reqQ.data ?? [];

  return (
    <Card className="p-6">
      <div className="flex items-center justify-between gap-4 mb-4 flex-wrap">
        <div>
          <h2 className="font-semibold text-lg">Vakantie, recuperatie & ziekte</h2>
          <p className="text-sm text-muted-foreground">
            Aanvragen, ziekmeldingen en ziektebriefjes van vast personeel. Bij goedkeuring komt de periode automatisch in het dossier als afwezigheid.
          </p>
        </div>
        <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
          <SelectTrigger className="w-48"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="pending">In behandeling</SelectItem>
            <SelectItem value="approved">Goedgekeurd</SelectItem>
            <SelectItem value="rejected">Afgewezen</SelectItem>
            <SelectItem value="all">Alle</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {reqQ.isLoading ? (
        <p className="text-sm text-muted-foreground">Laden…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Geen aanvragen gevonden.</p>
      ) : (
        <div className="space-y-3">
          {rows.map((r) => (
            <div key={r.id} className="border rounded-lg p-4">
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <div className="font-medium">{r.employee_name}</div>
                  <div className="text-sm text-muted-foreground">
                    {LEAVE_LABEL[r.request_type] ?? r.request_type} · {formatDate(r.starts_on)} t/m {formatDate(r.ends_on)}
                    {r.hours != null ? ` · ${r.hours} u` : ""}
                  </div>
                  {r.request_type === "sick" && <div className="text-sm">{r.plannedDays ? `${r.plannedDays.length} geplande ${r.plannedDays.length === 1 ? "werkdag" : "werkdagen"}${r.plannedDays.length ? `: ${r.plannedDays.slice(0, 10).map(formatDate).join(", ")}${r.plannedDays.length > 10 ? " …" : ""}` : ""}` : "Werkdagen onbekend: het rooster staat niet volledig in het dossier"}{r.documents.length === 0 && " · nog geen briefje"}</div>}
                  <div className="text-xs text-muted-foreground mt-1">Ingediend {formatDate(r.created_at)}</div>
                  {r.note && <div className="text-sm mt-2">"{r.note}"</div>}
                  {r.status !== "pending" && r.review_note && (
                    <div className="text-xs italic mt-2">Reactie: {r.review_note}</div>
                  )}
                </div>
                <div className="text-xs uppercase font-semibold">
                  {r.status === "pending" ? "In behandeling" : r.status === "approved" ? "Goedgekeurd" : "Afgewezen"}
                </div>
              </div>
              {r.documents.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {r.documents.map((d) => (
                    <Button key={d.id} type="button" size="sm" variant="outline" disabled={openNote.isPending} onClick={() => openNote.mutate(d.id)}>
                      <FileText className="mr-1 h-4 w-4" /> {d.title} openen
                    </Button>
                  ))}
                </div>
              )}
              {r.status === "pending" && confirm[r.id] && (
                <div role="alert" className="mt-3 space-y-2 rounded-lg border border-warning bg-warning/15 p-3 text-sm">
                  <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4 shrink-0" aria-hidden /> Kijk dit na voor je goedkeurt</p>
                  <ul className="list-disc space-y-1 pl-5">{confirm[r.id]?.map((t) => <li key={t}>{t}</li>)}</ul>
                  <Button size="sm" disabled={reviewM.isPending} onClick={() => reviewM.mutate({ id: r.id, action: "approve", confirmed: true })}>Toch goedkeuren</Button>
                </div>
              )}
              {r.status === "pending" && (
                <div className="mt-3 space-y-2">
                  <Input
                    placeholder="Optionele reactie voor medewerker"
                    value={reviewNote[r.id] ?? ""}
                    onChange={(e) => setReviewNote((n) => ({ ...n, [r.id]: e.target.value }))}
                  />
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => reviewM.mutate({ id: r.id, action: "approve" })} disabled={reviewM.isPending}>
                      <Check className="h-4 w-4 mr-1" /> Goedkeuren
                    </Button>
                    <Button size="sm" variant="destructive" onClick={() => reviewM.mutate({ id: r.id, action: "reject" })} disabled={reviewM.isPending}>
                      <X className="h-4 w-4 mr-1" /> Afwijzen
                    </Button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
