import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FolderOpen } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DocumentShareList } from "@/components/tikklok/document-shares";
import { getEmployeeSharingOptions, shareEmployeeContract } from "@/lib/employee-portal.functions";

/** Admin-only entry in the existing employee manager; loads metadata, never document contents. */
export function EmployeeSharing({ employeeId, employeeName }: { employeeId: string; employeeName: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}><FolderOpen className="size-4" />Documenten en contracten delen</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Delen met {employeeName}</DialogTitle>
          <DialogDescription>Aangevinkte items, eigen opgeladen documenten en contracten om te ondertekenen verschijnen in het persoonlijke portaal. De rest blijft verborgen.</DialogDescription>
        </DialogHeader>
        {open && <SharingContent employeeId={employeeId} employeeName={employeeName} />}
      </DialogContent>
    </Dialog>
  </>;
}

function SharingContent({ employeeId, employeeName }: { employeeId: string; employeeName: string }) {
  const load = useServerFn(getEmployeeSharingOptions);
  const saveContract = useServerFn(shareEmployeeContract);
  const qc = useQueryClient();
  const key = ["tk_portal_sharing", employeeId];
  const options = useQuery({ queryKey: key, queryFn: () => load({ data: { employeeId } }) });
  const change = useMutation({
    mutationFn: (data: { contractId: string; shared: boolean }) => saveContract({ data }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Delen aanpassen mislukt"),
  });
  if (options.isPending) return <p role="status">Laden…</p>;
  if (options.isError) return <p role="alert" className="text-destructive">Deelinstellingen konden niet geladen worden.</p>;
  const { documents, contracts, contractShares } = options.data;
  const sharedContracts = new Set(contractShares.contractIds);
  return <div className="space-y-5">
    <section className="space-y-2">
      <h3 className="font-bold">Documenten</h3>
      <DocumentShareList employeeId={employeeId} employeeName={employeeName} documents={documents} />
    </section>
    <section className="space-y-2">
      <h3 className="font-bold">Contracten</h3>
      {!contractShares.ready && <p role="alert" className="text-sm text-destructive">Delen is nog niet geactiveerd in de database.</p>}
      {!contracts.length && <p className="text-sm text-muted-foreground">Nog geen contracten.</p>}
      <ul className="divide-y">
        {contracts.map(c => {
          const canShare = ["awaiting_signature", "signed"].includes(c.status);
          return <li key={c.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3">
            <div className="min-w-0"><p className="break-words text-sm font-semibold">{c.job_title ?? "Arbeidsovereenkomst"}</p><p className="text-xs text-muted-foreground">{c.status === "awaiting_signature" ? "Staat klaar om te ondertekenen: zichtbaar voor de medewerker" : c.employee_signed_at ? "Door de medewerker ondertekend: zichtbaar voor de medewerker" : !canShare ? "Concept of archief — alleen intern" : sharedContracts.has(c.id) ? "Zichtbaar voor de medewerker" : "Alleen intern"}</p></div>
            <Switch aria-label={`${c.job_title ?? "Arbeidsovereenkomst"} tonen aan ${employeeName}`} checked={sharedContracts.has(c.id)} disabled={!contractShares.ready || change.isPending || (!canShare && !sharedContracts.has(c.id))} onCheckedChange={shared => change.mutate({ contractId: c.id, shared })} />
          </li>;
        })}
      </ul>
    </section>
  </div>;
}
