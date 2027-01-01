import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODULES, OPTIONS, UPCOMING_OPTIONS, disabledModules, disabledOptions, moduleForPath, modulePatch, optionEnabled, optionPatch, pageVisible, pathEnabled } from "./modules";

const none = disabledModules([]);
const all = disabledModules(MODULES.map((m) => m.key));
const everyPath = MODULES.flatMap((m) => [...m.paths]);
const alwaysOn = ["/dashboard", "/kalender", "/werkbonnen/abc", "/afgewerkte-werkbonnen", "/niet-meer-nodig", "/klanten", "/instellingen", "/handleiding", "/mijn-werk", "/mijn-uren", "/mijn-kalender", "/mijn-documenten", "/meldingen", "/planning"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? sourceFiles(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

describe("Onderdelen aan/uit", () => {
  it("laat standaard alles zoals het was: niets is uitgeschakeld", () => {
    for (const raw of [[], null, undefined, "", {}, "facturen"]) {
      expect(disabledModules(raw).size).toBe(0);
      for (const p of [...everyPath, ...alwaysOn]) expect(pathEnabled(p, disabledModules(raw))).toBe(true);
    }
  });

  it("negeert onbekende of beschadigde waarden", () => {
    expect([...disabledModules(["facturen", "kalender", "bestaat-niet", 3, null])]).toEqual(["facturen"]);
  });

  it("verbergt de pagina's van een uitgeschakeld onderdeel, ook dieper gelegen, en geen andere", () => {
    const off = disabledModules(["aankoop"]);
    expect(pathEnabled("/aankoopfacturen", off)).toBe(false);
    expect(pathEnabled("/aankoopfacturen/123", off)).toBe(false);
    expect(pathEnabled("/leveranciers", off)).toBe(false);
    expect(pathEnabled("/facturen", off)).toBe(true);
    expect(moduleForPath("/producten-extra")).toBeNull();
  });

  it("kan kalender, werkbonnen, klanten, instellingen en eigen werk nooit uitschakelen", () => {
    for (const p of alwaysOn) {
      expect(moduleForPath(p)).toBeNull();
      expect(pathEnabled(p, all)).toBe(true);
    }
  });

  it("geeft nooit toegang: zonder bestaande toegang blijft elke pagina dicht, wat de schakelaars ook zeggen", () => {
    for (const p of [...everyPath, ...alwaysOn]) {
      expect(pageVisible(false, p, none)).toBe(false);
      expect(pageVisible(false, p, all)).toBe(false);
      expect(pageVisible(true, p, none)).toBe(true);
    }
    for (const p of everyPath) expect(pageVisible(true, p, all)).toBe(false);
  });

  it("slaat bij aan- of uitzetten uitsluitend de lijst met onderdelen op", () => {
    const off = modulePatch([], "facturen", false);
    expect(Object.keys(off)).toEqual(["disabled_modules"]);
    expect(off.disabled_modules).toEqual(["facturen"]);
    expect(modulePatch(["offertes"], "facturen", false).disabled_modules).toEqual(["offertes", "facturen"]);
  });

  it("Bank behoudt de bestaande boekhoudschakelaar en geeft zonder toegang niets vrij", () => {
    expect(moduleForPath("/bank")).toBe("boekhouding");
    expect(pathEnabled("/bank", disabledModules(["boekhouding"]))).toBe(false);
    expect(pageVisible(false, "/bank", none)).toBe(false);
    expect(pageVisible(true, "/bank", none)).toBe(true);
  });

  it("uit en weer aan geeft exact de beginsituatie terug", () => {
    for (const m of MODULES) {
      const off = modulePatch(["syndici"], m.key, false).disabled_modules;
      expect(modulePatch(off, m.key, true).disabled_modules).toEqual(m.key === "syndici" ? [] : ["syndici"]);
    }
    expect(modulePatch(["rommel", "facturen"], "facturen", true).disabled_modules).toEqual([]);
  });

  it("uitschakelen verwijdert niets: geen gegevenslaag, serverfunctie of automatische taak leest de schakelaars", () => {
    const allowed = new Set(["src/lib/modules.ts", "src/lib/modules.test.ts", "src/lib/use-modules.ts", "src/components/OnderdelenInstellingen.tsx", "src/integrations/supabase/types.ts", "src/test/company-settings.db.test.ts"]);
    const readers = sourceFiles("src").filter((f) => readFileSync(f, "utf8").includes("disabled_modules"));
    expect(readers.filter((f) => !allowed.has(f))).toEqual([]);
    for (const f of ["src/lib/modules.ts", "src/lib/use-modules.ts"]) {
      expect(readFileSync(f, "utf8")).not.toMatch(/\.delete\(\)|\.rpc\(|\.insert\(|\.upsert\(/);
    }
  });

  it("onderdelen worden alleen in het Beheerportaal gekozen: Instellingen van het bedrijf heeft er geen schakelaars voor", () => {
    expect(readFileSync("src/routes/_authenticated/instellingen.tsx", "utf8")).not.toMatch(/Onderdelen/);
    expect(sourceFiles("src").some((f) => f.endsWith("OnderdelenInstellingen.tsx"))).toBe(false);
    const hook = readFileSync("src/lib/use-modules.ts", "utf8");
    expect(hook).not.toMatch(/disabled_modules|from\("settings"\)/);
    expect(hook).toMatch(/lockedModules/);
    expect(readFileSync("src/routes/platform.tsx", "utf8")).toMatch(/platform_update_tenant/);
  });

  it("de databasewijziging voegt alleen een veld toe en raakt geen bestaande gegevens of toegangsregels", () => {
    const sql = readFileSync("drizzle/migrations/0185_settings_disabled_modules.sql", "utf8").toLowerCase();
    expect(sql).toContain("add column if not exists disabled_modules");
    expect(sql).toContain("default '{}'");
    expect(sql).not.toMatch(/\b(drop|delete|truncate|update|insert|grant|revoke|policy)\b/);
  });

  it("een keuze staat aan tenzij ze zelf of haar onderdeel uit staat; een lege of beschadigde lijst zet niets uit", () => {
    for (const o of OPTIONS) {
      expect(optionEnabled(o.key, disabledOptions(undefined), disabledModules(undefined))).toBe(true);
      expect(optionEnabled(o.key, disabledOptions("kapot"), disabledModules([]))).toBe(true);
      expect(optionEnabled(o.key, disabledOptions([o.key]), disabledModules([]))).toBe(false);
      expect(optionEnabled(o.key, disabledOptions([]), disabledModules([o.module]))).toBe(false);
    }
    expect([...disabledOptions(["okioki", "reviewmails", 5, "verzendkosten"])]).toEqual(["verzendkosten"]);
  });

  it("een keuze aan- of uitzetten wijzigt alleen die ene keuze", () => {
    expect(optionPatch([], "verzendkosten", false)).toEqual(["verzendkosten"]);
    expect(optionPatch(["exporteren", "verzendkosten"], "verzendkosten", true)).toEqual(["exporteren"]);
    expect(optionPatch(["onbekend"], "exporteren", true)).toEqual([]);
  });

  it("nog niet gebouwde uitbreidingen zijn nergens aan te zetten", () => {
    for (const u of UPCOMING_OPTIONS) expect(OPTIONS.some((o) => o.key === (u.key as string))).toBe(false);
  });
});
