import { ownSettings } from "./tenant-settings";
import { brandStyle, type BrandStyle } from "./brand-style";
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
  /** Alleen bij andere bedrijven dan het eerste: eigen naam en btw-nummer, en dus geen Riory-logo, -voorwaarden of -terugvalwaarden. */
  ownBrand?: { name: string; vat: string; /** Eigen logo als data-URL (png of jpeg). */ logo?: string; /** Kleineondernemersregeling: documenten zonder btw, met de wettelijke vermelding. */ vatExempt?: boolean; /** Eigen algemene voorwaarden als PDF (base64). */ termsPdf?: string; /** Eigen huisstijl voor documenten en mails; zonder blijft de standaardopmaak. */ style?: BrandStyle };
};

export type CompanyProfileSource = {
  company_street?: string | null;
  company_house_number?: string | null;
  company_postal_code?: string | null;
  company_city?: string | null;
  company_email?: string | null;
  company_website?: string | null;
  company_phone?: string | null;
  company_name?: string | null;
  company_vat?: string | null;
  /** false = bedrijf zonder terugval op de vaste Riory-gegevens. */
  profile_fallback?: boolean | null;
  company_logo?: string | null;
  company_terms_pdf?: string | null;
  vat_exempt?: boolean | null;
  brand_style?: unknown;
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
  if (s?.profile_fallback === false) {
    const own = (value: string | null | undefined) => (value ?? "").trim();
    const style = brandStyle(s.brand_style);
    return {
      street: own(s.company_street), houseNumber: own(s.company_house_number), postalCode: own(s.company_postal_code), city: own(s.company_city),
      email: own(s.company_email), website: own(s.company_website), phone: own(s.company_phone),
      ownBrand: { name: own(s.company_name), vat: own(s.company_vat), ...(s.company_logo ? { logo: s.company_logo } : {}), ...(s.vat_exempt === true ? { vatExempt: true } : {}), ...(s.company_terms_pdf ? { termsPdf: s.company_terms_pdf } : {}), ...(style ? { style } : {}) },
    };
  }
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

type SettingsQuery = { maybeSingle: () => PromiseLike<{ data: unknown }> };
type SettingsReader = {
  from: (table: "settings") => { select: (columns: string) => SettingsQuery };
  rpc?: (fn: "company_settings") => { select: (columns: string) => SettingsQuery };
};
const PROFILE_COLUMNS = "company_street,company_house_number,company_postal_code,company_city,company_email,company_website,company_phone,company_name,company_vat,profile_fallback,company_logo,vat_exempt,company_terms_pdf,brand_style";

/**
 * Leest de bedrijfsgegevens voor een document. Lukt het lezen niet, dan gelden de vaste waarden:
 * een document mag nooit mislukken of blijven hangen omdat deze gegevens niet opgehaald konden worden.
 */
export async function loadCompanyProfile(client: unknown, tenantId?: string | null): Promise<CompanyProfile> {
  try {
    const reader = client as SettingsReader;
    const { data } = await ownSettings(reader.from("settings").select(PROFILE_COLUMNS), tenantId).maybeSingle();
    // Wie geen beheerder is, leest de instellingen niet rechtstreeks maar via de afgeschermde leesweg.
    const own = data ?? (tenantId || !reader.rpc ? null : (await reader.rpc("company_settings").select(PROFILE_COLUMNS).maybeSingle()).data);
    return companyProfile(own as CompanyProfileSource | null);
  } catch {
    return companyProfile(null);
  }
}
