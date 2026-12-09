import type { CompanyRole } from "@/lib/bedrijven/api";
import { disabledModules, type CompanyModule } from "@/lib/bedrijven/modules";
import { PilotError } from "@/lib/bedrijven/transport";
import type { PlatformTransport } from "./transport";

/** Lees- en schrijfbewerkingen van het platformbeheer. Wie dit mag, beslist de database; dit bestand geeft alleen door. */
export type PlatformCompany = {
  id: string; name: string; org_number: string | null; active: boolean; created_at: string;
  disabled: CompanyModule[]; members: number; owners: number;
};
export type PlatformMember = { user_id: string; email: string; display_name: string; role: CompanyRole; active: boolean };
export type PlatformLogEntry = { id: number; action: string; detail: string; created_at: string };
export type PlatformCompanyDetail = { company: Omit<PlatformCompany, "members" | "owners">; members: PlatformMember[]; log: PlatformLogEntry[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: string) => {
  if (!UUID.test(value)) throw new PilotError("Geen toegang", "42501");
  return value;
};
type RawCompany = { id: string; name: string; org_number: string | null; active: boolean; created_at: string; modules_off: unknown; members?: number; owners?: number };
const company = (c: RawCompany) => ({
  id: c.id, name: c.name, org_number: c.org_number, active: !!c.active, created_at: String(c.created_at), disabled: disabledModules(c.modules_off),
});

/** Naam van de aangemelde platformbeheerder, of null wanneer deze login geen platformbeheerder is. */
export async function platformAdmin(t: PlatformTransport): Promise<string | null> {
  try {
    return (await t.rpc<{ display_name: string } | null>("platform_admin_whoami", {}))?.display_name ?? null;
  } catch (error) {
    if (error instanceof PilotError && error.code === "42501") return null;
    throw error;
  }
}

export const listCompanies = async (t: PlatformTransport): Promise<PlatformCompany[]> =>
  ((await t.rpc<RawCompany[] | null>("platform_admin_overview", {})) ?? []).map((c) => ({ ...company(c), members: Number(c.members ?? 0), owners: Number(c.owners ?? 0) }));

export async function companyDetail(t: PlatformTransport, companyId: string): Promise<PlatformCompanyDetail> {
  const raw = await t.rpc<{ company: RawCompany; members: PlatformMember[]; log: PlatformLogEntry[] }>("platform_admin_company", { _company: id(companyId) });
  return { company: company(raw.company), members: raw.members ?? [], log: (raw.log ?? []).map((l) => ({ ...l, id: Number(l.id), created_at: String(l.created_at) })) };
}

export const createCompany = (t: PlatformTransport, c: { name: string; orgNumber: string; ownerEmail: string; ownerName: string }) =>
  t.rpc<string>("platform_admin_create_company", { _name: c.name, _org_number: c.orgNumber || null, _owner_email: c.ownerEmail, _owner_name: c.ownerName });

export const addAccess = (t: PlatformTransport, companyId: string, m: { email: string; role: CompanyRole; displayName: string }) =>
  t.rpc<string>("platform_admin_add_member", { _company: id(companyId), _email: m.email, _role: m.role, _display_name: m.displayName });

export const setAccess = (t: PlatformTransport, companyId: string, m: Pick<PlatformMember, "user_id" | "role" | "display_name" | "active">) =>
  t.rpc<void>("platform_admin_set_member", { _company: id(companyId), _user: id(m.user_id), _role: m.role, _display_name: m.display_name, _active: m.active });

export const setCompanyActive = (t: PlatformTransport, companyId: string, active: boolean) =>
  t.rpc<void>("platform_admin_set_company_active", { _company: id(companyId), _active: active });

/** Bewaart alleen welke onderdelen uit staan; er wordt nooit iets gewist. */
export const setCompanyModules = (t: PlatformTransport, companyId: string, disabled: CompanyModule[]) =>
  t.rpc<void>("platform_admin_set_modules", { _company: id(companyId), _disabled: disabledModules(disabled) });

/** De nieuwe lijst van uitgeschakelde onderdelen nadat één onderdeel aan of uit is gezet. */
export const toggleModule = (disabled: CompanyModule[], key: CompanyModule, enabled: boolean): CompanyModule[] =>
  disabledModules(enabled ? disabled.filter((k) => k !== key) : [...disabled, key]);

export const LOG_LABEL: Record<string, string> = {
  bedrijf_aangemaakt: "Bedrijf aangemaakt",
  toegang_toegevoegd: "Toegang toegevoegd",
  toegang_gewijzigd: "Toegang gewijzigd",
  bedrijf_geactiveerd: "Bedrijf geactiveerd",
  bedrijf_gedeactiveerd: "Bedrijf gedeactiveerd",
  onderdelen_gewijzigd: "Onderdelen gewijzigd",
};
