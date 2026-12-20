import { useState } from "react";
import { createPortal } from "react-dom";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatAddress } from "@/lib/address";
import { DELIVERY_STATUS_LABEL, deliveryStatus, type DeliveryStop } from "@/lib/delivery-rounds";

export type PrintScope = "alles" | "open";

/** Het afdrukblad zelf: alleen zichtbaar op papier, als enige inhoud van de pagina (zie .delivery-print in styles.css). */
function Sheet({ roundName, assignee, rows, total, scope, saved }: { roundName: string; assignee: string | null; rows: { n: number; stop: DeliveryStop }[]; total: number; scope: PrintScope; saved: boolean }) {
  const today = new Date().toLocaleDateString("nl-BE", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Brussels" });
  return createPortal(
    <div className="delivery-print" data-testid="delivery-print">
      <h1>Rondbrenglijst: {roundName}</h1>
      <p className="delivery-print-meta">
        {scope === "open" ? `Alleen nog te doen: ${rows.length} van ${total} adressen` : `Alle adressen: ${rows.length}`}
        {" · "}{saved ? "in de bewaarde volgorde" : "per postcode en straat"}
        {assignee ? ` · Uitvoerder: ${assignee}` : ""}{" · "}Afgedrukt op {today}
      </p>
      <table>
        <thead>
          <tr><th className="c-n">Nr.</th><th className="c-box">Klaar</th><th>Klant</th><th>Adres</th><th className="c-status">Status</th><th className="c-note">Notitie</th></tr>
        </thead>
        <tbody>
          {rows.map(({ n, stop }) => {
            const status = deliveryStatus(stop.status);
            return (
              <tr key={stop.id}>
                <td className="c-n">{n}</td>
                <td className="c-box"><span className="box" /></td>
                <td><strong>{stop.customer_name}</strong>{stop.contact_person && <><br />Contact: {stop.contact_person}</>}</td>
                <td>{formatAddress(stop) ?? "Geen adres bekend"}</td>
                <td className="c-status">{DELIVERY_STATUS_LABEL[status]}{status !== "open" && stop.note ? <><br />{stop.note}</> : null}</td>
                <td className="c-note" />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>,
    document.body,
  );
}

/** Keuze alles of alleen nog te doen, daarna afdrukken via het afdrukvenster van het toestel. Er wordt niets verstuurd of bewaard. */
export function RondbrengPrint({ roundName, assignee, ordered, saved, onClose }: { roundName: string; assignee: string | null; ordered: DeliveryStop[]; saved: boolean; onClose: () => void }) {
  const [scope, setScope] = useState<PrintScope>("alles");
  const numbered = ordered.map((stop, i) => ({ n: i + 1, stop }));
  const open = numbered.filter((r) => deliveryStatus(r.stop.status) === "open");
  const rows = scope === "open" ? open : numbered;
  const choices: { key: PrintScope; label: string }[] = [
    { key: "alles", label: `Alle adressen (${numbered.length})` },
    { key: "open", label: `Alleen nog te doen (${open.length})` },
  ];
  return (
    <div className="space-y-3 rounded-lg border bg-muted/40 p-3" role="region" aria-label={`Afdrukken van ${roundName}`}>
      <fieldset className="space-y-2">
        <legend className="text-xs font-bold uppercase text-muted-foreground">Wat wil je afdrukken?</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {choices.map((c) => (
            <label key={c.key} className="flex min-h-11 items-center gap-2 text-sm font-semibold text-foreground">
              <input type="radio" className="size-5 accent-primary" name={`afdruk-${roundName}`} checked={scope === c.key} onChange={() => setScope(c.key)} />
              {c.label}
            </label>
          ))}
        </div>
      </fieldset>
      <p className="text-sm text-muted-foreground">
        Je drukt alleen deze lijst af, op A4, met dezelfde nummers als op het scherm en een vakje om af te vinken. Er wordt niets verstuurd.
      </p>
      {rows.length === 0 && <p className="text-sm text-foreground">Er is niets om af te drukken in deze keuze.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="min-h-11" disabled={rows.length === 0} onClick={() => window.print()}><Printer className="size-4" />Nu afdrukken</Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>Sluiten</Button>
      </div>
      {rows.length > 0 && <Sheet roundName={roundName} assignee={assignee} rows={rows} total={numbered.length} scope={scope} saved={saved} />}
    </div>
  );
}
