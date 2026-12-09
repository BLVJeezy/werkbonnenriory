/**
 * Eén leespunt voor de contactgegevens van het bedrijf (adres, mail, website, telefoon).
 * Een leeg of ontbrekend veld valt terug op de waarde die vandaag vast in de documenten staat,
 * zodat geen enkel document verandert zolang de beheerder niets aanpast.
 */
export type CompanyProfile = {
  street: string;
  houseNumber: string;
  postalCode: string;
  city: string;
  email: string;
  website: string;
  phone: string;
};

export type CompanyProfileSource = {
  company_street?: string | null;
  company_house_number?: string | null;
  company_postal_code?: string | null;
  company_city?: string | null;
  company_email?: string | null;
  company_website?: string | null;
  company_phone?: string | null;
};

export const DEFAULT_COMPANY_PROFILE: CompanyProfile = {
  street: "Natveld",
  houseNumber: "47",
  postalCode: "3740",
  city: "Bilzen",
  email: "info@riory.be",
  website: "www.riory.be",
  phone: "",
};

const pick = (value: string | null | undefined, fallback: string) => (value ?? "").trim() || fallback;

export function companyProfile(s?: CompanyProfileSource | null): CompanyProfile {
  const d = DEFAULT_COMPANY_PROFILE;
  return {
    street: pick(s?.company_street, d.street),
    houseNumber: pick(s?.company_house_number, d.houseNumber),
    postalCode: pick(s?.company_postal_code, d.postalCode),
    city: pick(s?.company_city, d.city),
    email: pick(s?.company_email, d.email),
    website: pick(s?.company_website, d.website),
    phone: pick(s?.company_phone, d.phone),
  };
}

/** "Natveld 47" */
export const companyStreetLine = (p: CompanyProfile) => `${p.street} ${p.houseNumber}`.trim();
/** "Natveld 47, 3740 Bilzen" */
export const companyAddressLine = (p: CompanyProfile) => `${companyStreetLine(p)}, ${p.postalCode} ${p.city}`;
