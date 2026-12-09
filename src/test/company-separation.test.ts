import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Scheidingscontrole (stap B1): de Riory-app is een omgeving voor één bedrijf. Ze reikt nooit naar de
 * bedrijvenomgeving, en haar database krijgt geen bedrijfsscheiding ("tenants"). De omgekeerde richting
 * (bedrijvenomgeving → Riory) wordt bewaakt in bedrijven-standalone.test.ts.
 */
const root = path.resolve(__dirname, "../..");
const src = path.join(root, "src");
const rel = (file: string) => path.relative(src, file).split(path.sep).join("/");

const PILOT = /^(lib\/bedrijven\/|components\/bedrijven\/|bedrijven-app\/|routes\/bedrijven[.\w$-]*\.tsx$|test\/bedrijven-)/;
const GENERATED = /^routeTree\.gen\.ts$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? walk(file) : [file];
  });
}

/** Wat een Riory-bestand niet mag bevatten; elk met de reden. */
export function separationFindings(file: string, text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
    const spec = match[1] ?? "";
    const target = spec.startsWith("@/")
      ? spec.slice(2)
      : spec.startsWith(".")
        ? path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))
        : "";
    if (/^(lib|components)\/bedrijven(\/|$)|^bedrijven-app(\/|$)|^routes\/bedrijven|^test\/bedrijven-/.test(target)) {
      found.push(`${file}: importeert de bedrijvenomgeving (${spec})`);
    }
  }
  if (/VITE_PILOT_|PILOT_SUPABASE/.test(text)) found.push(`${file}: gebruikt de instellingen van de bedrijvenomgeving`);
  return found;
}

/** Bedrijfsscheiding hoort niet in de Riory-database. */
export function tenantFindings(file: string, sql: string): string[] {
  const hit = sql.match(/\b(tenant_id|current_tenant_id|set_active_tenant|platform_admins|tenant_isolation)\b|\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?tenants"?\b/i);
  return hit ? [`${file}: ${hit[0]}`] : [];
}

describe("scheiding tussen Riory en andere bedrijven", () => {
  const rioryFiles = walk(src)
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => ({ file: rel(f), full: f }))
    .filter(({ file }) => !PILOT.test(file) && !GENERATED.test(file) && file !== "test/company-separation.test.ts");

  it("de controle herkent een overtreding", () => {
    expect(separationFindings("routes/_authenticated/klanten.tsx", 'import { x } from "@/lib/bedrijven/api";')).toHaveLength(1);
    expect(separationFindings("lib/a.ts", 'const m = await import("./bedrijven/client");')).toHaveLength(1);
    expect(separationFindings("lib/a.ts", "import.meta.env.VITE_PILOT_SUPABASE_URL")).toHaveLength(1);
    expect(separationFindings("lib/a.ts", 'import { supabase } from "@/integrations/supabase/client";')).toEqual([]);
    expect(tenantFindings("x.sql", "ALTER TABLE public.customers ADD COLUMN tenant_id uuid;")).toHaveLength(1);
    expect(tenantFindings("x.sql", "CREATE TABLE public.tenants (id uuid);")).toHaveLength(1);
    expect(tenantFindings("x.sql", "CREATE TABLE public.portal_events (id uuid);")).toEqual([]);
  });

  it("geen enkel Riory-bestand reikt naar de bedrijvenomgeving", () => {
    expect(rioryFiles.length).toBeGreaterThan(300);
    expect(rioryFiles.flatMap(({ file, full }) => separationFindings(file, readFileSync(full, "utf8")))).toEqual([]);
  });

  it("de Riory-database krijgt geen bedrijfsscheiding", () => {
    const dir = path.join(root, "drizzle/migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql"));
    expect(files.length).toBeGreaterThan(100);
    expect(files.flatMap((f) => tenantFindings(f, readFileSync(path.join(dir, f), "utf8")))).toEqual([]);
  });

  it("het databasebestand van de bedrijvenomgeving wordt nooit op Riory toegepast", () => {
    const journal = readFileSync(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8");
    expect(journal).not.toMatch(/bedrijven/i);
    expect(readFileSync(path.join(root, "drizzle/pending/bedrijven_pilot.sql"), "utf8")).toMatch(/RAISE EXCEPTION 'bedrijven_pilot: dit is de bestaande werkbonnendatabase/);
  });
});
