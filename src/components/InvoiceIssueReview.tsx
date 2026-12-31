import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDay } from "@/lib/service-date";
import { issueBlock, type IssueState } from "@/lib/invoice-issue";

/** Uitleg en vaststelling voor een document dat nu niet voor het eerst mag vertrekken. Verstuurt, verwijdert of crediteert niets. */
export function InvoiceIssueReview({ invoice, onDone }: { invoice: IssueState & { id: string; number: string }; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const block = issueBlock(invoice);
  if (!block) return null;
  const day = formatDay(invoice.issue_date);
  async function save(issued: boolean) {
    setBusy(true);
    const { error } = await supabase.rpc("review_invoice_issue", { p_invoice: invoice.id, p_issued: issued, p_note: note });
    setBusy(false);
    if (error) { toast.error(error.message); return; }
    toast.success(issued ? `Vastgelegd: ${invoice.number} is op ${day} uitgereikt` : `Vastgelegd: ${invoice.number} is niet uitgereikt`);
    onDone();
  }
  const ready = note.trim().length >= 5 && !busy;
  return (
    <div className="sticky left-0 w-[calc(100vw_-_6rem)] max-w-2xl space-y-2 whitespace-normal rounded-md border border-destructive p-3">
      <p className="text-sm font-semibold text-destructive">{block.text}</p>
      {block.kind !== "niet_uitgereikt" && <>
        <div className="space-y-1">
          <Label htmlFor={`uitreiking-${invoice.id}`}>Wat heb je nagekeken?</Label>
          <Input id={`uitreiking-${invoice.id}`} value={note} maxLength={1000} placeholder="bv. staat in Verzonden items van 31/12, op papier afgegeven" onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!ready} onClick={() => save(true)}>Klant kreeg ze op {day}</Button>
          <Button size="sm" variant="outline" disabled={!ready} onClick={() => save(false)}>Klant kreeg ze niet</Button>
        </div>
        <p className="text-xs text-muted-foreground">Kreeg de klant ze op een andere dag, of ben je niet zeker? Kies dan niets en overleg met de boekhouder. Je keuze verstuurt, verwijdert en crediteert niets.</p>
      </>}
    </div>
  );
}
