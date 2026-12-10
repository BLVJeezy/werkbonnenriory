import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { readTermsPdf } from "@/lib/terms-pdf";

type Patch = { company_terms_pdf: string | null; company_terms_name: string | null };

/** Uploadvak voor de eigen algemene voorwaarden (PDF) van een bedrijf; ze komen achteraan op zijn documenten. */
export function VoorwaardenUpload({ id, name, present, onSave }: { id: string; name: string | null; present: boolean; onSave: (patch: Patch) => Promise<unknown> | void }) {
  const [busy, setBusy] = useState(false);
  async function upload(file: File) {
    setBusy(true);
    try {
      const result = await readTermsPdf(new Uint8Array(await file.arrayBuffer()));
      if ("problem" in result) { toast.error(result.problem); return; }
      await onSave({ company_terms_pdf: result.base64, company_terms_name: file.name.slice(0, 120) });
    } catch { toast.error("Het bestand kon niet gelezen worden."); }
    finally { setBusy(false); }
  }
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Algemene voorwaarden uploaden (PDF)</Label>
      <p className="text-sm">{present ? <>Opgeladen: <span className="font-semibold">{name ?? "algemene voorwaarden.pdf"}</span></> : <span className="text-muted-foreground">Nog geen voorwaarden opgeladen: documenten vertrekken zonder voorwaarden.</span>}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input id={id} type="file" accept="application/pdf,.pdf" disabled={busy} className="max-w-xs" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
        {present && <Button variant="outline" size="sm" disabled={busy} onClick={() => { if (confirm("Algemene voorwaarden verwijderen? Nieuwe documenten vertrekken dan zonder voorwaarden.")) void onSave({ company_terms_pdf: null, company_terms_name: null }); }}>Voorwaarden verwijderen</Button>}
      </div>
      <p className="text-sm text-muted-foreground">PDF, maximaal 750 kB en 20 pagina’s. De pagina’s komen ongewijzigd achteraan op nieuwe facturen, creditnota’s, offertes, werkbonnen, contracten en herinneringen.</p>
    </div>
  );
}
