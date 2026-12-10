import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { documentLayout, type DocumentLayout } from "@/lib/document-layout";
import { previewDocumentLayout, proposeDocumentLayout, saveDocumentLayout } from "@/lib/document-layout.functions";
import { PdfPreview } from "@/components/PdfPreview";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ownSettings } from "@/lib/tenant-settings";

export function DocumentLayoutSettings() {
  const qc = useQueryClient();
  const { data: settings } = useQuery({ queryKey: ["factuurinstellingen"], queryFn: async () => (await ownSettings(supabase.from("settings").select("*")).single()).data });
  const preview = useServerFn(previewDocumentLayout);
  const propose = useServerFn(proposeDocumentLayout);
  const save = useServerFn(saveDocumentLayout);
  const [layout, setLayout] = useState<DocumentLayout>(documentLayout(null));
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState(false);
  const [base64, setBase64] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => { if (settings) { setLayout(documentLayout(settings.document_layout)); setBase64(""); } }, [settings]);
  const choose = (next: DocumentLayout) => { setLayout(next); setBase64(""); };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Opmaak kon niet worden verwerkt"); }
    finally { setBusy(false); }
  };
  return <section className="space-y-4 border-t border-border pt-5">
    <h2 className="text-base font-bold">Factuuropmaak</h2>
    <div className="flex flex-wrap gap-6">
      <div className="space-y-2"><Label>Logo</Label><div className="flex gap-2" role="group" aria-label="Logogrootte">
        <Button variant={layout.logoWidth === 160 ? "default" : "outline"} aria-pressed={layout.logoWidth === 160} disabled={busy} onClick={() => choose({ ...layout, logoWidth: 160 })}>Huidige grootte</Button>
        <Button variant={layout.logoWidth === 140 ? "default" : "outline"} aria-pressed={layout.logoWidth === 140} disabled={busy} onClick={() => choose({ ...layout, logoWidth: 140 })}>Kleiner logo</Button>
      </div></div>
      <div className="space-y-2"><Label>Bedrijfsgegevens onderaan</Label><div className="flex gap-2" role="group" aria-label="Voettekstregels">
        <Button variant={layout.footerLines === 1 ? "default" : "outline"} aria-pressed={layout.footerLines === 1} disabled={busy} onClick={() => choose({ ...layout, footerLines: 1 })}>Eén regel</Button>
        <Button variant={layout.footerLines === 2 ? "default" : "outline"} aria-pressed={layout.footerLines === 2} disabled={busy} onClick={() => choose({ ...layout, footerLines: 2 })}>Twee regels</Button>
      </div></div>
    </div>
    <div className="space-y-2">
      <Label htmlFor="opmaak-wens">Wens voor AI-voorstel</Label>
      <Textarea id="opmaak-wens" maxLength={1000} rows={2} value={request} disabled={busy} onChange={(event) => setRequest(event.target.value)} placeholder="Een kleiner logo en bedrijfsgegevens op twee regels" />
      <Button variant="outline" disabled={busy || request.trim().length < 3} onClick={() => void run(async () => { choose(await propose({ data: { request } })); toast.success("Voorstel klaar; nog niet opgeslagen"); })}>AI-voorstel maken</Button>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={() => void run(async () => { const result = await preview({ data: layout }); setBase64(result.base64); setOpen(true); })}>{busy ? "Bezig…" : "Voorbeeld bekijken"}</Button>
      <Button disabled={busy || !base64} onClick={() => void run(async () => { await save({ data: layout }); await qc.invalidateQueries({ queryKey: ["factuurinstellingen"] }); toast.success("Opmaak opgeslagen voor nieuwe documenten"); })}>Opmaak bevestigen</Button>
    </div>
    <p className="text-sm text-muted-foreground">{settings?.profile_fallback === false ? "Je eigen logo, huisstijl, bedragen en voorwaarden blijven behouden." : "Riory-logo, huisstijl, bedragen en voorwaarden blijven behouden."} Reeds verzonden documenten veranderen niet.</p>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="max-h-[90dvh] max-w-4xl overflow-y-auto"><DialogHeader><DialogTitle>Factuurvoorbeeld — fictieve klant</DialogTitle></DialogHeader>{base64 && <PdfPreview base64={base64} />}</DialogContent></Dialog>
  </section>;
}