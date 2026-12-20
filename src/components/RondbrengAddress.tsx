import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatAddress } from "@/lib/address";
import { DELIVERY_ADDRESS_MAX, deliveryAddressInput, type DeliveryAddress, type DeliveryStop } from "@/lib/delivery-rounds";

const EMPTY: DeliveryAddress = { street: "", house_number: "", postal_code: "", city: "" };

/**
 * De beheerder zet op één klantregel een apart leveradres, wijzigt het of wist het. Alleen deze regel van de lijst verandert:
 * de klantenfiche, projecten en facturatiegegevens blijven ongemoeid. Het oorspronkelijke adres wordt alleen hier, voor de beheerder, opgehaald.
 */
export function RondbrengAddress({ stop, onDone }: { stop: DeliveryStop; onDone: (changed: boolean) => void }) {
  const [typed, setTyped] = useState<DeliveryAddress | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const base = useQuery({
    queryKey: ["delivery", "stop-address", stop.id], gcTime: 0, staleTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("delivery_stops")
        .select("street, house_number, postal_code, city, delivery_street, delivery_house_number, delivery_postal_code, delivery_city").eq("id", stop.id).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const row = base.data;
  const current: DeliveryAddress = row?.delivery_street != null
    ? { street: row.delivery_street, house_number: row.delivery_house_number ?? "", postal_code: row.delivery_postal_code ?? "", city: row.delivery_city ?? "" }
    : EMPTY;
  const form = typed ?? current;
  const has = row?.delivery_street != null;
  const original = row ? formatAddress(row) : null;
  const set = (key: keyof DeliveryAddress, value: string) => { setProblem(""); setTyped({ ...form, [key]: value }); };

  const save = async (input: DeliveryAddress) => {
    if (busy || !row) return;
    const checked = deliveryAddressInput(input);
    if ("error" in checked) { setProblem(checked.error); return; }
    const v = checked.value ?? EMPTY;
    setBusy(true);
    const { error } = await supabase.rpc("delivery_stop_address", { _stop: stop.id, _street: v.street, _house_number: v.house_number, _postal_code: v.postal_code, _city: v.city });
    setBusy(false);
    if (error) { setProblem(error.message || "Het leveradres kon niet bewaard worden. Probeer opnieuw."); return; }
    toast.success(checked.value ? "Leveradres bewaard" : "Leveradres gewist");
    onDone(true);
  };
  const id = `leveradres-${stop.id}`;
  const field = (key: keyof DeliveryAddress, label: string, max: number, auto: string, mode?: "numeric") => (
    <label className="block min-w-0 space-y-1">
      <span className="block text-xs font-bold uppercase text-muted-foreground">{label}</span>
      <Input className="h-11" value={form[key]} maxLength={max} autoComplete={auto} {...(mode ? { inputMode: mode } : {})} disabled={!row || busy}
        aria-invalid={problem ? true : undefined} aria-describedby={`${id}-uitleg`} onChange={(e) => set(key, e.target.value)} />
    </label>
  );

  return (
    <form className="space-y-2" aria-label={`Leveradres van ${stop.customer_name}`} noValidate onSubmit={(e) => { e.preventDefault(); void save(form); }}>
      <p className="text-sm font-bold text-foreground">Leveradres voor deze lijst</p>
      {base.isError ? (
        <p role="alert" className="text-sm text-destructive">Het adres kon niet geladen worden. Sluit en probeer opnieuw.</p>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
            {field("street", "Straat", DELIVERY_ADDRESS_MAX.street, "off")}
            {field("house_number", "Nr.", DELIVERY_ADDRESS_MAX.house_number, "off")}
          </div>
          <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
            {field("postal_code", "Postcode", 10, "off")}
            {field("city", "Plaats", DELIVERY_ADDRESS_MAX.city, "off")}
          </div>
          <p id={`${id}-uitleg`} className="text-sm text-muted-foreground">
            {base.isPending ? "Adres laden…" : <>
              Vul alle vier de velden in. Dit adres geldt alleen op deze lijst: de klantenfiche, projecten en facturen wijzigen niet.{" "}
              {has
                ? <>Wissen zet het oorspronkelijke adres van deze lijst terug: <strong>{original ?? "geen adres bekend"}</strong>.</>
                : <>Zonder leveradres blijft het huidige adres van deze lijst gelden: <strong>{original ?? "geen adres bekend"}</strong>.</>}
            </>}
          </p>
        </>
      )}
      {problem && <p role="alert" className="text-sm font-semibold text-destructive">{problem}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11" disabled={busy || !row}>{busy ? "Bezig…" : "Leveradres opslaan"}</Button>
        {has && <Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => save(EMPTY)}>Leveradres wissen</Button>}
        <Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => onDone(false)}>Annuleren</Button>
      </div>
    </form>
  );
}
