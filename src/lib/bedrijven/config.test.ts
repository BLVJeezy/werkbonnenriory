import { describe, expect, it } from "vitest";
import { isLegacyOrigin, isPublishableKey, resolvePilotConfig, type PilotEnv } from "./config";

// Verzonnen adressen en sleutels; niets hiervan bestaat.
const anonJwt = `x.${btoa(JSON.stringify({ role: "anon" }))}.y`;
const serviceJwt = `x.${btoa(JSON.stringify({ role: "service_role" }))}.y`;
const ORIGIN = "https://pilot.voorbeeld.test";
const good: PilotEnv = {
  pilotUrl: "https://pilotbackend.voorbeeld.test",
  pilotKey: "sb_publishable_pilot123",
  pilotOrigins: `${ORIGIN}, http://localhost:8090`,
  legacyUrl: "https://bestaand.voorbeeld.test",
  legacyKey: "sb_publishable_bestaand",
  legacyProjectId: "bestaandref",
};
const reason = (env: PilotEnv, origin = ORIGIN) => {
  const result = resolvePilotConfig(env, origin);
  return result.ok ? "ok" : result.reason;
};

describe("configuratie van de bedrijvenomgeving — dicht tenzij alles klopt", () => {
  it("opent met een eigen backend, eigen sleutel en een toegelaten adres, met een eigen sessieopslag", () => {
    const result = resolvePilotConfig(good, ORIGIN);
    expect(result).toMatchObject({ ok: true, url: "https://pilotbackend.voorbeeld.test", key: "sb_publishable_pilot123" });
    expect(result.ok && result.storageKey).toMatch(/^bedrijven-pilot-/);
    expect(reason(good, "http://localhost:8090")).toBe("ok");
  });

  it("blijft dicht wanneer een instelling ontbreekt, zonder terugval op de bestaande omgeving", () => {
    expect(reason({ legacyUrl: good.legacyUrl, legacyKey: good.legacyKey, legacyProjectId: good.legacyProjectId })).toBe("missing");
    expect(reason({ ...good, pilotUrl: undefined })).toBe("missing");
    expect(reason({ ...good, pilotKey: " " })).toBe("missing");
    expect(reason({ ...good, pilotOrigins: "" })).toBe("missing");
  });

  it("weigert de bestaande backend, ook via projectnummer of dezelfde sleutel", () => {
    expect(reason({ ...good, pilotUrl: good.legacyUrl })).toBe("legacy_backend");
    expect(reason({ ...good, pilotUrl: "https://bestaandref.backend.test" })).toBe("legacy_backend");
    expect(reason({ ...good, pilotKey: good.legacyKey })).toBe("legacy_backend");
  });

  it("weigert een onveilige verbinding of een geheime sleutel", () => {
    expect(reason({ ...good, pilotUrl: "http://pilotbackend.voorbeeld.test" })).toBe("invalid_url");
    expect(reason({ ...good, pilotUrl: "geen adres" })).toBe("invalid_url");
    expect(reason({ ...good, pilotKey: "sb_secret_abc" })).toBe("unsafe_key");
    expect(reason({ ...good, pilotKey: serviceJwt })).toBe("unsafe_key");
    expect(reason({ ...good, pilotKey: "zomaar-iets" })).toBe("unsafe_key");
    expect(isPublishableKey(anonJwt)).toBe(true);
    expect(reason({ ...good, pilotUrl: "http://localhost:54321" }, "http://localhost:8090")).toBe("ok");
  });

  it("draait nooit op een adres van de bestaande app, ook niet als het in de lijst staat", () => {
    for (const origin of ["https://werkbonnen.riory.be", "https://werkbonnenriory.lovable.app", "https://id-preview--d4b05ecd-ea89-4f24-9817-165f0d3e017a.lovable.app", "https://www.riory.be"]) {
      expect(isLegacyOrigin(origin)).toBe(true);
      expect(reason({ ...good, pilotOrigins: `${origin},${ORIGIN}` }, origin)).toBe("legacy_origin");
    }
  });

  it("draait alleen op een uitdrukkelijk toegelaten adres", () => {
    expect(reason(good, "https://ander.voorbeeld.test")).toBe("origin_not_allowed");
    expect(reason(good, "http://localhost:8080")).toBe("origin_not_allowed");
  });
});
