import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Download, FileText } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CONTRACT_STATUS_LABEL, contractTextFile } from "@/lib/employee-portal";
import { getMyContractText, getMyDocumentUrl, getMyFiles, getMyWork } from "@/lib/employee-portal.functions";
import { getMyPayslipUrl, getMyPayslips } from "@/lib/payroll/payroll.functions";
import { periodLabel } from "@/lib/payroll/remittance";
import { contractTypeLabel } from "@/lib/tikklok/contract-types";
import { DOCUMENT_LABEL } from "@/lib/tikklok/dossier";
import { ContractSignatures, employeeDossier, PayCalculations, ProfileCard, SignContract, UploadDocument, useMyDossier } from "./Dossier";
import { PortalNotice, PortalShell, dateOf, errorText, portalKeys } from "./shared";

const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`);

export function MyDocuments() {
  const fetchWork = useServerFn(getMyWork);
  const fetchFiles = useServerFn(getMyFiles);
  const fetchUrl = useServerFn(getMyDocumentUrl);
  const fetchContract = useServerFn(getMyContractText);
  const [opening, setOpening] = useState<string | null>(null);
  const fetchPayslips = useServerFn(getMyPayslips);
  const fetchPayslipUrl = useServerFn(getMyPayslipUrl);

  const work = useQuery({ queryKey: portalKeys.work, queryFn: () => fetchWork() });
  const files = useQuery({ queryKey: portalKeys.files, queryFn: () => fetchFiles(), enabled: work.data?.status === "ok" });

  const dossier = useMyDossier(work.data?.status === "ok");
  const file = dossier.data;
  const mine = employeeDossier(file);

  const payslips = useQuery({ queryKey: portalKeys.payslips, queryFn: () => fetchPayslips(), enabled: work.data?.status === "ok" });

  if (work.isPending) return <PortalShell title="Mijn dossier" back><PortalNotice kind="loading" /></PortalShell>;
  if (work.isError) return <PortalShell title="Mijn dossier" back><PortalNotice kind="error" /></PortalShell>;
  if (work.data.status !== "ok") return <PortalShell title="Mijn dossier" back><PortalNotice kind={work.data.status} /></PortalShell>;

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

  async function openPayslip(payslipId: string, mode: "view" | "download") {
    setOpening(payslipId);
    // Bekijken opent een nieuw tabblad; dat moet meteen bij de klik, vóór de link is opgehaald.
    const tab = mode === "view" ? window.open("", "_blank") : null;
    try {
      const { url } = await fetchPayslipUrl({ data: { payslipId, mode } });
      if (tab) tab.location.href = url; else window.location.assign(url);
    } catch (error) {
      tab?.close();
      toast.error(errorText(error, "Loonbrief kon niet geopend worden"));
    } finally {
      setOpening(null);
    }
  }

  async function downloadContract(contractId: string) {
    setOpening(contractId);
    try {
      const own = mine?.contracts.find((c) => c.id === contractId);
      const { filename, text } = own ? contractTextFile(own) : await fetchContract({ data: { contractId } });
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = filename; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      toast.error(errorText(error, "Contract kon niet worden geopend"));
    } finally { setOpening(null); }
  }

  const contracts = mine?.contracts ?? files.data?.contracts ?? [];

  return (
    <PortalShell title="Mijn dossier" intro="Alleen jij en de beheerder van je bedrijf zien dit." back>
      {dossier.isError && <p role="alert" className="rounded-lg border bg-card p-4 text-sm">Je gegevens en loonberekeningen konden niet geladen worden. Probeer het later opnieuw.</p>}
      {mine && <ProfileCard profile={mine.profile} />}
      {files.isPending && <PortalNotice kind="loading" />}
      {files.isError && <PortalNotice kind="error" />}
      {files.data && (
        <>
          <section aria-labelledby="contracten-titel" className="space-y-2">
            <h2 id="contracten-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Mijn contract</h2>
            {contracts.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Er is nog geen contract met jou gedeeld.</p>
            ) : (
              <ul className="space-y-2">
                {contracts.map((c) => { const own = mine?.contracts.find((x) => x.id === c.id); return (
                  <li key={c.id} className="rounded-lg border bg-card">
                    <details>
                      <summary className="grid min-h-14 cursor-pointer gap-2 p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-3">
                        <span className="min-w-0">
                          <span className="block truncate font-bold">{c.job_title || contractTypeLabel(c.contract_type)}</span>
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
                        {own?.status === "awaiting_signature" && <SignContract contract={own} />}
                        <Button type="button" variant="outline" className="h-11" disabled={opening === c.id} onClick={() => downloadContract(c.id)}>
                          <Download className="size-4" />Contracttekst downloaden
                        </Button>
                        <p className="whitespace-pre-wrap break-words">{c.body}</p>
                        <p className="text-muted-foreground">
                          {c.employer_signed_at ? `Werkgever: ${c.employer_signed_name ?? ""} op ${dateOf(c.employer_signed_at)}` : "Nog niet ondertekend door de werkgever"}
                          <br />
                          {c.employee_signed_at ? `Jij: ${c.employee_signed_name ?? ""} op ${dateOf(c.employee_signed_at)}` : "Nog niet door jou ondertekend"}
                        </p>
                        {own && <ContractSignatures contract={own} />}
                      </div>
                    </details>
                  </li>
                ); })}
              </ul>
            )}
          </section>

          <section aria-labelledby="loonbrieven-titel" className="space-y-2">
            <h2 id="loonbrieven-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Loonbrieven</h2>
            {payslips.isPending ? <p role="status" className="text-sm">Laden…</p>
              : payslips.isError ? <p role="alert" className="rounded-lg border bg-card p-4 text-sm text-destructive">Je loonbrieven konden niet geladen worden.</p>
              : payslips.data.payslips.length === 0 ? <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">{payslips.data.ready ? "Er staan nog geen loonbrieven voor jou klaar." : "Loonbrieven zijn hier nog niet beschikbaar."}</p>
              : [...new Set(payslips.data.payslips.map((s) => s.period_from.slice(0, 4)))].map((year) => (
                <div key={year} className="space-y-1">
                  <h3 className="text-sm font-bold">{year}</h3>
                  <ul className="divide-y rounded-lg border bg-card">
                    {payslips.data.payslips.filter((s) => s.period_from.startsWith(year)).map((s) => {
                      const label = `Loonbrief ${periodLabel(s.period_from)}${s.version > 1 || !s.is_current ? ` (versie ${s.version})` : ""}`;
                      return (
                        <li key={s.id} className="grid gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                          <span className="min-w-0">
                            <span className="block font-semibold">{label}</span>
                            <span className="block text-sm text-muted-foreground">{s.is_current ? "Huidige versie" : "Vervangen door een nieuwere versie"} · {size(s.file_size)}</span>
                          </span>
                          <span className="flex gap-2">
                            <Button type="button" variant="outline" className="h-11" disabled={opening === s.id} onClick={() => openPayslip(s.id, "view")} aria-label={`${label} bekijken`}>Bekijken</Button>
                            <Button type="button" variant="outline" className="h-11" disabled={opening === s.id} onClick={() => openPayslip(s.id, "download")} aria-label={`${label} downloaden`}><Download className="size-4" /><span className="hidden sm:inline">Downloaden</span></Button>
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            <p className="text-xs text-muted-foreground">Dit is een extra kopie voor je gemak. Je officiële loonbrief en het archief krijg je zoals altijd via het sociaal secretariaat, ook nadat je uit dienst bent.</p>
          </section>

          {file && file.kind !== "none" && <PayCalculations data={file.calculations} />}

          <section aria-labelledby="documenten-titel" className="space-y-2">
            <h2 id="documenten-titel" className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Documenten</h2>
            {mine && <UploadDocument />}
            {files.data.documents.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">Er staan nog geen documenten in je dossier.</p>
            ) : (
              <ul className="divide-y rounded-lg border bg-card">
                {files.data.documents.map((d) => (
                  <li key={d.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 p-3">
                    <FileText className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{d.title}</span>
                      <span className="block text-sm text-muted-foreground">
                        {DOCUMENT_LABEL[d.document_type] ? `${DOCUMENT_LABEL[d.document_type]} · ` : ""}{dateOf(d.created_at)} · {size(d.file_size)}{d.expires_on ? ` · geldig tot ${dateOf(`${d.expires_on}T12:00:00`)}` : ""}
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
