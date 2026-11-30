import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NOT_NEEDED_REASON_MAX, normalizeNotNeededReason } from "@/lib/not-needed";

/** Vraagt altijd een reden voor "niet meer nodig". Annuleren of sluiten wijzigt niets. */
export function NotNeededDialog({ taskLabel, onCancel, onConfirm }: {
  taskLabel: string;
  onCancel: () => void;
  /** Geeft een foutmelding terug als opslaan mislukt; de dialoog blijft dan open. */
  onConfirm: (reason: string) => Promise<string | null>;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function submit() {
    if (saving) return;
    const reason = normalizeNotNeededReason(value);
    if (!reason) { setError("Vul een reden in. Enkel spaties volstaat niet."); return; }
    setSaving(true);
    const failed = await onConfirm(reason);
    setSaving(false);
    if (failed) setError(failed);
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !saving) onCancel(); }}>
      <DialogContent className="top-3 max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] translate-y-0 overflow-y-auto rounded-xl p-4 sm:top-[50%] sm:translate-y-[-50%] sm:p-6">
        <DialogHeader>
          <DialogTitle>Niet meer nodig</DialogTitle>
          <DialogDescription>
            {taskLabel} verdwijnt uit de kalender en komt in de lijst Niet meer nodig. De reden is alleen intern zichtbaar.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <Label htmlFor="not-needed-reason">Reden (verplicht)</Label>
          <Textarea
            id="not-needed-reason"
            autoFocus
            rows={4}
            maxLength={NOT_NEEDED_REASON_MAX}
            className="text-base"
            placeholder="Bv. klant heeft afgebeld, probleem al opgelost, dubbele aanvraag…"
            value={value}
            aria-invalid={!!error}
            aria-describedby={error ? "not-needed-error" : undefined}
            onChange={(e) => { setValue(e.target.value); if (error) setError(null); }}
          />
          {error && <p id="not-needed-error" role="alert" className="text-sm font-medium text-destructive">{error}</p>}
          <DialogFooter className="gap-2 pt-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>Annuleren</Button>
            <Button type="submit" disabled={saving}>{saving ? "Opslaan…" : "Wegzetten als niet meer nodig"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
