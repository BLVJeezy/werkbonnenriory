import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Route as RouteIcon } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatAddress } from "@/lib/address";
import { DELIVERY_STATUS_LABEL, deliveryStatus, type DeliveryStop } from "@/lib/delivery-rounds";
import {
  POSTCODE_SOURCE, deliveryLegsKm, describePlace, loadPostcodeData, moveInOrder, orderDeliveryStops, parseDeparture, reconcileOrder,
  resolveDeliveryPlace, suggestDeliveryOrder,
} from "@/lib/delivery-route";

const leg = (km: number | null) => km == null ? null : km < 1 ? "zelfde plaats als het vorige punt" : `± ${Math.round(km)} km in vogelvlucht vanaf het vorige punt`;

/** De beheerder bekijkt een voorgestelde volgorde, past ze aan met omhoog/omlaag en bewaart ze voor de hele lijst in één keer. */
export function RondbrengOrder({ roundId, roundName, stops, onDone }: { roundId: string; roundName: string; stops: DeliveryStop[]; onDone: () => void }) {
  const qc = useQueryClient();
  const [ids, setIds] = useState(() => orderDeliveryStops(stops).map((s) => s.id));
  const [dirty, setDirty] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [moved, setMoved] = useState("");
  const [busy, setBusy] = useState(false);
  // Hetzelfde vertrekadres als voor de kilometers: uit de instellingen van het eigen bedrijf, nooit een vast adres.
  const company = useQuery({ queryKey: ["factuurinstellingen"], queryFn: async () => (await supabase.rpc("company_settings").maybeSingle()).data });
  const postcodes = useQuery({ queryKey: ["delivery", "postcodes"], queryFn: loadPostcodeData, staleTime: Infinity });
  const fallback = company.data?.base_address?.trim() ?? "";
  const departure = typed ?? fallback;
  const parsed = parseDeparture(departure);
  const data = postcodes.data;
  const start = data && parsed ? resolveDeliveryPlace(data, parsed.postal_code, parsed.city) : null;

  const byId = useMemo(() => new Map(stops.map((s) => [s.id, s])), [stops]);
  // De lijst kan intussen wijzigen (adres toegevoegd of verwijderd): verwijderde vallen weg, nieuwe komen achteraan.
  const order = useMemo(() => reconcileOrder(ids, stops).flatMap((id) => byId.get(id) ?? []), [ids, stops, byId]);
  const legs = data ? deliveryLegsKm(order, start, data) : order.map(() => null);
  const unknown = data ? order.filter((s) => !resolveDeliveryPlace(data, s.postal_code, s.city)).length : 0;

  const propose = () => {
    if (!data) return;
    const s = suggestDeliveryOrder(order, start, data);
    setIds(s.order.map((x) => x.id));
    setDirty(true);
    const tail = s.unresolved.length ? ` ${s.unresolved.length} ${s.unresolved.length === 1 ? "adres staat" : "adressen staan"} onderaan omdat de plaats niet herkend is: zet ${s.unresolved.length === 1 ? "het" : "ze"} zelf op de juiste plek.` : "";
    setMessage(s.mode === "afstand"
      ? `Voorstel klaar: telkens het dichtstbijzijnde adres vanaf het vertrekpunt, in vogelvlucht.${tail}`
      : `Het vertrekpunt is niet herkend. De adressen zijn daarom alleen per postcode en straat gegroepeerd, zonder afstand.${tail}`);
  };
  const move = (index: number, delta: -1 | 1) => {
    const stop = order[index];
    const next = moveInOrder(order.map((s) => s.id), index, delta);
    setIds(next);
    setDirty(true);
    if (stop) setMoved(`${stop.customer_name} staat nu op plaats ${next.indexOf(stop.id) + 1} van ${next.length}.`);
  };
  const save = async () => {
    if (busy || order.length === 0) return;
    setBusy(true);
    const { error } = await supabase.rpc("delivery_round_order", { _round: roundId, _stops: order.map((s) => s.id) });
    setBusy(false);
    await qc.invalidateQueries({ queryKey: ["delivery", "stops", roundId] });
    if (error) { toast.error(error.message || "De volgorde kon niet bewaard worden. Probeer opnieuw."); return; }
    toast.success("Volgorde bewaard");
    onDone();
  };

  return (
    <div className="space-y-3 border-t pt-3" role="region" aria-label={`Volgorde van ${roundName}`}>
      <div className="space-y-1">
        <h3 className="text-base font-black tracking-tight">Volgorde aanpassen</h3>
        <p className="text-sm text-muted-foreground">
          Laat een volgorde voorstellen en pas ze daarna zelf aan met Omhoog en Omlaag. De rondbrenger ziet de volgorde pas nadat je ze opslaat.
        </p>
      </div>
      <div className="space-y-2 rounded-lg border bg-muted/40 p-3">
        <label className="block space-y-1">
          <span className="block text-xs font-bold uppercase text-muted-foreground">Vertrekpunt</span>
          <Input className="h-11 bg-background" value={departure} maxLength={200} autoComplete="off" placeholder="Bijv. Stationsstraat 1, 3500 Hasselt"
            aria-describedby={`vertrek-${roundId}`} onChange={(e) => setTyped(e.target.value)} />
        </label>
        <p id={`vertrek-${roundId}`} className="text-sm text-foreground">
          {postcodes.isPending ? "Postcodelijst laden…"
            : postcodes.isError ? "De postcodelijst kon niet geladen worden. Je kunt de volgorde wel zelf aanpassen."
            : start ? <>Herkend: <strong>{describePlace(start)}</strong>, bij benadering.{typed === null && " Overgenomen uit het vertrekadres van je bedrijf; pas het hier aan als je elders vertrekt."}</>
            : departure.trim() ? "Vertrekpunt niet herkend. Typ een adres met een Belgische of Nederlandse postcode en plaats. Zonder vertrekpunt worden de adressen alleen per postcode gegroepeerd."
            : company.isPending ? "Vertrekadres laden…"
            : "Bij je bedrijf is geen vertrekadres ingesteld. Vul hier een adres met postcode en plaats in."}
        </p>
        <Button type="button" className="min-h-11" disabled={!data || order.length === 0} onClick={propose}><RouteIcon className="size-4" />Volgorde voorstellen</Button>
        <p className="text-sm text-muted-foreground">
          Dit is een voorstel, niet de snelste rijroute. De app rekent met de afstand in vogelvlucht tussen middelpunten van plaatsen en postcodes, zonder straat, huisnummer of wegen. Er gaat geen adres naar een kaart- of routedienst. <span className="whitespace-nowrap">{POSTCODE_SOURCE}.</span>
        </p>
      </div>
      <p role="status" className={message ? "rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm text-foreground" : "sr-only"}>{message}</p>
      {unknown > 0 && (
        <p className="rounded-lg border border-dashed p-3 text-sm text-foreground">
          Van {unknown} {unknown === 1 ? "adres" : "adressen"} is de plaats niet herkend (postcode ontbreekt of is onbekend). Daarvoor wordt geen afstand berekend.
        </p>
      )}
      <ol className="space-y-2" aria-label="Adressen in volgorde">
        {order.map((s, i) => {
          const status = deliveryStatus(s.status);
          const known = !data || !!resolveDeliveryPlace(data, s.postal_code, s.city);
          return (
            <li key={s.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2 rounded-lg border bg-card p-2 sm:gap-3 sm:p-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary font-mono text-sm font-bold text-secondary-foreground" aria-hidden>{i + 1}</span>
              <div className="min-w-0">
                <p className="font-bold text-foreground break-words"><span className="sr-only">Plaats {i + 1}: </span>{s.customer_name}</p>
                <p className="text-sm text-muted-foreground break-words">{s.has_delivery_address && <span className="mr-1.5 font-bold text-foreground">Leveradres:</span>}{formatAddress(s) ?? "Geen adres bekend"}{s.reorder_hint ? " · adres gewijzigd sinds de bewaarde volgorde" : ""}</p>
                {s.contact_person && <p className="text-sm text-foreground break-words">Contactpersoon: {s.contact_person}</p>}
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {DELIVERY_STATUS_LABEL[status]}
                  {known ? (leg(legs[i] ?? null) ? ` · ${leg(legs[i] ?? null)}` : "") : " · plaats niet herkend, zelf plaatsen"}
                </p>
              </div>
              <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
                <Button type="button" variant="outline" size="icon" className="size-11" disabled={i === 0 || busy} aria-label={`${s.customer_name} omhoog`} onClick={() => move(i, -1)}><ArrowUp className="size-5" /></Button>
                <Button type="button" variant="outline" size="icon" className="size-11" disabled={i === order.length - 1 || busy} aria-label={`${s.customer_name} omlaag`} onClick={() => move(i, 1)}><ArrowDown className="size-5" /></Button>
              </div>
            </li>
          );
        })}
      </ol>
      <p aria-live="polite" className="sr-only">{moved}</p>
      <div className="sticky bottom-2 flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2 shadow-sm">
        <Button type="button" className="min-h-11" disabled={busy || order.length === 0} onClick={save}>{busy ? "Bezig…" : "Volgorde opslaan"}</Button>
        <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={onDone}>Annuleren</Button>
        <span className="text-sm text-muted-foreground">{dirty ? "Wijzigingen nog niet bewaard." : "Dit is de huidige volgorde."}</span>
      </div>
    </div>
  );
}
