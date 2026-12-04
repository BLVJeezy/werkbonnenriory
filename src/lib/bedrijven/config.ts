/**
 * Configuratie van de aparte bedrijvenomgeving (/bedrijven).
 *
 * Deze omgeving gebruikt een EIGEN backend en een EIGEN login, los van de bestaande werkbonnenapp.
 * Zonder volledige, geldige instellingen blijft ze dicht: er is geen terugval op de bestaande
 * verbinding, sleutel of login. Alle controles zijn zuiver en getest in config.test.ts.
 */
export type PilotEnv = {
  /** Backend van de pilot (VITE_PILOT_SUPABASE_URL). */
  pilotUrl?: string | undefined;
  /** Publieke sleutel van de pilot (VITE_PILOT_SUPABASE_PUBLISHABLE_KEY). */
  pilotKey?: string | undefined;
  /** Toegelaten adressen van de pilotomgeving, gescheiden door komma's (VITE_PILOT_ORIGINS). */
  pilotOrigins?: string | undefined;
  /** Bestaande omgeving, alleen om te weigeren (VITE_SUPABASE_URL, _PUBLISHABLE_KEY, _PROJECT_ID). */
  legacyUrl?: string | undefined;
  legacyKey?: string | undefined;
  legacyProjectId?: string | undefined;
};

export type PilotConfigReason =
  | "missing"
  | "invalid_url"
  | "legacy_backend"
  | "unsafe_key"
  | "origin_not_allowed"
  | "legacy_origin";

export type PilotConfig =
  | { ok: true; url: string; key: string; storageKey: string }
  | { ok: false; reason: PilotConfigReason };

/** Adressen van de bestaande app: daar mag de bedrijvenomgeving nooit draaien, wat er ook is ingesteld. */
const LEGACY_HOSTS = ["werkbonnen.riory.be", "werkbonnenriory.lovable.app"];
const LEGACY_HOST_PARTS = ["d4b05ecd-ea89-4f24-9817-165f0d3e017a", "riory."];

const host = (value: string): string | null => {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return null;
  }
};

const isLocal = (h: string) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h);

/** Leest de rol uit een sleutel in JWT-vorm, zonder de handtekening te vertrouwen. */
function jwtRole(key: string): string | null {
  const part = key.split(".")[1];
  if (!part) return null;
  try {
    const json = JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { role?: unknown };
    return typeof json.role === "string" ? json.role : null;
  } catch {
    return null;
  }
}

/** Alleen een publieke sleutel mag in de browser; een geheime of beheerderssleutel wordt geweigerd. */
export function isPublishableKey(key: string): boolean {
  if (key.startsWith("sb_secret_")) return false;
  if (key.startsWith("sb_publishable_")) return key.length > "sb_publishable_".length;
  return jwtRole(key) === "anon";
}

export function isLegacyOrigin(origin: string): boolean {
  const h = host(origin);
  if (!h) return true;
  const name = h.replace(/:\d+$/, "");
  return LEGACY_HOSTS.includes(name) || LEGACY_HOST_PARTS.some((part) => name.includes(part));
}

export function resolvePilotConfig(env: PilotEnv, origin: string): PilotConfig {
  const url = env.pilotUrl?.trim().replace(/\/+$/, "") ?? "";
  const key = env.pilotKey?.trim() ?? "";
  const origins = (env.pilotOrigins ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "").toLowerCase()).filter(Boolean);
  if (!url || !key || origins.length === 0) return { ok: false, reason: "missing" };

  const pilotHost = host(url);
  if (!pilotHost || !(url.startsWith("https://") || (url.startsWith("http://") && isLocal(pilotHost)))) {
    return { ok: false, reason: "invalid_url" };
  }

  const legacyHost = env.legacyUrl ? host(env.legacyUrl.trim()) : null;
  const legacyRef = env.legacyProjectId?.trim().toLowerCase();
  if (
    (legacyHost && pilotHost === legacyHost) ||
    (legacyRef && pilotHost.includes(legacyRef)) ||
    (env.legacyKey && key === env.legacyKey.trim())
  ) {
    return { ok: false, reason: "legacy_backend" };
  }
  if (!isPublishableKey(key)) return { ok: false, reason: "unsafe_key" };

  if (isLegacyOrigin(origin)) return { ok: false, reason: "legacy_origin" };
  if (!origins.includes(origin.replace(/\/+$/, "").toLowerCase())) return { ok: false, reason: "origin_not_allowed" };

  // Eigen opslagsleutel: de sessie van de bedrijvenomgeving deelt niets met een andere login in dezelfde browser.
  return { ok: true, url, key, storageKey: `bedrijven-pilot-${pilotHost.replace(/[^a-z0-9]+/g, "-")}` };
}

/** De instellingen zoals ze in deze build staan. Alleen in de browser aanroepen. */
export function pilotConfigFromBuild(origin: string): PilotConfig {
  const env = import.meta.env;
  return resolvePilotConfig(
    {
      pilotUrl: env["VITE_PILOT_SUPABASE_URL"],
      pilotKey: env["VITE_PILOT_SUPABASE_PUBLISHABLE_KEY"],
      pilotOrigins: env["VITE_PILOT_ORIGINS"],
      legacyUrl: env["VITE_SUPABASE_URL"],
      legacyKey: env["VITE_SUPABASE_PUBLISHABLE_KEY"],
      legacyProjectId: env["VITE_SUPABASE_PROJECT_ID"],
    },
    origin,
  );
}
