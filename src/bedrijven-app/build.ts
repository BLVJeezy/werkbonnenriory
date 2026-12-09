/**
 * `bun run bedrijven:build` — bouwt het losse artefact in dist/bedrijven en keurt het.
 * 1. instellingen nakijken met de volledige regels (inclusief de adressen van de bestaande app);
 * 2. bouwen met de kale instelling in vite.config.ts;
 * 3. elk bestand van het resultaat doorzoeken; bij één vondst mislukt de bouw.
 * Bouwt alleen lokaal: er wordt niets geüpload of gepubliceerd.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { checkStandaloneEnv, COMPANY_ARTIFACT_FORBIDDEN, scanArtifact, type ArtifactFile } from "./build-rules";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = path.resolve(here, "../..");
// `bun src/bedrijven-app/build.ts beheer` bouwt het aparte artefact van het platformbeheer.
const beheer = process.argv[2] === "beheer";
const out = path.join(repo, beheer ? "dist/bedrijven-beheer" : "dist/bedrijven");

const pilot = loadEnv("production", here, "VITE_PILOT_");
const legacy = loadEnv("production", repo, "VITE_SUPABASE_");
const env = {
  pilotUrl: pilot["VITE_PILOT_SUPABASE_URL"],
  pilotKey: pilot["VITE_PILOT_SUPABASE_PUBLISHABLE_KEY"],
  // Het beheer opent alleen op zijn eigen adressen, nooit op die van de bedrijven.
  pilotOrigins: pilot[beheer ? "VITE_PILOT_ADMIN_ORIGINS" : "VITE_PILOT_ORIGINS"],
  legacyUrl: legacy["VITE_SUPABASE_URL"],
  legacyKey: legacy["VITE_SUPABASE_PUBLISHABLE_KEY"],
  legacyProjectId: legacy["VITE_SUPABASE_PROJECT_ID"],
};

const companyOrigins = (pilot["VITE_PILOT_ORIGINS"] ?? "").split(",").map((o) => o.trim().replace(/\/+$/, "").toLowerCase()).filter(Boolean);
const check = checkStandaloneEnv(beheer && !env.pilotOrigins?.trim() ? {} : env, beheer ? companyOrigins : []);
if (check.mode === "refused") {
  console.error("Bouw geweigerd:\n" + check.problems.map((p) => `  - ${p}`).join("\n"));
  process.exit(1);
}
console.log(check.mode === "closed"
  ? "Geen pilotinstellingen: er wordt een GESLOTEN artefact gebouwd (toont alleen 'Niet beschikbaar')."
  : `Pilotinstellingen in orde voor: ${check.origins.join(", ")}`);

rmSync(out, { recursive: true, force: true });
const built = spawnSync("bunx", ["vite", "build", "--config", path.join(here, "vite.config.ts")], {
  cwd: repo, stdio: "inherit", env: { ...process.env, BEDRIJVEN_TARGET: beheer ? "beheer" : "" },
});
if (built.status !== 0) process.exit(built.status ?? 1);
// Statische hosts zonder herschrijfregel vallen terug op 404.html; zelfde inhoud als de startpagina.
copyFileSync(path.join(out, "index.html"), path.join(out, "404.html"));

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
const files: ArtifactFile[] = walk(out).map((full) => ({ path: path.relative(out, full).split(path.sep).join("/"), text: readFileSync(full, "utf8") }));
const legacyHost = env.legacyUrl ? new URL(env.legacyUrl).host : "";
const pilotOrigin = env.pilotUrl ? [new URL(env.pilotUrl).origin] : [];
const findings = scanArtifact(files, [legacyHost, env.legacyKey ?? "", env.legacyProjectId ?? "", legacy["VITE_SUPABASE_ANON_KEY"] ?? "", ...(beheer ? [] : COMPANY_ARTIFACT_FORBIDDEN)], pilotOrigin);

console.log(`\nArtefact ${path.relative(repo, out)}:`);
for (const file of files) {
  const bytes = readFileSync(path.join(out, file.path));
  console.log(`  ${file.path.padEnd(44)} ${String(bytes.length).padStart(8)} B  sha256 ${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}`);
}
if (findings.length) {
  console.error("\nArtefact AFGEKEURD:\n" + findings.map((f) => `  - ${f.path}: ${f.problem}`).join("\n"));
  process.exit(1);
}
console.log(`\nArtefact goedgekeurd: ${files.length} bestanden, geen verwijzing naar de bestaande app of de lokale demo.`);
