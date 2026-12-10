import { InvoiceMailboxConnect, MailboxConnect, WerkbonMailboxConnect, VendorMailboxConnect } from "@/components/MailboxConnect";
import { useCompanyIdentity } from "@/lib/use-company-identity";

export function MailboxInstellingen() {
  const identity = useCompanyIdentity();
  return <section className="space-y-6">
    <h2 className="text-base font-bold">Mailboxen — {identity.name}</h2>
    {!identity.home && <p className="text-sm text-muted-foreground">Bedrijfsmailadres: {identity.profile.email || "Nog niet ingevuld bij Bedrijf"}</p>}
    <section className="space-y-2 border-b border-border pb-5">
      <h3 className="font-semibold">Facturatie</h3>
      <p className="text-sm text-muted-foreground">Facturen en creditnota’s versturen, aankoopfacturen ontvangen{identity.home ? "." : " en offertes versturen."}</p>
      <InvoiceMailboxConnect />
    </section>
    <section className="space-y-2 border-b border-border pb-5">
      <h3 className="font-semibold">Afspraken</h3>
      <p className="text-sm text-muted-foreground">Opdrachtmails ophalen voor de kalender.</p>
      <MailboxConnect />
    </section>
    <section className="space-y-2">
      <h3 className="font-semibold">Algemeen</h3>
      <p className="text-sm text-muted-foreground">Werkbonnen en algemene klantcommunicatie{identity.home ? ", waaronder offertes" : ""} versturen.</p>
      <WerkbonMailboxConnect />
    </section>
    {identity.home && <section className="space-y-2 border-t border-border pt-5">
      <h3 className="font-semibold">Lovable-facturen</h3>
      <VendorMailboxConnect />
    </section>}
  </section>;
}
