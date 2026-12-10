import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { companyAddressLine, companyProfile, type CompanyProfile } from "@/lib/company-profile";
import { enterpriseNumber } from "@/lib/company-id";
import { Textarea } from "@/components/ui/textarea";
import { DocumentLayoutSettings } from "@/components/DocumentLayoutSettings";
import { useOption } from "@/lib/use-modules";
import { RIORY_LOGO_PNG_BASE64 } from "@/lib/riory-logo";
import { ownSettings } from "@/lib/tenant-settings";
import { logoProblem } from "@/lib/brand-logo";
import { InvoiceMailboxConnect } from "@/components/MailboxConnect";
import { Button } from "@/components/ui/button";
import { VoorwaardenUpload } from "@/components/VoorwaardenUpload";

type Patch = Database["public"]["Tables"]["settings"]["Update"];
type Column = "company_street" | "company_house_number" | "company_postal_code" | "company_city" | "company_email" | "company_website" | "company_phone";

const FIELDS: { column: Column; key: keyof CompanyProfile; label: string; type?: string; wide?: boolean }[] = [
  { column: "company_street", key: "street", label: "Straat" },
  { column: "company_house_number", key: "houseNumber", label: "Nr." },
  { column: "company_postal_code", key: "postalCode", label: "Postcode" },
  { column: "company_city", key: "city", label: "Plaats" },
  { column: "company_email", key: "email", label: "Algemeen mailadres", type: "email" },
  { column: "company_website", key: "website", label: "Website" },
  { column: "company_phone", key: "phone", label: "Telefoon", type: "tel" },
];

export function BedrijfInstellingen() {
  const layoutOn = useOption("factuuropmaak");
  const qc = useQueryClient();
  const { data: s } = useQuery({
    queryKey: ["factuurinstellingen"],
    queryFn: async () => (await ownSettings(supabase.from("settings").select("*")).single()).data,
  });

  async function save(patch: Patch) {
    const { error } = await ownSettings(supabase.from("settings").update(patch));
    if (error) toast.error(error.message);
    else toast.success("Opgeslagen");
    qc.invalidateQueries({ queryKey: ["factuurinstellingen"] });
  }

  async function uploadLogo(file: File) {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    }).catch(() => "");
    const problem = logoProblem(dataUrl, file.size);
    if (problem) { toast.error(problem); return; }
    await save({ company_logo: dataUrl });
  }

  if (!s) return <p className="text-muted-foreground">Laden…</p>;
  const profile = companyProfile(s);
  // Een ander bedrijf dan het eerste beheert zijn eigen naam en logo; het eerste houdt het vaste logo.
  const own = s.profile_fallback === false;
  const ent = enterpriseNumber(s.company_vat);
  return (
    <section className="space-y-4">
      {own ? (
        <p className="text-sm text-muted-foreground">
          De gegevens van je bedrijf op één plek. Naam, adres, mailadres, website en logo verschijnen op nieuwe werkbonnen, facturen, creditnota’s, offertes, herinneringen en in klantmails. Reeds verzonden documenten blijven ongewijzigd.
        </p>
      ) : (
      <p className="text-sm text-muted-foreground">
        De gegevens van je bedrijf op één plek. Een leeg veld gebruikt opnieuw de huidige waarde. Adres, mailadres en website verschijnen op nieuwe werkbonnen, facturen, creditnota’s, offertes, contracten, herinneringen, elektronische facturen en in klantmailvoetteksten. Factuurmails behouden boekhouding@riory.be als contactadres. Reeds verzonden documenten en de algemene voorwaarden blijven ongewijzigd.
      </p>
      )}
      <div className="grid gap-3 rounded-md border bg-card p-4 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="bedrijf-naam">Bedrijfsnaam</Label>
          <Input id="bedrijf-naam" defaultValue={s.company_name} onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.company_name) void save({ company_name: v }); else e.target.value = s.company_name; }} />
        </div>
        {FIELDS.map((f) => (
          <div key={f.column} className="space-y-1">
            <Label htmlFor={`bedrijf-${f.column}`}>{f.label}</Label>
            <Input
              id={`bedrijf-${f.column}`}
              type={f.type ?? "text"}
              key={String(profile[f.key] ?? "")}
              defaultValue={String(profile[f.key] ?? "")}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v === profile[f.key]) return;
                void save({ [f.column]: v || null } as Patch);
              }}
            />
          </div>
        ))}
      </div>
      <dl className="grid gap-x-6 gap-y-1 rounded-md border bg-muted/40 p-4 text-sm sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">Adres op één regel</dt><dd className="min-w-0 break-words">{companyAddressLine(profile)}</dd>
        <dt className="text-muted-foreground">Btw-nummer</dt><dd className="min-w-0 break-words">{s.company_vat}</dd>
        {ent ? <><dt className="text-muted-foreground">Ondernemingsnummer</dt><dd>{ent}</dd></> : null}
      </dl>
      <p className="text-sm text-muted-foreground">Btw-nummer, IBAN en BIC pas je aan bij Factuurinstellingen.</p>
      {own && (
        <section className="space-y-2 border-t border-border pt-5">
          <h2 className="text-base font-bold">Mailbox voor facturen en offertes</h2>
          <p className="text-sm text-muted-foreground">Meld één keer aan met de Microsoft 365-mailbox van het e-mailadres hierboven. Facturen, creditnota’s en offertes vertrekken daarna uit die mailbox. Een ander adres wordt geweigerd.</p>
          <InvoiceMailboxConnect />
        </section>
      )}
      <section className="space-y-3 border-t border-border pt-5">
        <h2 className="text-base font-bold">Huisstijl en voorwaarden</h2>
        {own ? (
          <div className="space-y-2">
            {s.company_logo
              ? <img src={s.company_logo} alt={`Logo van ${s.company_name}`} className="h-20 w-auto max-w-full rounded-md border bg-white object-contain p-1" />
              : <p className="text-sm text-muted-foreground">Nog geen logo: documenten tonen alleen je bedrijfsnaam.</p>}
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="bedrijf-logo" className="sr-only">Logo kiezen</Label>
              <Input id="bedrijf-logo" type="file" accept="image/png,image/jpeg" className="max-w-xs" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadLogo(f); }} />
              {s.company_logo && <Button variant="outline" size="sm" onClick={() => { if (confirm("Logo verwijderen? Nieuwe documenten tonen dan alleen je bedrijfsnaam.")) void save({ company_logo: null }); }}>Logo verwijderen</Button>}
            </div>
            <p className="text-sm text-muted-foreground">PNG of JPG, maximaal 400 kB. Het logo komt linksboven op nieuwe documenten.</p>
          </div>
        ) : (
        <img src={`data:image/png;base64,${RIORY_LOGO_PNG_BASE64}`} alt="Riory-logo" className="h-16 w-auto max-w-full object-contain" />
        )}
        {own && <VoorwaardenUpload id="bedrijf-voorwaarden-pdf" name={s.company_terms_name} present={!!s.company_terms_pdf} onSave={save} />}
        <Label htmlFor="bedrijf-voorwaarden">{own ? "Algemene voorwaarden als tekst (wordt niet op documenten gedrukt)" : "Algemene voorwaarden"}</Label>
        <Textarea id="bedrijf-voorwaarden" rows={8} defaultValue={s.terms_text ?? ""} onBlur={(event) => { if (event.target.value !== (s.terms_text ?? "")) void save({ terms_text: event.target.value || null }); }} />
      </section>
      {layoutOn && <DocumentLayoutSettings />}
    </section>
  );
}
