import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { connectTenantPeppol, disconnectTenantPeppol, receiveTenantPeppolTest, sendTenantPeppolTest, tenantPeppolStatus } from "@/lib/tenant-peppol.functions";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("nl-BE", { dateStyle: "short", timeStyle: "short" }) : "—");
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Mislukt");

/** Peppol-koppeling van het eigen bedrijf: eigen Peppyrus-sleutel (echte of testomgeving) en eigen Peppol-adres. */
export function PeppolTestInstellingen() {
  const qc = useQueryClient();
  const [key, setKey] = useState("");
  const status = useServerFn(tenantPeppolStatus);
  const connect = useServerFn(connectTenantPeppol);
  const disconnect = useServerFn(disconnectTenantPeppol);
  const send = useServerFn(sendTenantPeppolTest);
  const receive = useServerFn(receiveTenantPeppolTest);
  const { data: s } = useQuery({ queryKey: ["peppol-test"], queryFn: () => status() });
  const done = () => qc.invalidateQueries({ queryKey: ["peppol-test"] });

  const doConnect = useMutation({ mutationFn: () => connect({ data: { key } }), onSuccess: () => { setKey(""); toast.success("Peppol-koppeling gecontroleerd en bewaard"); done(); }, onError: fail });
  const doDisconnect = useMutation({ mutationFn: () => disconnect(), onSuccess: () => { toast.success("Peppol-koppeling verwijderd"); done(); }, onError: fail });
  const doSend = useMutation({ mutationFn: () => send(), onSuccess: (r) => { toast.success(`Testfactuur ${r.number} verstuurd naar je eigen Peppol-adres`); done(); }, onError: fail });
  const doReceive = useMutation({
    mutationFn: () => receive(),
    onSuccess: (r) => { if (r.received) toast.success("Testfactuur ontvangen"); else toast.message("Nog niet aangekomen. Probeer over een minuut opnieuw."); done(); },
    onError: fail,
  });
  const busy = doConnect.isPending || doDisconnect.isPending || doSend.isPending || doReceive.isPending;

  if (!s || !s.available) return null;
  return (
    <section className="space-y-3 rounded-md border bg-card p-4 sm:col-span-2">
      <div className="space-y-1">
        <h3 className="font-semibold">Peppol-koppeling</h3>
        <p className="text-sm text-muted-foreground">Koppel de sleutel van de Peppyrus-account van je eigen bedrijf. De app herkent zelf of het de echte omgeving of de testomgeving is. Met de testfactuur stuur je een duidelijk gemerkte proeffactuur naar je eigen Peppol-adres; ze komt niet bij je aankopen of in je boekhouding.</p>
      </div>
      {!s.connected ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="peppol-testsleutel">Peppyrus-sleutel</Label>
            <Input id="peppol-testsleutel" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Sleutel uit je Peppyrus-account" />
          </div>
          <Button disabled={busy || key.trim().length < 8} onClick={() => doConnect.mutate()}>Controleren en bewaren</Button>
        </div>
      ) : (
        <>
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Omgeving</dt><dd className="font-semibold">{s.environment === "live" ? "Echte omgeving" : "Testomgeving"}</dd></div>
            <div><dt className="text-muted-foreground">Sleutel</dt><dd className="font-mono">{s.keyHint}</dd></div>
            <div><dt className="text-muted-foreground">Gecontroleerd</dt><dd>{when(s.checkedAt)}</dd></div>
            <div><dt className="text-muted-foreground">Ontvangstadres</dt><dd className="font-mono">{s.participantId ?? "—"}</dd></div>
            <div><dt className="text-muted-foreground">Verzendadres</dt><dd className="font-mono">{s.senderId ?? "—"}</dd></div>
          </dl>
          <p className="text-sm">{s.environment === "live"
            ? "Facturen en creditnota’s naar Belgische zakelijke klanten met een btw-nummer vertrekken nu ook via Peppol, naast de mail. Aankoopfacturen die via Peppol binnenkomen, verschijnen automatisch bij Aankoopfacturen om na te kijken."
            : "Dit is een testsleutel: je gewone facturen gaan niet via Peppol en er komen geen aankoopfacturen binnen. Koppel daarvoor de sleutel van de echte omgeving."}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => doSend.mutate()}>Testfactuur versturen</Button>
            <Button variant="outline" disabled={busy || !s.test} onClick={() => doReceive.mutate()}>Testontvangst controleren</Button>
            <Button variant="outline" disabled={busy} onClick={() => { if (window.confirm("De Peppol-koppeling van dit bedrijf verwijderen?")) doDisconnect.mutate(); }}>Koppeling verwijderen</Button>
          </div>
          {s.test && (
            <p className="rounded-md border border-border bg-muted/40 p-3 text-sm">
              Laatste test: <span className="font-mono">{s.test.number}</span>, verstuurd {when(s.test.sentAt)}.{" "}
              {s.test.receivedAt
                ? <strong>Ontvangen {when(s.test.receivedAt)}{s.test.total != null ? ` (totaal € ${s.test.total.toFixed(2).replace(".", ",")})` : ""}.</strong>
                : "Nog niet ontvangen."}
            </p>
          )}
        </>
      )}
    </section>
  );
}
