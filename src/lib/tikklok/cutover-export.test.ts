import { describe, expect, it } from "vitest";
import { EXPORT_FORMAT, planCutover, verifyCutoverExport, type CutoverDecisions } from "./cutover-plan";
import { dayReport, entryMinutes, weekBasis, type RawEntry } from "./day-report";
import type { Row, Snapshot } from "./reconcile";
import { FIXTURE_NOW, REAL_COMMIT, SOURCE_USERS, emptyTarget, reseal, singleCompanyEnvelope, sourceEnvelope, type Envelope } from "@/test/cutover-fixture";

// Alles hier is verzonnen. "Nu" is 1 januari 2027 00:30 UTC, 23 minuten na de finale export uit de fixture.
const opts = { now: FIXTURE_NOW, sourceConfirmed: true };
const verify = (env: unknown, o = opts) => verifyCutoverExport(env, o);
const decisions: CutoverDecisions = { keepTarget: [], users: SOURCE_USERS };
const allOk = (env: Envelope) => Object.fromEntries(env.files.map((f) => [f.path, "ok" as const]));
const after = (target: Snapshot, inserts: Snapshot): Snapshot => {
  const out: Snapshot = { ...target };
  for (const [t, rows] of Object.entries(inserts)) out[t] = [...(out[t] ?? []), ...rows.map((r) => ({ ...r, tenant_id: "t" }))];
  return out;
};
const notFinal = async (change: (env: Envelope) => void, o = opts) => (await verify(await singleCompanyEnvelope(change), o)).proof;

describe("de aangeleverde bronexport (twee demobedrijven, versie van nullen)", () => {
  it("de vingerafdruk over de ruwe { tables, files } klopt exact met die van de bron", async () => {
    const { proof } = await verify(sourceEnvelope());
    expect(proof.manifestHash).toBe("73665199999627d0247285bf7627f49be233139169d71e45b6c6161311f35c2b");
    expect(proof.format).toBe(EXPORT_FORMAT);
  });
  it("is geen eindbewijs en voegt twee bedrijven nooit samen tot één", async () => {
    const env = sourceEnvelope();
    const { exp, proof } = await verify(env);
    expect(proof.final).toBe(false);
    expect(proof.integrityBlockers).toBe(2);
    expect(proof.notFinal.join(" | ")).toMatch(/meer dan één bedrijf/);
    expect(proof.notFinal.join(" | ")).toMatch(/versie van de oude tikklok is onbekend/);
    const plan = planCutover({ exp, target: emptyTarget(env), decisions, fileChecks: allOk(env) });
    expect(plan.ready).toBe(false);
    expect(plan.blockers.filter((b) => /één bedrijf heeft er precies één/.test(b))).toHaveLength(2);
    // Geen van de twee rijen wordt met de bestaande instellingen vergeleken of eroverheen gelegd.
    for (const table of ["tk_company_settings", "tk_payroll_settings"]) {
      expect(plan.matrix.find((m) => m.table === table)).toMatchObject({ source: 0, identical: 0, differing: 0, toInsert: 0 });
      expect(plan.inserts[table]).toBeUndefined();
    }
  });
  it("één gewijzigd teken ergens in de gegevens of de bestandenlijst: het hele bestand wordt geweigerd", async () => {
    const a = sourceEnvelope(); (a.tables["time_entries"]![0] as Row)["clock_out"] = "2026-12-23T16:31:00+00:00";
    await expect(verify(a)).rejects.toThrow(/vingerafdruk van het exportbestand klopt niet/);
    const b = sourceEnvelope(); b.files[0]!.sha256 = "0".repeat(64);
    await expect(verify(b)).rejects.toThrow(/vingerafdruk/);
    const c = sourceEnvelope(); c.tables["employee_notes"]!.pop();
    await expect(verify(c)).rejects.toThrow(/vingerafdruk/);
    const d = sourceEnvelope(); d.meta["canonical_sha256"] = "f".repeat(64);
    await expect(verify(d)).rejects.toThrow(/vingerafdruk/);
  });
});

describe("één bedrijf: geldige finale export", () => {
  it("is een eindbewijs met het stilzettijdstip uit de export zelf", async () => {
    const { proof } = await verify(await singleCompanyEnvelope());
    expect(proof).toMatchObject({ final: true, notFinal: [], kind: "final", complete: true, sourceCommit: REAL_COMMIT, frozenAt: "2027-01-01T00:05:00+00:00", exportedAt: "2027-01-01T00:07:00.000Z", integrityBlockers: 0 });
    expect(proof.manifestHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it("neemt alle onderdelen over met hun eigen nummers; daarna is er niets meer over te nemen", async () => {
    const env = await singleCompanyEnvelope();
    const { exp } = await verify(env);
    const target = emptyTarget(env);
    const plan = planCutover({ exp, target, decisions, fileChecks: allOk(env) });
    expect(plan.blockers).toEqual([]);
    expect(plan.held).toEqual([]);
    expect(plan.toInsert).toBe(34); // 17 gevulde onderdelen × 2 rijen; medewerkers en instellingen komen nooit mee
    expect(plan.inserts["tk_employees"]).toBeUndefined();
    expect(plan.inserts["tk_time_entries"]?.map((r) => [r["id"], r["clock_in"], r["clock_out"]])).toEqual(env.tables["time_entries"]!.map((r) => [r["id"], r["clock_in"], r["clock_out"]]));
    expect(plan.inserts["tk_employee_notes"]?.every((r) => r["created_by"] === null)).toBe(true);
    const done = planCutover({ exp, target: after(target, plan.inserts), decisions, fileChecks: allOk(env) });
    expect(done).toMatchObject({ toInsert: 0, held: [], blockers: [], final: true });
  });
  it("zonder gekozen auteurs of zonder bestanden gebeurt er niets vanzelf", async () => {
    const env = await singleCompanyEnvelope();
    const { exp } = await verify(env);
    const undecided = planCutover({ exp, target: emptyTarget(env), fileChecks: allOk(env) });
    expect(undecided.ready).toBe(false);
    expect(undecided.userRefs).toEqual(Object.keys(SOURCE_USERS));
    const noFiles = planCutover({ exp, target: emptyTarget(env), decisions });
    expect(noFiles.inserts["tk_employee_documents"]).toBeUndefined();
    expect(noFiles.held.filter((h) => h.reason === "file-missing")).toHaveLength(2);
    expect(noFiles.final).toBe(false);
  });
});

describe("geen eindbewijs", () => {
  it.each<[string, (env: Envelope) => void, RegExp]>([
    ["concept", (e) => { e.meta["kind"] = "draft"; }, /geen finale export/],
    ["oefening", (e) => { e.meta["kind"] = "rehearsal"; }, /geen finale export/],
    ["onvolledig", (e) => { e.meta["complete"] = false; }, /niet volledig/],
    ["open punten in de bron", (e) => { e.meta["blockers"] = ["open registratie"]; }, /1 open punt/],
    ["versie onbekend", (e) => { e.meta["source_commit"] = "unknown"; }, /versie van de oude tikklok is onbekend/],
    ["versie van nullen", (e) => { e.meta["source_commit"] = "0".repeat(40); }, /versie van de oude tikklok is onbekend/],
    ["korte versie", (e) => { e.meta["source_commit"] = "8b6f413c"; }, /versie van de oude tikklok is onbekend/],
    ["geen stilzettijdstip", (e) => { e.meta["frozen_at"] = null; }, /geen stilzettijdstip/],
    ["export vóór het stilzetten", (e) => { e.meta["exported_at"] = "2027-01-01T00:04:59.000Z"; }, /niet ná het stilzetten/],
    ["export op het moment van stilzetten", (e) => { e.meta["exported_at"] = "2027-01-01T00:05:00.000Z"; }, /niet ná het stilzetten/],
    ["export in de toekomst", (e) => { e.meta["exported_at"] = "2027-01-01T00:31:00.000Z"; }, /in de toekomst/],
  ])("%s", async (_name, change, reason) => {
    const proof = await notFinal(change);
    expect(proof.final).toBe(false);
    expect(proof.notFinal.join(" | ")).toMatch(reason);
  });
  it("een verouderde export en een niet bevestigde bron", async () => {
    const stale = await notFinal(() => undefined, { now: new Date("2027-01-01T12:08:00Z"), sourceConfirmed: true });
    expect(stale.notFinal.join(" | ")).toMatch(/ouder dan 12 uur/);
    const unconfirmed = await notFinal(() => undefined, { now: FIXTURE_NOW, sourceConfirmed: false });
    expect(unconfirmed).toMatchObject({ final: false, sourceConfirmed: false });
    expect(unconfirmed.notFinal).toEqual(["De beheerder heeft nog niet bevestigd dat de oude tikklok op alleen-lezen staat"]);
  });
  it("een bestand dat de bron als ontbrekend meldt: document tegengehouden, geen eindbewijs", async () => {
    const env = await singleCompanyEnvelope((e) => { const gone = e.files.pop()!; e.meta["missing_files"] = [gone.path]; });
    const { exp, proof } = await verify(env);
    expect(proof).toMatchObject({ final: false, missingFiles: 1 });
    const plan = planCutover({ exp, target: emptyTarget(env), decisions, fileChecks: { [env.files[0]!.path]: "ok", "employee-docs/02/diploma.pdf": "unverified" } });
    expect(plan.held.filter((h) => h.table === "tk_employee_documents")).toEqual([{ table: "tk_employee_documents", key: "08000000-0000-4000-8000-000000000002", reason: "file-unverified" }]);
  });
  it("een oud of los formaat is hoogstens een oefening, ook met een ingevuld stilzettijdstip", async () => {
    const env = await singleCompanyEnvelope();
    const legacy = { meta: { exported_at: "2027-01-01T00:07:00Z", frozen_at: "2027-01-01T00:05:00Z", kind: "final", complete: true, source_commit: REAL_COMMIT }, tables: env.tables, files: env.files };
    const wrapped = await verify(legacy);
    expect(wrapped.proof).toMatchObject({ format: "legacy", final: false, frozenAt: null, manifestHash: null, sourceConfirmed: false });
    expect(wrapped.proof.notFinal[0]).toMatch(/alleen bruikbaar als oefening/);
    const flat = await verify({ employees: env.tables["employees"], time_entries: env.tables["time_entries"] });
    expect(flat.proof).toMatchObject({ format: "legacy", final: false, frozenAt: null });
    // De oefening blijft bruikbaar: er komt een plan uit.
    expect(planCutover({ exp: flat.exp, target: emptyTarget(env) }).toInsert).toBe(2);
    const twoCompanies = await verify({ tables: { ...env.tables, company_settings: sourceEnvelope().tables["company_settings"] } });
    expect(twoCompanies.exp.integrity).toHaveLength(1);
  });
});

describe("ongeldige export: geweigerd, ook als de vingerafdruk opnieuw berekend is", () => {
  const rejects = async (change: (env: Envelope) => void, reason: RegExp, sealed = true) => {
    const env = await singleCompanyEnvelope();
    change(env);
    if (sealed) env.meta["canonical_sha256"] = (await reseal({ ...env, meta: { ...env.meta } })).meta["canonical_sha256"];
    await expect(verify(env)).rejects.toThrow(reason);
  };
  it("een onderdeel te weinig of te veel", async () => {
    await rejects((e) => { delete e.tables["calendar_notification_reads"]; }, /onderdeel calendar_notification_reads ontbreekt/);
    await rejects((e) => { e.tables["approved_devices"] = []; }, /onverwacht onderdeel approved_devices/);
    await rejects((e) => { e.tables["user_roles"] = [{ id: "r", role: "admin" }]; }, /onverwacht onderdeel user_roles/);
    await rejects((e) => { (e as unknown as Record<string, unknown>)["secrets"] = {}; }, /onverwacht deel/);
  });
  it("aantallen die niet kloppen met de inhoud", async () => {
    await rejects((e) => { e.tables["time_entries"]!.pop(); }, /aantal voor time_entries klopt niet/);
    await rejects((e) => { (e.meta["counts"] as Record<string, number>)["employees"] = 3; }, /aantal voor employees klopt niet/);
    await rejects((e) => { e.meta["file_count"] = 3; }, /aantal bestanden klopt niet/);
    await rejects((e) => { delete (e.meta["counts"] as Record<string, number>)["employee_notes"]; }, /aantal voor employee_notes klopt niet/);
  });
  it("dubbele of ontbrekende sleutels", async () => {
    await rejects((e) => { e.tables["time_entries"]![1]!["id"] = e.tables["time_entries"]![0]!["id"]; }, /sleutel komt twee keer voor in time_entries/);
    await rejects((e) => { e.tables["overtime_week_notes"]![1] = { ...e.tables["overtime_week_notes"]![0]!, id: "17000000-0000-4000-8000-000000000009" }; }, /sleutel komt twee keer voor in overtime_week_notes/);
    await rejects((e) => { e.tables["employee_notes"]![0]!["id"] = null; }, /geen sleutel/);
  });
  it("bestanden: dubbel pad, onveilig pad, ongeldige vingerafdruk, bestand zonder document, document zonder bestand", async () => {
    await rejects((e) => { e.files.push({ ...e.files[0]! }); e.meta["file_count"] = 3; }, /bestand komt twee keer voor/);
    await rejects((e) => { e.files[0]!.sha256 = "ABC"; }, /geen geldige vingerafdruk/);
    await rejects((e) => { e.files[0]!.path = "../ander/geheim.pdf"; }, /ongeldig pad/);
    await rejects((e) => { e.files[0]!.path = "t/21000000-0000-4000-8000-000000000002/attest.pdf"; }, /ongeldig pad/);
    await rejects((e) => { (e.files[0] as Record<string, unknown>)["url"] = "https://example.com/x"; }, /onverwachte vorm/);
    await rejects((e) => { e.files.push({ path: "employee-docs/03/los.pdf", sha256: "a".repeat(64) }); e.meta["file_count"] = 3; }, /bestand zonder document/);
    await rejects((e) => { e.files.pop(); e.meta["file_count"] = 1; }, /document heeft geen bestand en geen vingerafdruk/);
    await rejects((e) => { e.meta["missing_files"] = [e.files[0]!.path]; }, /zowel als aanwezig als als ontbrekend/);
    await rejects((e) => { e.tables["employee_documents"]![1]!["storage_path"] = e.tables["employee_documents"]![0]!["storage_path"]; }, /twee documenten verwijzen naar hetzelfde bestand/);
  });
  it("pincodes, wachtwoorden, tokens en het toestelkenmerk van een handtekening", async () => {
    await rejects((e) => { e.tables["employees"]![0]!["pin"] = "$2a$10$verzonnen"; }, /veld "pin"/);
    await rejects((e) => { e.tables["employees"]![0]!["password_hash"] = "x"; }, /veld "password_hash"/);
    await rejects((e) => { e.tables["employment_contracts"]![0]!["employee_signed_device"] = "toestel-token"; }, /veld "employee_signed_device"/);
    await rejects((e) => { e.tables["employee_profiles"]![0]!["invite_token"] = "x"; }, /veld "invite_token"/);
    const env = await singleCompanyEnvelope();
    env.tables["employees"]![0]!["pin"] = "$2a$10$verzonnen";
    await reseal(env);
    await expect(verify(env)).rejects.not.toThrow(/verzonnen/); // de waarde komt nooit in de melding
  });
  it("ongeldige tijdstippen en een onbekend formaat", async () => {
    await rejects((e) => { e.meta["exported_at"] = "gisteren"; }, /exporttijdstip is ongeldig/, false);
    await rejects((e) => { e.meta["exported_at"] = "2027-13-45T00:00:00Z"; }, /exporttijdstip is ongeldig/, false);
    await rejects((e) => { e.meta["frozen_at"] = "01/01/2027"; }, /stilzettijdstip is ongeldig/, false);
    await rejects((e) => { delete e.meta["kind"]; }, /soort export ontbreekt/, false);
    await rejects((e) => { e.meta["complete"] = "ja"; }, /volledig/, false);
    await rejects((e) => { e.meta["format"] = "tikklok-cutover-export/2"; }, /exportformaat is onbekend/, false);
    await rejects((e) => { delete e.meta["canonical_sha256"]; }, /vingerafdruk/, false);
  });
});

describe("bestaande gegevens blijven tot er uitdrukkelijk gekozen is", () => {
  it("een ondertekend contract hier houdt zijn toestelkenmerk; de export hoeft het niet te bevatten", async () => {
    const signed = { employee_signed_at: "2026-12-20T10:00:00+00:00", employee_signed_name: "Lotte Peeters", employee_signature_image: "data:image/png;base64,iVBORw0KGgo=", status: "signed" };
    const env = await singleCompanyEnvelope((e) => { Object.assign(e.tables["employment_contracts"]![0]!, signed); });
    const { exp } = await verify(env);
    const target = emptyTarget(env);
    target["tk_employment_contracts"] = [{ ...env.tables["employment_contracts"]![0]!, created_by: null, employee_signed_device: "toestel-123", tenant_id: "t" }];
    const plan = planCutover({ exp, target, decisions, fileChecks: allOk(env) });
    expect(plan.matrix.find((m) => m.table === "tk_employment_contracts")).toMatchObject({ identical: 1, differing: 0, toInsert: 1 });
    expect(plan.differing).toEqual([]);
    expect(Object.keys(plan.inserts["tk_employment_contracts"]![0]!)).not.toContain("employee_signed_device");
    // Een echt verschil in de handtekening wordt gemeld en nooit overschreven.
    target["tk_employment_contracts"]![0]!["employee_signed_name"] = "Iemand anders";
    const changed = planCutover({ exp, target, decisions, fileChecks: allOk(env) });
    expect(changed.differing).toEqual([{ table: "tk_employment_contracts", key: "13000000-0000-4000-8000-000000000001", columns: ["employee_signed_name"] }]);
    expect(changed.ready).toBe(false);
  });
  it("rijen die alleen hier bestaan vragen een bevestiging per onderdeel, gebonden aan het exacte aantal", async () => {
    const env = await singleCompanyEnvelope();
    const { exp } = await verify(env);
    const target = emptyTarget(env);
    target["tk_time_entries"] = [{ id: "29000000-0000-4000-8000-000000000001", employee_id: "01000000-0000-4000-8000-000000000001", clock_in: "2026-11-02T07:00:00+00:00", clock_out: "2026-11-02T15:00:00+00:00", created_at: "2026-11-02T07:00:00+00:00", tenant_id: "t" }];
    const open = planCutover({ exp, target, decisions, fileChecks: allOk(env) });
    expect(open.targetOnly).toEqual([{ table: "tk_time_entries", count: 1, accepted: false, keys: ["29000000-0000-4000-8000-000000000001"] }]);
    expect(open.ready).toBe(false);
    const accepted = planCutover({ exp, target, decisions: { ...decisions, targetOnly: ["tk_time_entries:1"] }, fileChecks: allOk(env) });
    expect(accepted.ready).toBe(true);
    expect(accepted.targetOnly[0]?.accepted).toBe(true);
    const wrongCount = planCutover({ exp, target, decisions: { ...decisions, targetOnly: ["tk_time_entries:2"] }, fileChecks: allOk(env) });
    expect(wrongCount.ready).toBe(false);
  });
  it("een document dat hier al staat wordt ook nagekeken: ontbrekend of afwijkend bestand blokkeert", async () => {
    const env = await singleCompanyEnvelope();
    const { exp } = await verify(env);
    const base = planCutover({ exp, target: emptyTarget(env), decisions, fileChecks: allOk(env) });
    const target = after(emptyTarget(env), base.inserts);
    const [first, second] = env.files.map((f) => f.path);
    const plan = planCutover({ exp, target, decisions, fileChecks: { [first!]: "missing", [second!]: "mismatch" } });
    expect(plan.blockers.filter((b) => /staat al in Werkbonnen, maar het bestand/.test(b))).toHaveLength(2);
    expect(plan.final).toBe(false);
  });
  it("overlappende en open registraties in de bron blijven ongeldig", async () => {
    const env = await singleCompanyEnvelope((e) => {
      e.tables["time_entries"]!.push(
        { id: "20000000-0000-4000-8000-000000000003", employee_id: "01000000-0000-4000-8000-000000000001", clock_in: "2026-12-23T16:00:00+00:00", clock_out: "2026-12-23T18:00:00+00:00", created_at: "2026-12-23T16:00:00+00:00" },
        { id: "20000000-0000-4000-8000-000000000004", employee_id: "01000000-0000-4000-8000-000000000002", clock_in: "2026-12-31T08:00:00+00:00", clock_out: null, created_at: "2026-12-31T08:00:00+00:00" },
      );
    });
    const { exp } = await verify(env);
    const plan = planCutover({ exp, target: emptyTarget(env), decisions, fileChecks: allOk(env) });
    expect(plan.held.filter((h) => h.table === "tk_time_entries").map((h) => [h.key.slice(-1), h.reason]).sort()).toEqual([["1", "overlap"], ["3", "overlap"], ["4", "open"]]);
    expect((plan.inserts["tk_time_entries"] ?? []).map((r) => String(r["id"]).slice(-1))).toEqual(["2"]);
  });
});

describe("verplichte velden van Werkbonnen", () => {
  const targetColumns = {
    tk_employee_profiles: { defaults: { salary_advances: [], is_contractor: false }, required: ["employee_id", "created_at"] },
    tk_calendar_events: { defaults: { body: "" }, required: ["created_by", "event_date", "id", "title"] },
  };
  it("een leeg veld met een vaste standaardwaarde wordt zichtbaar aangevuld, en een tweede proefrun herkent de rij als gelijk", async () => {
    const env = await singleCompanyEnvelope();
    const { exp } = await verify(env);
    const users = { ...SOURCE_USERS, "00000000-0000-4000-8000-000000000001": "00000000-0000-4000-8000-0000000000a0", "00000000-0000-4000-8000-000000000002": "00000000-0000-4000-8000-0000000000a0" };
    const plan = planCutover({ exp, target: emptyTarget(env), decisions: { keepTarget: [], users }, fileChecks: allOk(env), targetColumns });
    expect(plan.defaulted).toEqual([{ table: "tk_employee_profiles", column: "salary_advances", rows: 2 }]);
    expect(plan.inserts["tk_employee_profiles"]?.map((r) => r["salary_advances"])).toEqual([[], []]);
    expect(plan.inserts["tk_employee_profiles"]?.map((r) => r["is_contractor"])).toEqual([false, false]); // was al ingevuld: ongewijzigd
    expect(plan.held).toEqual([]);
    const stored = after(emptyTarget(env), plan.inserts);
    // Werkbonnen heeft een extra veld dat de oude tikklok niet kent: dat is geen verschil.
    stored["tk_employee_profiles"] = stored["tk_employee_profiles"]!.map((r) => ({ ...r, alleen_in_werkbonnen: "x" }));
    const again = planCutover({ exp, target: stored, decisions: { keepTarget: [], users }, fileChecks: allOk(env), targetColumns });
    expect(again).toMatchObject({ toInsert: 0, differing: [], blockers: [], final: true });
  });
  it("een verplichte auteur die leeg gelaten wordt: de rij blijft achter met een duidelijke reden", async () => {
    const env = await singleCompanyEnvelope();
    const { exp } = await verify(env);
    const plan = planCutover({ exp, target: emptyTarget(env), decisions, fileChecks: allOk(env), targetColumns });
    expect(plan.inserts["tk_calendar_events"]).toBeUndefined();
    expect(plan.held.filter((h) => h.table === "tk_calendar_events")).toEqual([
      { table: "tk_calendar_events", key: "22000000-0000-4000-8000-000000000001", reason: "required", with: "created_by" },
      { table: "tk_calendar_events", key: "22000000-0000-4000-8000-000000000002", reason: "required", with: "created_by" },
    ]);
    expect(plan.final).toBe(false);
  });
});

describe("jaarwissel in de export", () => {
  it("31 december 23:55 → 1 januari 00:20: zelfde nummer, zelfde week, 5 en 20 minuten", async () => {
    const id = "20000000-0000-4000-8000-00000000000a";
    const env = await singleCompanyEnvelope((e) => {
      e.tables["time_entries"]!.push({ id, employee_id: "01000000-0000-4000-8000-000000000001", clock_in: "2026-12-31T22:55:00+00:00", clock_out: "2026-12-31T23:20:00+00:00", created_at: "2026-12-31T22:55:00+00:00" });
      e.meta["frozen_at"] = "2026-12-31T23:30:00+00:00"; e.meta["exported_at"] = "2026-12-31T23:32:00.000Z";
    });
    const { exp, proof } = await verify(env);
    expect(proof.final).toBe(true);
    const plan = planCutover({ exp, target: emptyTarget(env), decisions, fileChecks: allOk(env) });
    const row = plan.inserts["tk_time_entries"]?.find((r) => r["id"] === id) as RawEntry | undefined;
    expect(row).toMatchObject({ id, clock_in: "2026-12-31T22:55:00+00:00", clock_out: "2026-12-31T23:20:00+00:00" });
    expect(entryMinutes(row!)).toBe(25);
    expect(dayReport([row!], { from: "2026-12-31", to: "2027-01-01" }).rows.map((r) => [r.day, r.minutes, r.entryIds])).toEqual([["2026-12-31", 5, [id]], ["2027-01-01", 20, [id]]]);
    expect(dayReport([row!], { from: "2027-01-01", to: "2027-01-31" }).rows).toEqual([{ employeeId: row!.employee_id, day: "2027-01-01", minutes: 20, carriedInMinutes: 20, entryIds: [id] }]);
    expect(weekBasis([row!])).toEqual([{ employeeId: row!.employee_id, weekStart: "2026-12-28", minutes: 25, entryIds: [id] }]);
    expect(plan.minutes.every((m) => m.exact)).toBe(true);
  });
});
