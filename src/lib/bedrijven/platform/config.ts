/**
 * Instellingen van het platformbeheer. Zelfde eigen backend als de bedrijvenomgeving, maar een
 * EIGEN adres: het beheer opent nooit op een adres waar bedrijven zich aanmelden en nooit op een
 * adres van de bestaande app. Zonder volledige instellingen blijft het dicht.
 */
import { resolvePilotConfig, type PilotConfig, type PilotEnv } from "@/lib/bedrijven/config";

export type PlatformEnv = PilotEnv & {
  /** Toegelaten adressen van het platformbeheer (VITE_PILOT_ADMIN_ORIGINS). */
  adminOrigins?: string | undefined;
};

const list = (value: string | undefined) => (value ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "").toLowerCase()).filter(Boolean);

/** True wanneer een beheeradres ook als bedrijfsadres is opgegeven. */
export const sharesCompanyOrigin = (env: PlatformEnv) => {
  const company = list(env.pilotOrigins);
  return list(env.adminOrigins).some((origin) => company.includes(origin));
};

export function resolvePlatformConfig(env: PlatformEnv, origin: string): PilotConfig {
  if (sharesCompanyOrigin(env)) return { ok: false, reason: "origin_not_allowed" };
  const config = resolvePilotConfig({ ...env, pilotOrigins: env.adminOrigins }, origin);
  return config.ok ? { ...config, storageKey: `${config.storageKey}-beheer` } : config;
}

/** De instellingen zoals ze in deze build staan. Alleen in de browser aanroepen. */
export function platformConfigFromBuild(origin: string): PilotConfig {
  const env = import.meta.env;
  return resolvePlatformConfig(
    {
      pilotUrl: env["VITE_PILOT_SUPABASE_URL"],
      pilotKey: env["VITE_PILOT_SUPABASE_PUBLISHABLE_KEY"],
      pilotOrigins: env["VITE_PILOT_ORIGINS"],
      adminOrigins: env["VITE_PILOT_ADMIN_ORIGINS"],
      legacyUrl: env["VITE_SUPABASE_URL"],
      legacyKey: env["VITE_SUPABASE_PUBLISHABLE_KEY"],
      legacyProjectId: env["VITE_SUPABASE_PROJECT_ID"],
    },
    origin,
  );
}
