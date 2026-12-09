// Los bouwdoel van de bedrijvenomgeving: een statisch artefact met alleen de schermen van /bedrijven.
// Bewust een kale Vite-instelling, niet die van de hoofdapp: geen serverdeel, geen routes, geen
// instellingen en geen bestanden van de bestaande app. Bouwen via `bun run bedrijven:build`.
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { contentSecurityPolicy } from "./csp";

const here = fileURLToPath(new URL(".", import.meta.url));
const src = path.resolve(here, "..");
// Tweede, apart artefact: het platformbeheer (BEDRIJVEN_TARGET=beheer) met een eigen startpagina en eigen uitvoermap.
const beheer = process.env["BEDRIJVEN_TARGET"] === "beheer";
const root = beheer ? path.join(here, "beheer") : here;

/** Alleen in het artefact: de browser zelf laat geen verzoek toe buiten het eigen adres en de eigen backend. */
function csp(pilotUrl: string | undefined): Plugin {
  return {
    name: "bedrijven-csp",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: contentSecurityPolicy(pilotUrl) }, injectTo: "head-prepend" },
    ],
  };
}

export default defineConfig(({ mode }) => {
  // Alleen VITE_PILOT_*: instellingen van de bestaande app komen nooit in dit artefact, ook niet als ze in de omgeving staan.
  const env = loadEnv(mode, here, "VITE_PILOT_");
  return {
    root,
    envDir: here,
    envPrefix: "VITE_PILOT_",
    publicDir: path.join(here, "public"),
    plugins: [react(), tailwindcss(), csp(env["VITE_PILOT_SUPABASE_URL"])],
    resolve: {
      alias: [
        { find: "@/lib/bedrijven/legacy-hosts", replacement: path.join(here, "no-legacy-hosts.ts") },
        { find: "@", replacement: src },
      ],
    },
    optimizeDeps: { exclude: ["@electric-sql/pglite"] },
    build: { outDir: path.resolve(src, beheer ? "../dist/bedrijven-beheer" : "../dist/bedrijven"), emptyOutDir: true, sourcemap: false },
    server: { port: beheer ? 4175 : 4173, strictPort: true },
    preview: { port: beheer ? 4176 : 4174, strictPort: true },
  };
});
