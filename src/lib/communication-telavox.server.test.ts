import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { credentialFingerprint, telavoxGate, telavoxIdentity, type TelavoxProver } from "./communication-telavox.server";

// Alles hier is verzonnen: een verzonnen sleutel, een verzonnen lijn, en een nagebootste aanbieder.
const TOKEN = "test-only-token", LINE = "+3289123456";
const fetchMock = vi.fn();
const proves = (e164: string | null): TelavoxProver => vi.fn(async () => (e164 ? { e164, method: "test" } : null));
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); });

describe("Telavox: eerst bewijzen bij welke lijn de sleutel hoort", () => {
  it("kan dat met de officiële koppeling vandaag niet, en doet daarvoor geen enkele aanvraag", async () => {
    const call = vi.fn();
    expect(await telavoxIdentity(call)).toBeNull();
    expect(call).not.toHaveBeenCalled();
    expect(await telavoxGate({ line: LINE }, undefined, TOKEN)).toEqual({ ok: false, code: "telavox_identity_unproven", revoke: false });
    expect(await telavoxGate({ line: LINE, stored: { identity_e164: LINE, credential_fingerprint: await credentialFingerprint(TOKEN) } }, undefined, TOKEN)).toEqual({ ok: false, code: "telavox_identity_unproven", revoke: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("blijft dicht zonder sleutel of zonder toegelaten lijn, nog vóór er iets bewezen wordt", async () => {
    const prove = proves(LINE);
    expect(await telavoxGate({ line: LINE }, prove, "")).toEqual({ ok: false, code: "secret_missing", revoke: false });
    expect(await telavoxGate({ line: LINE }, prove, undefined)).toMatchObject({ ok: false, code: expect.stringMatching(/secret_missing|telavox_identity_unproven/) });
    expect(await telavoxGate({ line: null }, prove, TOKEN)).toEqual({ ok: false, code: "telavox_line_unconfirmed", revoke: false });
    expect(prove).not.toHaveBeenCalled(); expect(fetchMock).not.toHaveBeenCalled();
  });
  it("geeft pas toegang als de aanbieder precies de toegelaten lijn noemt", async () => {
    expect(await telavoxGate({ line: LINE }, proves("+32470000000"), TOKEN)).toEqual({ ok: false, code: "telavox_line_mismatch", revoke: false });
    expect(await telavoxGate({ line: LINE }, proves(null), TOKEN)).toEqual({ ok: false, code: "telavox_identity_unproven", revoke: false });
    expect(await telavoxGate({ line: LINE }, vi.fn(async () => { throw new Error("storing"); }), TOKEN)).toEqual({ ok: false, code: "telavox_identity_unproven", revoke: false });
    const gate = await telavoxGate({ line: LINE }, proves(LINE), TOKEN);
    expect(gate).toMatchObject({ ok: true, identity: { e164: LINE, method: "test" }, fingerprint: await credentialFingerprint(TOKEN) });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("weigert na een gewijzigde sleutel, ook als de nieuwe sleutel werkt, en trekt dan de controle in", async () => {
    const stored = { identity_e164: LINE, credential_fingerprint: await credentialFingerprint("vorige-sleutel") };
    const prove = proves(LINE);
    expect(await telavoxGate({ line: LINE, stored }, prove, TOKEN)).toEqual({ ok: false, code: "telavox_credential_changed", revoke: true });
    expect(await telavoxGate({ line: LINE, stored: null }, prove, TOKEN)).toEqual({ ok: false, code: "telavox_credential_changed", revoke: true });
    expect(await telavoxGate({ line: LINE, stored: { identity_e164: LINE, credential_fingerprint: null } }, prove, TOKEN)).toEqual({ ok: false, code: "telavox_credential_changed", revoke: true });
    expect(prove).not.toHaveBeenCalled();
  });
  it("weigert als de vastgelegde lijn een andere is dan de toegelaten, of als de aanbieder nu een andere lijn noemt", async () => {
    const fp = await credentialFingerprint(TOKEN);
    expect(await telavoxGate({ line: LINE, stored: { identity_e164: "+32470000000", credential_fingerprint: fp } }, proves(LINE), TOKEN)).toEqual({ ok: false, code: "telavox_identity_unproven", revoke: true });
    expect(await telavoxGate({ line: LINE, stored: { identity_e164: LINE, credential_fingerprint: fp } }, proves("+32470000000"), TOKEN)).toEqual({ ok: false, code: "telavox_line_mismatch", revoke: true });
    expect((await telavoxGate({ line: LINE, stored: { identity_e164: LINE, credential_fingerprint: fp } }, proves(LINE), TOKEN)).ok).toBe(true);
  });
  it("spreekt Telavox alleen aan op het gedocumenteerde adres, met de sleutel in de kop en zonder omleiding of cache", async () => {
    fetchMock.mockResolvedValue(new Response("[]"));
    const gate = await telavoxGate({ line: LINE }, proves(LINE), TOKEN);
    if (!gate.ok) throw new Error("verwacht open");
    await gate.fetch("/v1/extensions/users/me/calls/history?callType=missed");
    expect(fetchMock.mock.calls).toEqual([["https://home.telavox.se/api/capi/v1/extensions/users/me/calls/history?callType=missed", { headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/json" }, redirect: "error", cache: "no-store" }]]);
    expect(JSON.stringify(gate)).not.toContain(TOKEN);
  });
  it("maakt een vaste vingerafdruk waaruit de sleutel niet af te lezen is", async () => {
    const fp = await credentialFingerprint(TOKEN);
    expect(fp).toMatch(/^[0-9a-f]{64}$/); expect(fp).toBe(await credentialFingerprint(TOKEN)); expect(fp).not.toBe(await credentialFingerprint(`${TOKEN}x`)); expect(fp).not.toContain(TOKEN);
  });
});

describe("geen andere weg naar Telavox", () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [p] : []; });
  const sources = files(join(process.cwd(), "src")).map((p) => ({ p, text: readFileSync(p, "utf8") }));
  it("leest de sleutel en het adres van Telavox alleen in de poort", () => {
    const usesBase = sources.filter((f) => /TELAVOX_BASE_URL|home\.telavox\.se|admin\.telavox\.com/.test(f.text)).map((f) => f.p.split("/src/")[1]);
    expect(usesBase.sort()).toEqual(["lib/communication-sync.ts", "lib/communication-telavox.server.ts"]);
    const readsSecret = sources.filter((f) => /process\.env\[TELAVOX_SECRET\]|TELAVOX_CAPI_TOKEN"\]/.test(f.text)).map((f) => f.p.split("/src/")[1]).sort();
    expect(readsSecret).toEqual(["lib/communication-sync.server.ts", "lib/communication-telavox.server.ts", "lib/communication-timeline.functions.ts"]);
    for (const name of ["lib/communication-sync.server.ts", "lib/communication-timeline.functions.ts"]) {
      const text = sources.find((f) => f.p.endsWith(name))!.text;
      expect(text).not.toMatch(/Authorization|Bearer/); expect(text.match(/process\.env\[TELAVOX_SECRET\]/g)).toHaveLength(1); expect(text).toMatch(/Boolean\(process\.env\[TELAVOX_SECRET\]\)/);
    }
  });
  it("gebruikt alleen gedocumenteerde Telavox-paden, en nooit opnemen, transcripties of bellen", () => {
    const code = (text: string) => text.split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n");
    const paths = sources.flatMap((f) => [...code(f.text).matchAll(/[`"'](\/v1\/extensions\/[^`"'?$]*)/g)].map((m) => m[1]));
    expect([...new Set(paths)].sort()).toEqual(["/v1/extensions/users/calls/recordings/", "/v1/extensions/users/me/calls/history"]);
  });
});
