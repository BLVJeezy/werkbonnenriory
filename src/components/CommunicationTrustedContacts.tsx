import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmTrustedContact, listTrustedContacts, revokeTrustedContact, type TrustedContact } from "@/lib/communication-timeline.functions";

const PROVENANCE: Record<string, string> = { admin_confirmed: "door de beheerder bevestigd", portal_login: "klant meldde zich hiermee aan in het klantportaal", paid_invoice_delivery: "betaalde factuur naar dit adres verstuurd" };
const ENDED: Record<string, string> = { contact_changed: "gewijzigd op de klantfiche", revoked: "ingetrokken" };
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("nl-BE") : "");
const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Dat is niet gelukt.");

/**
 * Admin-only: which addresses and numbers of this customer may link mail and calls automatically. A contact detail on
 * the customer record is not trusted by itself; it links only after it is confirmed here, and only from that moment.
 */
export function CommunicationTrustedContacts({ customerId }: { customerId: string }) {
  const qc = useQueryClient();
  const list = useServerFn(listTrustedContacts);
  const confirm = useServerFn(confirmTrustedContact);
  const revoke = useServerFn(revokeTrustedContact);
  const [asking, setAsking] = useState<string | null>(null);
  const { data, isError, isPending } = useQuery({ queryKey: ["communication-trusted-contacts", customerId], queryFn: () => list({ data: { customerId } }) });
  const done = () => { setAsking(null); qc.invalidateQueries({ queryKey: ["communication-trusted-contacts", customerId] }); qc.invalidateQueries({ queryKey: ["communication-sync-status"] }); };
  const add = useMutation({ mutationFn: (c: TrustedContact) => confirm({ data: { customerId, kind: c.kind, value: c.value } }), onSuccess: () => { toast.success("Bevestigd. Wat vanaf nu binnenkomt, wordt aan deze klant gekoppeld."); done(); }, onError: fail });
  const remove = useMutation({ mutationFn: (mappingId: string) => revoke({ data: { mappingId } }), onSuccess: () => { toast.success("Ingetrokken."); done(); }, onError: fail });

  const current = (data ?? []).filter((c) => c.onRecord), past = (data ?? []).filter((c) => !c.onRecord);
  return (
    <details className="rounded-md border border-border p-3 text-xs">
      <summary className="cursor-pointer font-semibold">Vertrouwde contactgegevens{data ? ` (${current.filter((c) => c.mappingId).length} van ${current.length})` : ""}</summary>
      <div className="mt-3 space-y-2">
        <p className="text-muted-foreground">Een mail of gesprek wordt alleen automatisch aan deze klant gekoppeld via een hier bevestigd adres of nummer, en alleen vanaf het moment van bevestigen. Wijzigt het gegeven op de klantfiche, dan stopt het koppelen vanzelf.</p>
        {isError ? <p role="alert" className="text-destructive">De contactgegevens konden niet geladen worden.</p>
          : isPending ? <p className="text-muted-foreground">Laden…</p>
          : current.length === 0 ? <p className="text-muted-foreground">Op de klantfiche staat geen mailadres of telefoonnummer.</p>
          : (
            <ul className="space-y-1.5">
              {current.map((c) => {
                const key = `${c.kind}:${c.value}`;
                return (
                  <li key={key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded border border-border p-2">
                    <div className="min-w-0">
                      <div className="break-all font-mono">{c.value}</div>
                      <div className="text-muted-foreground">
                        {c.mappingId ? `Vertrouwd sinds ${day(c.validFrom)}: ${PROVENANCE[c.provenance ?? ""] ?? "bevestigd"}${c.evidence ? ` (${c.evidence})` : ""}.`
                          : c.blocked === "shared" ? "Van een syndicus of gedeeld: wordt nooit automatisch gekoppeld."
                          : c.blocked === "ambiguous" ? "Staat ook bij een andere klant: wordt nooit automatisch gekoppeld."
                          : "Nog niet bevestigd: wordt niet automatisch gekoppeld."}
                      </div>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      {c.mappingId ? <Button size="sm" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate(c.mappingId!)}>Intrekken</Button>
                        : c.blocked ? null
                        : asking === key ? <><Button size="sm" disabled={add.isPending} onClick={() => add.mutate(c)}>Ja, van deze klant</Button><Button size="sm" variant="outline" onClick={() => setAsking(null)}>Annuleren</Button></>
                        : <Button size="sm" variant="outline" onClick={() => setAsking(key)}>Bevestigen</Button>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        {past.length > 0 && (
          <div className="space-y-1 pt-1">
            <div className="font-medium">Eerder vertrouwd</div>
            <ul className="space-y-0.5 text-muted-foreground">
              {past.map((c) => <li key={c.mappingId} className="break-all"><span className="font-mono">{c.value}</span> · {day(c.validFrom)} tot {day(c.validUntil)} · {ENDED[c.endedReason ?? ""] ?? "beëindigd"}</li>)}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}
