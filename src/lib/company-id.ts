import { DEFAULT_COMPANY_PROFILE, companyAddressLine, type CompanyProfile } from "./company-profile";
/** Het ondernemingsnummer (KBO/BCE) is voor Belgische ondernemingen hetzelfde cijfer als het btw-nummer, zonder de landcode "BE". */
export function enterpriseNumber(vat: string | null | undefined): string | null {
  if (!vat) return null;
  const digits = vat.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^BE/, "");
  if (!/^\d{10}$/.test(digits)) return null;
  return `${digits.slice(0, 4)}.${digits.slice(4, 7)}.${digits.slice(7)}`;
}

/** Voettekst voor pdf-documenten: firma, adres, btw, ondernemingsnummer en contact. */
export const supplierFooterLine = (company: { name: string; vat: string; profile?: CompanyProfile }) => {
  const ent = enterpriseNumber(company.vat);
  const p = company.profile ?? DEFAULT_COMPANY_PROFILE;
  return [company.name, companyAddressLine(p), company.vat, ent ? `Ondernemingsnummer ${ent}` : "", p.email, p.website]
    .filter(Boolean)
    .join("  -  ");
};

export function supplierFooterLines(company: Parameters<typeof supplierFooterLine>[0], lines: 1 | 2 = 1): string[] {
  if (lines === 1) return [supplierFooterLine(company)];
  const p = company.profile ?? DEFAULT_COMPANY_PROFILE;
  const ent = enterpriseNumber(company.vat);
  return [
    [company.name, companyAddressLine(p)].filter(Boolean).join("  -  "),
    [company.vat, ent ? `Ondernemingsnummer ${ent}` : "", p.email, p.website].filter(Boolean).join("  -  "),
  ];
}
