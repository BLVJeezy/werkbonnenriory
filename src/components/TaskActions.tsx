import { useCrewRestricted } from "@/lib/use-role";
import { useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { callTargets } from "@/lib/phone";

export function mapsUrl(address: string) {
  // No origin = Google Maps starts from the phone's current location.
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(address)}`;
}

type Props = {
  id: string;
  address: string | null;
  phone: string | null;
  contactPhone?: string | null | undefined;
  contactName?: string | null | undefined;
  runningEntryId: string | null;
  showTimer?: boolean;
  /** Toon een vakje om gewerkte tijd manueel in te vullen (per ploeg instelbaar). */
  manualTime?: boolean;
  /** Tijdstip waarop de ploeg aanduidde dat de klant niet opneemt. */
  noAnswerAt?: string | null | undefined;
};

/** Het label "Neemt niet op" blijft 24 uur staan. */
export function isNoAnswer(at: string | null | undefined, now = Date.now()) {
  return !!at && now - new Date(at).getTime() < 24 * 3600_000;
}

/** Start/stop timer, route and call buttons. Stopping opens the task page. */
export function TaskActions({ id, address, phone, contactPhone, contactName, runningEntryId, showTimer = true, manualTime = false, noAnswerAt = null }: Props) {
  const qc = useQueryClient();
  // Een ploeg met verborgen prijzen of klantgegevens wijzigt haar taak via de afgeschermde functie.
  const restricted = useCrewRestricted();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [hours, setHours] = useState("");
  const calls = callTargets(phone, contactPhone);

  async function saveManualTime() {
    const h = Number(hours.replace(",", "."));
    if (!Number.isFinite(h) || h <= 0 || h > 24) {
      toast.error("Vul een geldig aantal uren in, bijvoorbeeld 1,5");
      return;
    }
    setBusy(true);
    const end = new Date();
    const start = new Date(end.getTime() - Math.round(h * 3600_000));
    const { error } = await supabase.from("time_entries").insert({ work_order_id: id, started_at: start.toISOString(), ended_at: end.toISOString() });
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(`${String(h).replace(".", ",")} uur opgeslagen`);
    setHours("");
    qc.invalidateQueries({ queryKey: ["work_orders"] });
    qc.invalidateQueries({ queryKey: ["work_order", id] });
  }

  const noAnswer = isNoAnswer(noAnswerAt);
  async function toggleNoAnswer() {
    setBusy(true);
    const noAnswerAtNext = noAnswer ? null : new Date().toISOString();
    const { error } = restricted
      ? await supabase.rpc("crew_execute_work_order", { _id: id, _patch: { no_answer_at: noAnswerAtNext } })
      : await supabase.from("work_orders").update({ no_answer_at: noAnswerAtNext }).eq("id", id);
    setBusy(false);
    if (error) return void toast.error(error.message);
    toast.success(noAnswer ? "Markering verwijderd" : "Gemarkeerd: klant neemt niet op");
    qc.invalidateQueries({ queryKey: ["work_orders"] });
    qc.invalidateQueries({ queryKey: ["work_order", id] });
  }

  async function toggle() {
    if (busy) return;
    setBusy(true);
    const { error } = runningEntryId
      ? await supabase.from("time_entries").update({ ended_at: new Date().toISOString() }).eq("id", runningEntryId)
      : await supabase.from("time_entries").insert({ work_order_id: id });
    setBusy(false);
    // 23505 = de klok liep al (bv. gestart op een ander toestel); dan volstaat verversen.
    if (error && error.code !== "23505") {
      toast.error(error.message);
      return;
    }
    qc.invalidateQueries({ queryKey: ["work_orders"] });
    qc.invalidateQueries({ queryKey: ["work_order", id] });
    if (runningEntryId) navigate({ to: "/werkbonnen/$id", params: { id } });
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      {showTimer && (
        <Button size="sm" className="min-h-11 px-4 text-sm sm:min-h-8 sm:px-3 sm:text-xs" variant={runningEntryId ? "destructive" : "default"} disabled={busy} onClick={toggle}>
          {runningEntryId ? "■ Stop tijd" : "▶ Start tijd"}
        </Button>
      )}
      {manualTime && (
        <span className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="decimal"
            aria-label="Gewerkte uren"
            placeholder="uren"
            className="h-11 w-20 rounded-md border border-input bg-card px-2.5 text-sm shadow-xs sm:h-8 sm:w-16"
            value={hours}
            onChange={(e) => setHours(e.target.value)}
          />
          <Button size="sm" className="min-h-11 px-3 sm:min-h-8" variant="outline" disabled={busy || !hours.trim()} onClick={saveManualTime}>
            Tijd opslaan
          </Button>
        </span>
      )}
      {address && (
        <Button size="sm" className="min-h-11 px-3.5 sm:min-h-8 sm:px-3" variant="outline" asChild>
          <a href={mapsUrl(address)} target="_blank" rel="noreferrer">
            Route
          </a>
        </Button>
      )}
      {calls.contact && (
        <Button size="sm" className="min-h-11 px-3.5 sm:min-h-8 sm:px-3" variant="outline" asChild>
          <a href={`tel:${calls.contact}`}>Bel contactpersoon{contactName ? ` (${contactName})` : ""}</a>
        </Button>
      )}
      <Button size="sm" className="absolute right-3 top-3 min-h-9 sm:min-h-8" variant={noAnswer ? "destructive" : "outline"} disabled={busy} onClick={toggleNoAnswer}>
        {noAnswer ? "Neemt niet op ✓" : "Klant neemt niet op"}
      </Button>
      {calls.customer && (
        <Button size="sm" className="min-h-11 px-3.5 sm:min-h-8 sm:px-3" variant="outline" asChild>
          <a href={`tel:${calls.customer}`}>Bel klant</a>
        </Button>
      )}
    </div>
  );
}
