import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Scheidingscontrole (stap B1): de Riory-app reikt nooit naar de losse
 * bedrijvenomgeving (eigen backend). Sinds 9 dec 2026 krijgt haar eigen database wel een scheiding per bedrijf ("tenants"). De omgekeerde richting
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
  });

  it("geen enkel Riory-bestand reikt naar de bedrijvenomgeving", () => {
    expect(rioryFiles.length).toBeGreaterThan(300);
    expect(rioryFiles.flatMap(({ file, full }) => separationFindings(file, readFileSync(full, "utf8")))).toEqual([]);
  });

  it("de bedrijfsscheiding in de Riory-database wist of hernoemt niets", () => {
    // Keuze van de eigenaar (9 dec 2026): deze app wordt de ene app voor alle bedrijven, met Riory als eerste bedrijf.
    const dir = path.join(root, "drizzle/migrations");
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql") && /tenant/i.test(f));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const sql = readFileSync(path.join(dir, f), "utf8").replace(/--.*$/gm, "");
      expect(sql, f).not.toMatch(/\b(drop\s+(table|column|schema)|truncate|delete\s+from|rename\s+(to|column))\b/i);
    }
  });

  it("de afscherming per bedrijf voegt alleen beperkingen toe, nooit toegang", () => {
    const dir = path.join(root, "drizzle/migrations");
    const file = readdirSync(dir).find((f) => /tenant_isolation\.sql$/.test(f));
    expect(file).toBeDefined();
    const sql = readFileSync(path.join(dir, file ?? ""), "utf8").replace(/--.*$/gm, "");
    const policies = sql.match(/CREATE POLICY/gi) ?? [];
    expect(policies.length).toBeGreaterThan(0);
    expect(sql.match(/CREATE POLICY tenant_isolation ON public\.%I AS RESTRICTIVE/g) ?? []).toHaveLength(policies.length);
    expect(sql).not.toMatch(/\bGRANT\b|DISABLE ROW LEVEL SECURITY|DROP POLICY/i);
    // De migratie draait zichzelf terug als een bestaande login iets anders ziet dan ervoor.
    expect(sql).toMatch(/RAISE EXCEPTION 'tenant_isolation: zichtbaarheid veranderd/);
  });

  it("het databasebestand van de bedrijvenomgeving wordt nooit op Riory toegepast", () => {
    const journal = readFileSync(path.join(root, "drizzle/migrations/meta/_journal.json"), "utf8");
    expect(journal).not.toMatch(/bedrijven/i);
    expect(readFileSync(path.join(root, "drizzle/pending/bedrijven_pilot.sql"), "utf8")).toMatch(/RAISE EXCEPTION 'bedrijven_pilot: dit is de bestaande werkbonnendatabase/);
  });
});
