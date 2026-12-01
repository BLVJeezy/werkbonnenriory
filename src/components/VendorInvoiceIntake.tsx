import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { VendorMailboxConnect } from "@/components/MailboxConnect";
import { REASON_LABEL } from "@/lib/vendor-invoice/rules";
import { runVendorIntakeNow, saveVendorIntakeSettings, vendorIntakeState, type VendorIntakeState } from "@/lib/vendor-invoice/vendor-intake.functions";

const STATUS: Record<string, string> = { imported: "Concept aangemaakt", duplicate: "Stond er al", conflict: "Nakijken", rejected: "Niet overgenomen" };
const RUN: Record<string, string> = {
  ok: "Nagekeken", intake_disabled: "Staat uit", mailbox_mismatch: "De gekoppelde mailbox is niet yordi@riory.be", mailbox_unreachable: "Mailbox niet bereikbaar",
  reconnect_required: "Mailbox opnieuw koppelen", database_failed: "Opslaan mislukt", storage_failed: "PDF bewaren mislukt", unexpected_error: "Onverwachte fout",
};

/** Lovable's own invoices from yordi@riory.be. Shows nothing until the staged database part exists. */
export function VendorInvoiceIntake({ onImported }: { onImported?: () => void }) {
  const qc = useQueryClient();
  const load = useServerFn(vendorIntakeState), save = useServerFn(saveVendorIntakeSettings), run = useServerFn(runVendorIntakeNow);
  const { data } = useQuery<VendorIntakeState>({ queryKey: ["vendor_intake"], queryFn: () => load(), retry: false });
  const [form, setForm] = useState({ enabled: false, sender: "", billToName: "", billToVat: "", backfillFrom: "" });
  const [busy, setBusy] = useState(false);
  const s = data?.settings;
  useEffect(() => {
    if (s) setForm({ enabled: s.enabled, sender: s.approvedSenders.join(", "), billToName: s.billToName, billToVat: s.billToVat, backfillFrom: s.backfillFrom ?? "" });
  }, [s]);
  if (!data?.available || !s) return null;

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    try { toast.success(await fn()); } catch (e) { toast.error(e instanceof Error ? e.message : "Mislukt"); } finally { setBusy(false); await qc.invalidateQueries({ queryKey: ["vendor_intake"] }); }
  }
  const opslaan = () => act(async () => {
    await save({ data: { enabled: form.enabled, approvedSenders: form.sender.split(",").map((x) => x.trim()).filter(Boolean), billToName: form.billToName, billToVat: form.billToVat, backfillFrom: form.backfillFrom || null } });
    return "Opgeslagen";
  });
  const nakijken = () => act(async () => {
    const r = await run();
    if (r.state !== "ok") throw new Error(RUN[r.state] ?? "Nakijken mislukt");
    if (r.imported) onImported?.();
    return `${r.imported} nieuw concept, ${r.duplicates} stond er al, ${r.held} niet overgenomen`;
  });

  return (
    <details className="rounded-lg border border-border bg-card p-4">
      <summary className="cursor-pointer text-sm font-semibold">Lovable-facturen uit yordi@riory.be · {s.enabled ? "aan" : "uit"}</summary>
      <div className="mt-4 space-y-4">
        <p className="text-sm text-muted-foreground">
          Alleen de bijlage <span className="font-mono">Invoice-….pdf</span> van de goedgekeurde afzender wordt gelezen; het ontvangstbewijs en links in de mail nooit.
          Een factuur komt hier als concept “te controleren”: niet geboekt, niet als betaald gemarkeerd en nooit in een betaalbestand. De mailbox wordt alleen gelezen.
        </p>
        <VendorMailboxConnect />
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Label htmlFor="vnd-sender">Goedgekeurde afzender (exact e-mailadres)</Label><Input id="vnd-sender" value={form.sender} onChange={(e) => setForm({ ...form, sender: e.target.value })} /></div>
          <div><Label htmlFor="vnd-name">Bedrijfsnaam op de factuur</Label><Input id="vnd-name" value={form.billToName} onChange={(e) => setForm({ ...form, billToName: e.target.value })} /></div>
          <div><Label htmlFor="vnd-vat">Btw-nummer op de factuur</Label><Input id="vnd-vat" value={form.billToVat} onChange={(e) => setForm({ ...form, billToVat: e.target.value })} /></div>
          <div><Label htmlFor="vnd-from">Terugkijken vanaf (hoogstens 400 dagen)</Label><Input id="vnd-from" type="date" value={form.backfillFrom} onChange={(e) => setForm({ ...form, backfillFrom: e.target.value })} /></div>
          <label className="flex items-center gap-2 self-end text-sm"><input type="checkbox" className="size-4" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} /> Inlezen aanzetten</label>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} onClick={opslaan}>Opslaan</Button>
          <Button size="sm" variant="outline" disabled={busy || !s.enabled} onClick={nakijken}>Nu nakijken</Button>
        </div>
        {s.lastRunAt ? <p className="text-xs text-muted-foreground">Laatst nagekeken: {new Date(s.lastRunAt).toLocaleString("nl-BE")} · {RUN[(s.lastRunState ?? "").split(":")[0] ?? ""] ?? "onbekend"}</p> : null}
        {data.items?.length ? (
          <ul className="divide-y divide-border text-sm">
            {data.items.map((i) => (
              <li key={i.attachment_key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 py-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{i.invoice_number ?? "Onbekend nummer"} · {STATUS[i.status] ?? i.status}</div>
                  <div className="text-xs text-muted-foreground">
                    {new Date(i.created_at).toLocaleDateString("nl-BE")}
                    {i.reason ? ` · ${REASON_LABEL[i.reason] ?? "Niet overgenomen"}` : ""}
                    {i.hints.reverseCharge ? " · factuur vermeldt btw verlegd" : ""}
                    {i.hints.paidByCard ? " · factuur vermeldt al betaald (zelf nakijken)" : ""}
                    {i.hints.linesSummarised ? " · lijnen samengevat in één regel" : ""}
                  </div>
                </div>
                {i.purchase_invoice_id ? <Button asChild size="sm" variant="outline" className="shrink-0"><Link to="/aankoopfacturen/$id" params={{ id: i.purchase_invoice_id }}>Openen</Link></Button> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
