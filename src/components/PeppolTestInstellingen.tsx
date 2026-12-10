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

/** Peppol-testkoppeling van het eigen bedrijf: eigen testsleutel, eigen testadres, alleen de testomgeving. */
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

  const doConnect = useMutation({ mutationFn: () => connect({ data: { key } }), onSuccess: () => { setKey(""); toast.success("Testkoppeling gecontroleerd en bewaard"); done(); }, onError: fail });
  const doDisconnect = useMutation({ mutationFn: () => disconnect(), onSuccess: () => { toast.success("Testkoppeling verwijderd"); done(); }, onError: fail });
  const doSend = useMutation({ mutationFn: () => send(), onSuccess: (r) => { toast.success(`Testfactuur ${r.number} verstuurd naar je eigen testadres`); done(); }, onError: fail });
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
        <h3 className="font-semibold">Peppol testen</h3>
        <p className="text-sm text-muted-foreground">Koppel de testsleutel van je bedrijf. Die komt uit de aparte testomgeving van Peppyrus (customer.test.peppyrus.be), waar je je bedrijf eerst apart aanmeldt; de sleutel van je gewone Peppyrus-account werkt hier niet. Deze koppeling werkt alleen in de testomgeving: er vertrekt geen echt document, en een ontvangen testfactuur komt niet bij je aankopen of in je boekhouding.</p>
      </div>
      {!s.connected ? (
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="peppol-testsleutel">Peppyrus-testsleutel</Label>
            <Input id="peppol-testsleutel" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Sleutel uit customer.test.peppyrus.be" />
          </div>
          <Button disabled={busy || key.trim().length < 8} onClick={() => doConnect.mutate()}>Controleren en bewaren</Button>
        </div>
      ) : (
        <>
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
            <div><dt className="text-muted-foreground">Testsleutel</dt><dd className="font-mono">{s.keyHint}</dd></div>
            <div><dt className="text-muted-foreground">Gecontroleerd</dt><dd>{when(s.checkedAt)}</dd></div>
            <div><dt className="text-muted-foreground">Ontvangstadres (test)</dt><dd className="font-mono">{s.participantId ?? "—"}</dd></div>
            <div><dt className="text-muted-foreground">Verzendadres (test)</dt><dd className="font-mono">{s.senderId ?? "—"}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} onClick={() => doSend.mutate()}>Testfactuur versturen</Button>
            <Button variant="outline" disabled={busy || !s.test} onClick={() => doReceive.mutate()}>Testontvangst controleren</Button>
            <Button variant="outline" disabled={busy} onClick={() => { if (window.confirm("De testkoppeling van dit bedrijf verwijderen?")) doDisconnect.mutate(); }}>Koppeling verwijderen</Button>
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
