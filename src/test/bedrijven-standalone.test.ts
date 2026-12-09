import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkStandaloneEnv, COMPANY_ARTIFACT_FORBIDDEN, scanArtifact } from "../bedrijven-app/build-rules";
import { contentSecurityPolicy } from "../bedrijven-app/csp";

const good = {
  pilotUrl: "https://pilot.voorbeeld.test",
  pilotKey: "sb_publishable_pilot",
  pilotOrigins: "https://app.voorbeeld.test",
  legacyUrl: "https://bestaand.voorbeeld.test",
  legacyKey: "sb_publishable_bestaand",
  legacyProjectId: "bestaandref",
};

describe("los bouwdoel: instellingen", () => {
  it("bouwt gesloten zonder instellingen en weigert halve instellingen", () => {
    expect(checkStandaloneEnv({ legacyUrl: good.legacyUrl, legacyKey: good.legacyKey })).toEqual({ mode: "closed" });
    expect(checkStandaloneEnv({ pilotUrl: good.pilotUrl }).mode).toBe("refused");
    expect(checkStandaloneEnv({ ...good, pilotOrigins: " " }).mode).toBe("refused");
  });
  it("aanvaardt een eigen backend op een eigen adres", () => {
    expect(checkStandaloneEnv(good)).toEqual({ mode: "configured", origins: ["https://app.voorbeeld.test"] });
  });
  it.each([
    ["de bestaande backend", { pilotUrl: good.legacyUrl }],
    ["de sleutel van de bestaande app", { pilotKey: good.legacyKey }],
    ["een geheime sleutel", { pilotKey: "sb_secret_x" }],
    ["een adres van de bestaande app", { pilotOrigins: "https://app.voorbeeld.test,https://werkbonnen.riory.be" }],
    ["de voorvertoning van de bestaande app", { pilotOrigins: "https://id-preview--d4b05ecd-ea89-4f24-9817-165f0d3e017a.lovable.app" }],
    ["een adres zonder https", { pilotOrigins: "http://app.voorbeeld.test" }],
    ["een adres met pad", { pilotOrigins: "https://app.voorbeeld.test/bedrijven" }],
    ["een backend zonder https", { pilotUrl: "http://pilot.voorbeeld.test" }],
  ])("weigert %s", (_name, change) => {
    expect(checkStandaloneEnv({ ...good, ...change }).mode).toBe("refused");
  });
});

describe("los bouwdoel: toegelaten verzoeken", () => {
  it("laat zonder backend geen enkel verzoek toe en met backend alleen dat adres", () => {
    expect(contentSecurityPolicy(undefined)).toContain("connect-src 'none'");
    expect(contentSecurityPolicy("geen adres")).toContain("connect-src 'none'");
    const policy = contentSecurityPolicy("https://pilot.voorbeeld.test/");
    expect(policy).toContain("connect-src 'self' https://pilot.voorbeeld.test;");
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain("*");
  });
});

describe("los bouwdoel: keuring van het artefact", () => {
  const clean = [
    { path: "index.html", text: '<script type="module" src="/assets/index-a1.js"></script><link rel="stylesheet" href="/assets/index-b2.css">' },
    { path: "assets/index-a1.js", text: 'const u="https://tanstack.com/docs";import("./deel-c3.js")' },
    { path: "assets/deel-c3.js", text: "export{}" },
    { path: "assets/index-b2.css", text: ".a{color:red}" },
    { path: "_redirects", text: "/* /index.html 200" },
  ];
  it("keurt een zuiver artefact goed", () => {
    expect(scanArtifact(clean)).toEqual([]);
  });
  it.each([
    ["de naam van de bestaande app", "assets/deel-c3.js", 'x="Riory Werkbonnen"'],
    ["een route van de bestaande app", "assets/index-a1.js", 'to:"/aankoopfacturen"'],
    ["de bestaande backend", "assets/deel-c3.js", 'u="https://bestaandref.backend.test"'],
    ["de lokale demo", "assets/deel-c3.js", 'm="zaakvoerder@dakwerken-voorbeeld.test"'],
    ["een extern adres in de opmaak", "assets/index-b2.css", "@import url(https://fonts.voorbeeld.net/a.css);"],
    ["een ontbrekend later geladen deel", "assets/index-a1.js", 'import("./weg-d4.js")'],
  ])("keurt af: %s", (_name, file, text) => {
    const files = clean.map((f) => (f.path === file ? { ...f, text: f.text + text } : f));
    expect(scanArtifact(files, ["bestaandref"]).map((f) => f.path)).toContain(file);
  });
  it("keurt een onverwacht bestand af, zoals een pictogram van de bestaande app", () => {
    expect(scanArtifact([...clean, { path: "favicon.png", text: "" }])).toEqual([{ path: "favicon.png", problem: "onverwacht bestand" }]);
  });
});

describe("los bouwdoel: bron", () => {
  const src = path.resolve(__dirname, "..");
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith("@/") ? path.join(src, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
    if (!base) return null;
    return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find((p) => existsSync(p) && !p.endsWith(path.sep) && /\.\w+$/.test(p)) ?? base;
  };
  const reach = (entry: string) => {
    const seen = new Set<string>();
    const todo = [path.join(src, entry)];
    while (todo.length) {
      const file = todo.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      if (!/\.tsx?$/.test(file)) continue;
      for (const match of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
        const next = resolve(file, match[1] ?? "");
        if (next) todo.push(next);
      }
    }
    return [...seen].map((f) => path.relative(src, f).split(path.sep).join("/")).sort();
  };
  const ALLOWED = /^(bedrijven-app\/(main|router)\.tsx|routes\/bedrijven[\w.$-]*\.tsx|components\/bedrijven\/\w+\.tsx|components\/ui\/(button|sonner)\.tsx|lib\/bedrijven\/[\w-]+\.ts|lib\/utils\.ts|styles\.css)$/;

  it("de ingang van het artefact bereikt alleen de bedrijvenomgeving en drie gedeelde bouwstenen", () => {
    const files = reach("bedrijven-app/main.tsx");
    expect(files.filter((f) => !ALLOWED.test(f))).toEqual([]);
    expect(files).toContain("routes/bedrijven.tsx");
    expect(files).toContain("lib/bedrijven/client.ts");
    expect(files.some((f) => f.startsWith("test/") || f.startsWith("integrations/") || f.includes(".functions") || f.includes(".server"))).toBe(false);
  });
  it("het artefact van de bedrijven bevat niets van het platformbeheer", () => {
    expect(reach("bedrijven-app/main.tsx").filter((f) => f.includes("platform") || f.includes("beheer"))).toEqual([]);
    expect(scanArtifact([{ path: "index.html", text: "" }, { path: "assets/a.js", text: 'rpc("platform_admin_overview")' }], COMPANY_ARTIFACT_FORBIDDEN).map((f) => f.path)).toEqual(["assets/a.js"]);
  });
  it("de ingang van het platformbeheer bereikt alleen het beheer, geen schermen of tabellen van de bedrijven", () => {
    const files = reach("bedrijven-app/beheer/main.tsx");
    const ADMIN_ALLOWED = /^(bedrijven-app\/beheer\/(main|mount)\.tsx|components\/bedrijven\/(platform\/\w+|parts)\.tsx|components\/ui\/(button|sonner)\.tsx|lib\/bedrijven\/platform\/[\w-]+\.ts|lib\/bedrijven\/(api|config|legacy-hosts|modules|newsletter-provider|rules|transport)\.ts|lib\/utils\.ts|styles\.css)$/;
    expect(files.filter((f) => !ADMIN_ALLOWED.test(f))).toEqual([]);
    expect(files).toContain("lib/bedrijven/platform/client.ts");
    expect(readFileSync(path.join(src, "lib/bedrijven/platform/client.ts"), "utf8")).not.toMatch(/\.from\(/);
    expect(readFileSync(path.join(src, "bedrijven-app/beheer/index.html"), "utf8")).not.toMatch(/demo|riory|lovable|https?:\/\/(?!www\.w3\.org)/i);
    expect(reach("bedrijven-app/beheer/demo.tsx")).toContain("test/bedrijven-db.ts");
  });
  it("het platformbeheer deelt geen adres met de bedrijven", () => {
    expect(checkStandaloneEnv({ ...good, pilotOrigins: "https://beheer.voorbeeld.test" }, ["https://app.voorbeeld.test"]).mode).toBe("configured");
    expect(checkStandaloneEnv(good, ["https://app.voorbeeld.test"]).mode).toBe("refused");
  });
  it("de testdatabase zit alleen achter de lokale demo", () => {
    expect(reach("bedrijven-app/demo.tsx")).toContain("test/bedrijven-db.ts");
    expect(readFileSync(path.join(src, "bedrijven-app/index.html"), "utf8")).not.toMatch(/demo|riory|lovable|https?:\/\/(?!www\.w3\.org)/i);
  });
});
