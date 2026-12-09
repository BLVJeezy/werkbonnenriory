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

  if (!s) return <p className="text-muted-foreground">Laden…</p>;
  const profile = companyProfile(s);
  const ent = enterpriseNumber(s.company_vat);
  return (
    <section className="space-y-4">
      <p className="text-sm text-muted-foreground">
        De gegevens van je bedrijf op één plek. Een leeg veld gebruikt opnieuw de huidige waarde. Adres, mailadres en website verschijnen op nieuwe werkbonnen, facturen, creditnota’s, offertes, contracten, herinneringen, elektronische facturen en in klantmailvoetteksten. Factuurmails behouden boekhouding@riory.be als contactadres. Reeds verzonden documenten en de algemene voorwaarden blijven ongewijzigd.
      </p>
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
      <section className="space-y-3 border-t border-border pt-5">
        <h2 className="text-base font-bold">Huisstijl en voorwaarden</h2>
        <img src={`data:image/png;base64,${RIORY_LOGO_PNG_BASE64}`} alt="Riory-logo" className="h-16 w-auto max-w-full object-contain" />
        <Label htmlFor="bedrijf-voorwaarden">Algemene voorwaarden</Label>
        <Textarea id="bedrijf-voorwaarden" rows={8} defaultValue={s.terms_text ?? ""} onBlur={(event) => { if (event.target.value !== (s.terms_text ?? "")) void save({ terms_text: event.target.value || null }); }} />
      </section>
      {layoutOn && <DocumentLayoutSettings />}
    </section>
  );
}
