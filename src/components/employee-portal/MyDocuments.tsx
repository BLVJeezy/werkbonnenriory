import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, FileText } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CONTRACT_STATUS_LABEL } from "@/lib/employee-portal";
import { getMyContractText, getMyDocumentUrl, getMyFiles, getMyWork } from "@/lib/employee-portal.functions";
import { PortalNotice, PortalShell, dateOf, errorText, portalKeys } from "./shared";

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`);

export function MyDocuments() {
  const fetchWork = useServerFn(getMyWork);
  const fetchFiles = useServerFn(getMyFiles);
  const fetchUrl = useServerFn(getMyDocumentUrl);
  const fetchContract = useServerFn(getMyContractText);
  const [opening, setOpening] = useState<string | null>(null);

  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork() });
  const files = useQuery({ queryKey: portalKeys.files, queryFn: () => fetchFiles(), enabled: work.data?.status === "ok" });

  if (work.isPending) return <PortalShell title="Mijn documenten" back><PortalNotice kind="loading" /></PortalShell>;
  if (work.isError) return <PortalShell title="Mijn documenten" back><PortalNotice kind="error" /></PortalShell>;
  if (work.data.status !== "ok") return <PortalShell title="Mijn documenten" back><PortalNotice kind={work.data.status} /></PortalShell>;

  async function download(documentId: string) {
    setOpening(documentId);
    try {
      // The link is made on request and only works for one minute.
      const { url } = await fetchUrl({ data: { documentId } });
      window.location.assign(url);
    } catch (error) {
      toast.error(errorText(error, "Document kon niet geopend worden"));
    } finally {
      setOpening(null);
    }
  }

  async function downloadContract(contractId: string) {
    setOpening(contractId);
    try {
      const { filename, text } = await fetchContract({ data: { contractId } });
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = filename; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast.error(errorText(error, "Contract kon niet worden geopend"));
    } finally { setOpening(null); }
  }

  return (
    <PortalShell title="Mijn documenten" intro="Alleen jij en de beheerder zien deze documenten. Je kan ze bekijken en downloaden." back>
      {files.isPending && <PortalNotice kind="loading" />}
      {files.isError && <PortalNotice kind="error" />}
      {files.data && (
        <>
          <section aria-labelledby="contracten-titel" className="space-y-2">
            <h2 id="contracten-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Mijn contract</h2>
            {files.data.contracts.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Er is nog geen contract met jou gedeeld.</p>
            ) : (
              <ul className="space-y-2">
                {files.data.contracts.map((c) => (
                  <li key={c.id} className="rounded-lg border bg-card">
                    <details>
                      <summary className="grid min-h-14 cursor-pointer gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-3">
                        <span className="min-w-0">
                          <span className="block truncate font-bold">{c.job_title || "Arbeidsovereenkomst"}</span>
                          <span className="block text-sm text-muted-foreground">
                            {c.starts_on ? `Vanaf ${dateOf(`${c.starts_on}T12:00:00`)}` : `Opgemaakt op ${dateOf(c.created_at)}`}
                            {c.ends_on ? ` tot ${dateOf(`${c.ends_on}T12:00:00`)}` : ""}
                          </span>
                        </span>
                        <span className={`shrink-0 rounded-md px-2 py-0.5 text-xs font-bold ${c.status === "signed" ? "bg-primary/15 text-foreground" : "bg-destructive text-destructive-foreground"}`}>
                          {CONTRACT_STATUS_LABEL[c.status] ?? c.status}
                        </span>
                      </summary>
                      <div className="space-y-3 border-t p-4 text-sm">
                        <Button type="button" variant="outline" className="h-11" disabled={opening === c.id} onClick={() => downloadContract(c.id)}>
                          <Download className="size-4" />Contracttekst downloaden
                        </Button>
                        <p className="whitespace-pre-wrap break-words">{c.body}</p>
                        <p className="text-muted-foreground">
                          {c.employer_signed_at ? `Werkgever: ${c.employer_signed_name ?? ""} op ${dateOf(c.employer_signed_at)}` : "Nog niet ondertekend door de werkgever"}
                          <br />
                          {c.employee_signed_at ? `Jij: ${c.employee_signed_name ?? ""} op ${dateOf(c.employee_signed_at)}` : "Nog niet door jou ondertekend — ondertekenen doe je aan de tikklok."}
                        </p>
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="documenten-titel" className="space-y-2">
            <h2 id="documenten-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Gedeelde documenten</h2>
            {files.data.documents.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Er zijn nog geen documenten met jou gedeeld.</p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {files.data.documents.map((d) => (
                  <li key={d.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-3">
                    <FileText className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{d.title}</span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {dateOf(d.created_at)} · {size(d.file_size)}{d.expires_on ? ` · geldig tot ${dateOf(`${d.expires_on}T12:00:00`)}` : ""}
                      </span>
                    </span>
                    <Button type="button" variant="outline" className="h-11 shrink-0" disabled={opening === d.id} onClick={() => download(d.id)} aria-label={`${d.title} downloaden`}>
                      <Download className="size-4" />
                      <span className="hidden sm:inline">{opening === d.id ? "Openen…" : "Downloaden"}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </PortalShell>
  );
}
