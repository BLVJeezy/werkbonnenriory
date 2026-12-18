import { z } from "zod";
import type { ModuleKey } from "./modules";

/**
 * Onderdelen die een nieuw bedrijf niet krijgt: ze draaien op koppelingen, gegevens of juridische teksten van het eerste
 * bedrijf (Riory). De platformbeheerder kan ze per bedrijf vrijgeven zodra dat bedrijf er zijn eigen versie van heeft.
 */
export const DEFAULT_LOCKED_MODULES: ModuleKey[] = ["loon", "boekhouding", "medewerkers", "interventiekaart", "contracten", "nieuwsbrieven"];

export const newTenantSchema = z.object({
  name: z.string().trim().min(2, "Geef de naam van het bedrijf.").max(120),
  contactEmail: z.string().trim().toLowerCase().email("Geef een geldig contactadres."),
  adminEmail: z.string().trim().toLowerCase().email("Geef een geldig e-mailadres voor de beheerder."),
  adminPassword: z.string().min(10, "Kies een wachtwoord van minstens 10 tekens.").max(72),
});
export type NewTenantInput = z.infer<typeof newTenantSchema>;

/** Onderdelen die voorlopig alleen bij het eerste bedrijf werken: ze draaien op zijn koppelingen (tijdklok, loon, historiek). */
export const HOME_ONLY_MODULES: ModuleKey[] = ["loon", "medewerkers", "interventiekaart"];

export type PlatformTenant = {
  id: string; name: string; contact_email: string; status: string; is_home: boolean; locked_modules: string[]; options_off: string[]; document_mode: import("./company-documents").DocumentMode; created_at: string; logins: number;
};

export const newPlatformAdminSchema = z.object({
  email: z.string().trim().toLowerCase().email("Geef een geldig e-mailadres."),
  password: z.string().min(12, "Kies een wachtwoord van minstens 12 tekens.").max(72),
});

/** Een extra beheerder voor een bestaand bedrijf, aangemaakt door de globale beheerder. */
export const tenantLoginSchema = z.object({
  tenantId: z.string().uuid(),
  email: z.string().trim().toLowerCase().email("Geef een geldig e-mailadres."),
  password: z.string().min(10, "Kies een wachtwoord van minstens 10 tekens.").max(72),
});
export const tenantIdSchema = z.object({ tenantId: z.string().uuid() });
export const ROLE_LABELS: Record<string, string> = { admin: "Beheerder", technician: "Ploeg", marketing: "Marketing" };
