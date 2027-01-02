import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { FileText } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ContractorCards, ContractorTotals } from "@/components/tikklok/contractor-month";
import { Button } from "@/components/ui/button";
import { contractorLegend, type ContractorMonth } from "@/lib/tikklok/contractor-month";
import { deliverFile } from "@/lib/tikklok/file-download";
import { getMyContractorMonth } from "@/lib/tikklok/my-portal.functions";
import { PortalNotice, portalKeys } from "./shared";

async function savePdf(report: ContractorMonth) {
  const [{ PDFDocument, StandardFonts }, { addContractorPages }] = await Promise.all([import("pdf-lib"), import("@/lib/tikklok/month-report-pdf")]);
  const pdf = await PDFDocument.create();
  addContractorPages(pdf, { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) }, report);
  await deliverFile(new Blob([new Uint8Array(await pdf.save()).buffer], { type: "application/pdf" }), `maandrooster-${report.month}.pdf`);
}

/** Het eigen maandrooster van een onderaannemer: hetzelfde als de beheerder ziet, alleen om te lezen. */
export function ContractorHours({ month }: { month: string }) {
  const load = useServerFn(getMyContractorMonth);
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: portalKeys.contractorMonth(month), queryFn: () => load({ data: { month } }), refetchInterval: 10_000, refetchOnWindowFocus: true });
  if (query.isPending) return <PortalNotice kind="loading" />;
  if (query.isError && !query.data) return <PortalNotice kind="error" />;
  const report = query.data;
  if (!report) return null;
  return (
    <section aria-label="Maandrooster" className="space-y-4 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">Maandrooster</h2>
        <Button type="button" variant="outline" disabled={busy} onClick={() => { setBusy(true); savePdf(report).catch(() => toast.error("PDF maken mislukt. Probeer opnieuw.")).finally(() => setBusy(false)); }}>
          <FileText className="mr-1 size-4" aria-hidden />{busy ? "PDF maken…" : "PDF"}
        </Button>
      </div>
      <ContractorTotals report={report} />
      <ContractorCards report={report} />
      <div className="space-y-1 text-xs text-muted-foreground">{contractorLegend(report.month).map((t) => <p key={t}>{t}</p>)}</div>
    </section>
  );
}
