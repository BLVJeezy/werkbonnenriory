import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { getEmployeeDocumentShares, shareEmployeeDocument } from "@/lib/employee-portal.functions";

type Doc = { id: string; title: string; file_size: number };

/**
 * Documents of one employee with a switch per document: off (the default) keeps it internal,
 * on shows it to that employee under 'Mijn documenten'. The file stays where it is.
 */
export function DocumentShareList({ employeeId, employeeName, documents }: { employeeId: string; employeeName: string; documents: Doc[] }) {
  const qc = useQueryClient();
  const load = useServerFn(getEmployeeDocumentShares);
  const save = useServerFn(shareEmployeeDocument);
  const key = ["tk_document_shares", employeeId];
  const shares = useQuery({ queryKey: key, queryFn: () => load({ data: { employeeId } }), enabled: documents.length > 0 });
  const shared = new Set(shares.data?.documentIds ?? []);
  const toggle = useMutation({
    mutationFn: (input: { documentId: string; shared: boolean }) => save({ data: input }),
    onSuccess: (res) => toast.success(res.shared ? `Zichtbaar voor ${employeeName}` : `Niet meer zichtbaar voor ${employeeName}`),
    onError: (error) => toast.error(error instanceof Error ? error.message : "Delen aanpassen mislukt"),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  if (documents.length === 0) return <p className="text-sm text-muted-foreground">Nog geen documenten.</p>;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Documenten zijn standaard intern. Zet de schakelaar aan om een document te tonen aan {employeeName} onder ‘Mijn documenten’.
      </p>
      {shares.data && !shares.data.ready && (
        <p role="alert" className="text-sm text-destructive">Delen met de medewerker is nog niet geactiveerd in de database.</p>
      )}
      <ul className="divide-y border-t">
        {documents.map((d) => (
          <li key={d.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3 text-sm">
            <span className="min-w-0">
              <span className="block truncate">{d.title} <span className="text-muted-foreground">({Math.round(d.file_size / 1024)} KB)</span></span>
              <span className="block text-xs text-muted-foreground">{shared.has(d.id) ? "Zichtbaar voor de medewerker" : "Alleen intern"}</span>
            </span>
            <Switch
              checked={shared.has(d.id)}
              disabled={toggle.isPending || !shares.data?.ready}
              onCheckedChange={(checked) => toggle.mutate({ documentId: d.id, shared: checked })}
              aria-label={`${d.title} tonen aan ${employeeName}`}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}
