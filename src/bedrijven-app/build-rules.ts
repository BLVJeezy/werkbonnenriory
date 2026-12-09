/**
 * Zuivere regels van het losse bouwdoel, getest in src/test/bedrijven-standalone.test.ts:
 * welke instellingen mogen gebouwd worden, welke verzoeken de browser toelaat en wat nooit in het
 * artefact mag staan. Draait alleen tijdens het bouwen en testen, nooit in de browser.
 */
import { resolvePilotConfig, type PilotConfigReason, type PilotEnv } from "../lib/bedrijven/config";

export type StandaloneEnvCheck =
  | { mode: "closed" }
  | { mode: "configured"; origins: string[] }
  | { mode: "refused"; problems: string[] };

const REASON_TEXT: Record<PilotConfigReason, string> = {
  missing: "instellingen onvolledig",
  invalid_url: "backendadres ongeldig (https vereist)",
  legacy_backend: "dit is de backend of sleutel van de bestaande app",
  unsafe_key: "geen publieke sleutel",
  origin_not_allowed: "adres niet toegelaten",
  legacy_origin: "dit is een adres van de bestaande app",
};

/** Niets ingesteld bouwt een gesloten artefact; half of fout ingesteld wordt geweigerd, nooit stil gebouwd. */
export function checkStandaloneEnv(env: PilotEnv, reservedOrigins: string[] = []): StandaloneEnvCheck {
  const given = [env.pilotUrl, env.pilotKey, env.pilotOrigins].map((v) => (v ?? "").trim());
  if (given.every((v) => !v)) return { mode: "closed" };
  if (given.some((v) => !v)) return { mode: "refused", problems: [REASON_TEXT.missing] };
  const origins = (env.pilotOrigins ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "").toLowerCase()).filter(Boolean);
  const problems: string[] = [];
  for (const origin of origins) {
    // Het platformbeheer deelt nooit een adres met de omgeving waar bedrijven zich aanmelden.
    if (reservedOrigins.includes(origin)) problems.push(`${origin}: dit adres is van de bedrijvenomgeving`);
    const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    if (!/^https:\/\/[^/]+$/.test(origin) && !local) problems.push(`${origin}: geen geldig adres (https://… zonder pad)`);
    const config = resolvePilotConfig(env, origin);
    if (!config.ok) problems.push(`${origin}: ${REASON_TEXT[config.reason]}`);
  }
  return problems.length ? { mode: "refused", problems } : { mode: "configured", origins };
}

/** Wat het artefact nooit mag bevatten: de bestaande app, haar adressen en routes, en alles van de lokale demo. */
export const FORBIDDEN_TERMS = [
  "riory",
  "lovable",
  "d4b05ecd-ea89-4f24-9817-165f0d3e017a",
  "_serverFn",
  "_authenticated",
  "integrations/supabase",
  "aankoopfacturen",
  "tikklok",
  "klantportaal",
  "boekhouding",
  // De eigen nieuwsbriefkeuze van een bedrijf mag; de nieuwsbriefschermen en -tabellen van de bestaande app niet.
  "/nieuwsbrieven",
  "nieuwsbrief/uitschrijven",
  "newsletter_campaigns",
  "newsletter_consent",
  "voorbeeld.test",
  "Fixture-wachtwoord",
  "pglite",
  "platform_create_company",
  "platform_add_member",
  "service_role",
] as const;

/** Extra voor het artefact van de bedrijven: geen spoor van het platformbeheer. */
export const COMPANY_ARTIFACT_FORBIDDEN = ["platform_admin_", "platform_admins", "platformbeheer"];

export type ArtifactFile = { path: string; text: string };
export type Finding = { path: string; problem: string };

const TEXT_FILE = /\.(html|js|css|json|txt|map|svg)$|(^|\/)_redirects$/;
const ALLOWED_FILE = /^(index\.html|404\.html|_redirects|assets\/[\w.-]+\.(js|css))$/;

/** Doorzoekt elk bestand van het artefact, dus ook later geladen delen, en volgt elke verwijzing. */
export function scanArtifact(files: ArtifactFile[], extraTerms: string[] = [], allowedOrigins: string[] = []): Finding[] {
  const findings: Finding[] = [];
  const names = new Set(files.map((f) => f.path));
  const terms = [...FORBIDDEN_TERMS, ...extraTerms.filter((t) => t.trim().length >= 6)].map((t) => t.toLowerCase());
  for (const file of files) {
    if (!ALLOWED_FILE.test(file.path)) findings.push({ path: file.path, problem: "onverwacht bestand" });
    if (!TEXT_FILE.test(file.path)) continue;
    const lower = file.text.toLowerCase();
    for (const term of terms) if (lower.includes(term)) findings.push({ path: file.path, problem: `bevat "${term}"` });
    // Verwijzingen binnen het artefact: elk ingeladen deel moet zelf in het artefact zitten.
    for (const match of file.text.matchAll(/["'`(](?:\.{0,2}\/)?(assets\/[\w.-]+\.(?:js|css))["'`)]/g)) {
      if (!names.has(match[1] ?? "")) findings.push({ path: file.path, problem: `verwijst naar ontbrekend ${match[1]}` });
    }
    for (const match of file.text.matchAll(/import\(\s*["'`]\.\/([\w.-]+\.js)["'`]\s*\)/g)) {
      if (!names.has(`assets/${match[1]}`)) findings.push({ path: file.path, problem: `laadt ontbrekend ${match[1]}` });
    }
    // Opmaak en startpagina halen niets van buiten; de programmacode noemt alleen documentatieadressen van bibliotheken.
    if (/\.(css|html)$/.test(file.path)) {
      for (const match of file.text.matchAll(/https?:\/\/[^\s"'`)<>;]+/g)) {
        const url = match[0];
        if (url.startsWith("http://www.w3.org/") || url === "https://tailwindcss.com") continue; // naamruimte en licentieregel
        if (allowedOrigins.some((o) => url === o || url.startsWith(`${o}/`))) continue;
        findings.push({ path: file.path, problem: `extern adres ${url}` });
      }
    }
  }
  if (!names.has("index.html")) findings.push({ path: "index.html", problem: "ontbreekt" });
  return findings;
}
