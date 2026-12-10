import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InvoiceMailboxConnect, MailboxConnect, WerkbonMailboxConnect, VendorMailboxConnect } from "@/components/MailboxConnect";
import { useCompanyIdentity } from "@/lib/use-company-identity";
import { saveTenantMailboxes, tenantMailboxes } from "@/lib/tenant-mailboxes.functions";

type Purpose = "invoice" | "appointment" | "general";
const EMPTY: Record<Purpose, string> = { invoice: "", appointment: "", general: "" };
const STATUS_KEYS = ["invoice_mailbox_status", "invoice-mailbox-status", "outlook_status", "werkbon_mailbox_status"];

export function MailboxInstellingen() {
  const identity = useCompanyIdentity();
  const qc = useQueryClient();
  const load = useServerFn(tenantMailboxes);
  const save = useServerFn(saveTenantMailboxes);
  const own = !identity.home && identity.ready;
  const { data } = useQuery({ queryKey: ["tenant-mailboxes"], enabled: own, queryFn: () => load() });
  const [form, setForm] = useState(EMPTY);
  useEffect(() => { if (data) setForm({ invoice: data.invoice, appointment: data.appointment, general: data.general }); }, [data]);
  const changed = !!data && (["invoice", "appointment", "general"] as const).some((p) => form[p].trim().toLowerCase() !== data[p]);
  const saveNow = async () => {
    await save({ data: form });
    await Promise.all(["tenant-mailboxes", ...STATUS_KEYS].map((key) => qc.invalidateQueries({ queryKey: [key] })));
  };
  const mutation = useMutation({
    mutationFn: saveNow,
    onSuccess: () => { toast.success("Mailadressen bewaard"); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Bewaren mislukt"),
  });

  /** The button follows what is typed: koppelen bewaart het adres eerst en vraagt dan die mailbox. */
  const pending = (purpose: Purpose) => {
    if (!own || !data) return {};
    const typed = form[purpose].trim().toLowerCase();
    if (typed === data[purpose]) return {};
    return { typed: typed || data.companyEmail || undefined, beforeConnect: saveNow };
  };

  const address = (purpose: Purpose, label: string) => own && (
    <div className="max-w-md space-y-1">
      <Label htmlFor={`mailbox-${purpose}`}>{label}</Label>
      <Input
        id={`mailbox-${purpose}`} type="email" inputMode="email" autoComplete="off"
        placeholder={data?.companyEmail || "naam@jouwbedrijf.be"}
        value={form[purpose]} disabled={!data}
        onChange={(e) => setForm((f) => ({ ...f, [purpose]: e.target.value }))}
      />
    </div>
  );

  return <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); mutation.mutate(); }}>
    <h2 className="text-base font-bold">Mailboxen — {identity.name}</h2>
    {own && <p className="text-sm text-muted-foreground">
      Vul per onderdeel het mailadres in dat je bedrijf ervoor gebruikt, en koppel de mailbox door je met dat adres aan te melden.
      {data?.companyEmail ? ` Laat je een vak leeg, dan geldt ${data.companyEmail}.` : " Een leeg vak gebruikt het bedrijfsmailadres uit het tabblad Bedrijf; dat is nog niet ingevuld."}
    </p>}
    <section className="space-y-3 border-b border-border pb-5">
      <h3 className="font-semibold">Facturatie</h3>
      <p className="text-sm text-muted-foreground">Facturen en creditnota’s versturen, aankoopfacturen ontvangen{identity.home ? "." : " en offertes versturen."}</p>
      {address("invoice", "Mailadres voor facturatie")}
      <InvoiceMailboxConnect {...pending("invoice")} />
    </section>
    <section className="space-y-3 border-b border-border pb-5">
      <h3 className="font-semibold">Afspraken</h3>
      <p className="text-sm text-muted-foreground">Opdrachtmails ophalen voor de kalender.</p>
      {address("appointment", "Mailadres voor afspraken")}
      <MailboxConnect {...pending("appointment")} />
    </section>
    <section className="space-y-3">
      <h3 className="font-semibold">Algemeen</h3>
      <p className="text-sm text-muted-foreground">Werkbonnen en algemene klantcommunicatie{identity.home ? ", waaronder offertes" : ""} versturen.</p>
      {address("general", "Mailadres voor algemene klantmail")}
      <WerkbonMailboxConnect {...pending("general")} />
    </section>
    {own && <div className="flex flex-wrap items-center gap-3 border-t border-border pt-5">
      <Button type="submit" disabled={!changed || mutation.isPending}>{mutation.isPending ? "Bewaren…" : "Mailadressen bewaren"}</Button>
      {changed && <span className="text-sm text-muted-foreground">Koppelen bewaart de adressen ook meteen.</span>}
    </div>}
    {identity.home && <section className="space-y-2 border-t border-border pt-5">
      <h3 className="font-semibold">Lovable-facturen</h3>
      <VendorMailboxConnect />
    </section>}
  </form>;
}
