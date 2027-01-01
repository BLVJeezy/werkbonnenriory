import { beforeEach, describe, expect, it } from "vitest";
import { EXPORT_FORMAT, sha256Hex, type ReviewInput } from "./cutover-plan";
import { activateCutover, buildCutover, recordDryRun, stageDocument, type CutoverDb, type DocumentEntry } from "./cutover.server";
import type { Row } from "./reconcile";
import { FIXTURE_NOW, SOURCE_USERS, emptyTarget, fileBytes, singleCompanyEnvelope, type Envelope } from "@/test/cutover-fixture";

// Nagebootste private opslag en databank in het geheugen. Alle bestanden en personen zijn verzonnen.
const ACTOR = "00000000-0000-4000-8000-0000000000a0", RUN = "30000000-0000-4000-8000-000000000001";
const BUCKET = "tikklok-documents";
type Fake = CutoverDb & { objects: Map<string, Uint8Array>; tables: Record<string, Row[]>; calls: { fn: string; args: Record<string, unknown> }[]; uploads: number; fingerprint: string; ids: Map<string, string>; /** Laat een ander zijn bestand schrijven vlak vóór onze upload. */ beforeUpload?: () => void };

function fakeDb(tables: Record<string, Row[]>): Fake {
  const objects = new Map<string, Uint8Array>();
  const calls: Fake["calls"] = [];
  const query = (name: string) => {
    let rows = [...(tables[name] ?? [])];
    const q = {
      select: () => q, order: () => q,
      eq: (column: string, value: unknown) => { rows = rows.filter((r) => r[column] === value); return q; },
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
    };
    return q;
  };
  const fake: Fake = {
    objects, tables, calls, uploads: 0, fingerprint: "f".repeat(64), ids: new Map(),
    from: (name: string) => query(name),
    rpc: async (fn, args = {}) => {
      calls.push({ fn, args });
      const log = (tables["tk_import_files"] ??= []);
      const last = log.find((r) => r["storage_path"] === args["p_path"]);
      if (fn === "tk_import_target_fingerprint") return { data: fake.fingerprint, error: null };
      if (fn === "tk_import_file_reserve") {
        if (objects.has(String(args["p_path"]))) return { data: null, error: { message: "TKI_FILE_EXISTS" } };
        if (last?.["kind"] === "reserved") return { data: null, error: { message: "TKI_FILE_BUSY" } };
        const id = `reservatie-${log.length}`; log.unshift({ id, storage_path: args["p_path"], kind: "reserved" });
        return { data: { reservation: id }, error: null };
      }
      if (fn === "tk_import_file_settle") {
        const mine = log.find((r) => r["id"] === args["p_reservation"]), path = String(mine?.["storage_path"]), object = args["p_object_id"];
        if (object !== null && fake.ids.get(path) !== object) return { data: null, error: { message: "TKI_FILE_LOST" } };
        log.unshift({ storage_path: path, kind: object === null ? "failed" : "staged" });
        return { data: {}, error: null };
      }
      if (fn === "tk_cutover_activate") return { data: { already: false }, error: null };
      if (fn === "tk_import_target_columns") return { data: { tk_employee_profiles: { defaults: { salary_advances: [] }, required: ["employee_id"] }, tk_calendar_events: { defaults: {}, required: ["created_by", "event_date", "title"] } }, error: null };
      if (fn === "tk_import_record_dry_run") return { data: { run: RUN, proof_final: true }, error: null };
      return { data: null, error: { message: "onbekend" } };
    },
    storage: {
      from: (bucket: string) => {
        if (bucket !== BUCKET) throw new Error(`verkeerde opslag: ${bucket}`);
        return {
          list: async (folder = "", options) => ({ data: [...objects.keys()].filter((k) => (k.includes("/") ? k.slice(0, k.lastIndexOf("/")) : "") === folder).map((k) => ({ name: k.slice(k.lastIndexOf("/") + 1) })).filter((o) => !options?.search || o.name.includes(options.search)), error: null }),
          download: async (path: string) => (objects.has(path) ? { data: { arrayBuffer: async () => (objects.get(path) as Uint8Array).slice().buffer } as unknown as Blob, error: null } : { data: null, error: { message: "niet gevonden" } }),
          upload: async (path: string, body: Uint8Array, options) => {
            fake.beforeUpload?.();
            if (objects.has(path) && !options.upsert) return { data: null, error: { message: "bestaat al" } };
            fake.uploads++; objects.set(path, body); fake.ids.set(path, `object-${fake.uploads}`);
            return { data: { id: `object-${fake.uploads}` }, error: null };
          },
        };
      },
    },
  };
  return fake;
}

let env: Envelope, db: Fake, docs: DocumentEntry[];
const [DOC1, DOC2] = ["08000000-0000-4000-8000-000000000001", "08000000-0000-4000-8000-000000000002"];
const PATH1 = "employee-docs/01/contract-2022.pdf";
const stage = (documentId: string, bytes: Uint8Array, runId = RUN) => stageDocument(db, ACTOR, { runId, documentId, bytes });
const logged = () => db.calls.filter((c) => c.fn === "tk_import_file_settle" && c.args["p_object_id"] !== null).length;

beforeEach(async () => {
  env = await singleCompanyEnvelope();
  docs = await Promise.all((env.tables["employee_documents"] ?? []).map(async (d, i) => ({
    id: String(d["id"]), employee_id: String(d["employee_id"]), path: String(d["storage_path"]), sha256: await sha256Hex(fileBytes(i + 1)), size: fileBytes(i + 1).byteLength, mime: "application/pdf", state: "missing" as const, in_target: false,
  })));
  db = fakeDb({
    ...emptyTarget(env),
    tk_import_runs: [
      { id: RUN, kind: "dry_run", source_format: EXPORT_FORMAT, summary: { documents: docs } },
      { id: "30000000-0000-4000-8000-000000000002", kind: "dry_run", source_format: "legacy", summary: { documents: docs } },
      { id: "30000000-0000-4000-8000-000000000003", kind: "apply", source_format: null, summary: {} },
    ],
  });
});

describe("privaat bestand klaarzetten", () => {
  it("bewaart het juiste bestand op exact het pad uit de export, in de private opslag", async () => {
    expect(await stage(DOC1, fileBytes(1))).toEqual({ state: "staged", documentId: DOC1 });
    expect([...db.objects.keys()]).toEqual([PATH1]);
    expect(await sha256Hex(db.objects.get(PATH1)!)).toBe(docs[0]!.sha256);
    expect(db.calls[0]).toEqual({ fn: "tk_import_file_reserve", args: { p_actor: ACTOR, p_run: RUN, p_document: DOC1, p_path: PATH1, p_sha256: docs[0]!.sha256, p_size: docs[0]!.size } });
  });
  it("weigert een bestand met andere inhoud of andere grootte vóór er iets bewaard of vastgelegd is", async () => {
    const sameSize = fileBytes(1); sameSize[9] = (sameSize[9] ?? 0) ^ 1;
    await expect(stage(DOC1, sameSize)).rejects.toThrow(/inhoud wijkt af/);
    await expect(stage(DOC1, fileBytes(2))).rejects.toThrow(/grootte klopt niet/);
    await expect(stage(DOC1, new Uint8Array(0))).rejects.toThrow(/leeg of groter/);
    await expect(stage(DOC2, fileBytes(1))).rejects.toThrow(/grootte klopt niet/); // juist bestand, verkeerd document
    expect(db.objects.size).toBe(0);
    expect(db.calls).toEqual([]);
  });
  it("hetzelfde bestand staat er al: niets overschreven, niets extra vastgelegd, en het blijft onverwijderbaar", async () => {
    db.objects.set(PATH1, fileBytes(1));
    expect(await stage(DOC1, fileBytes(1))).toEqual({ state: "already", documentId: DOC1 });
    expect(db.uploads).toBe(0);
    expect(logged()).toBe(0);
    expect(db.objects.has(PATH1)).toBe(true);
  });
  it("er staat al een ander bestand op dat pad: geweigerd en ongemoeid gelaten", async () => {
    const other = new TextEncoder().encode("bestaand bestand van iemand anders");
    db.objects.set(PATH1, other);
    await expect(stage(DOC1, fileBytes(1))).rejects.toThrow(/al een ander bestand.*niet overschreven/);
    expect(db.objects.get(PATH1)).toBe(other);
    expect(db.uploads).toBe(0);
    expect(logged()).toBe(0);
  });
  it("twee keer opladen is veilig", async () => {
    await stage(DOC1, fileBytes(1));
    expect(await stage(DOC1, fileBytes(1))).toEqual({ state: "already", documentId: DOC1 });
    expect(db.uploads).toBe(1);
    expect(logged()).toBe(1);
  });
  it("alleen documenten uit een proefrun met een gecontroleerde export, voor een medewerker van dit bedrijf", async () => {
    await expect(stage("08000000-0000-4000-8000-000000000009", fileBytes(1))).rejects.toThrow(/niet met een vingerafdruk in de export/);
    await expect(stage(DOC1, fileBytes(1), "30000000-0000-4000-8000-000000000002")).rejects.toThrow(/gecontroleerde export/); // oefening in oud formaat
    await expect(stage(DOC1, fileBytes(1), "30000000-0000-4000-8000-000000000003")).rejects.toThrow(/gecontroleerde export/); // geen proefrun
    await expect(stage(DOC1, fileBytes(1), "30000000-0000-4000-8000-000000000099")).rejects.toThrow(/gecontroleerde export/);
    db.tables["tk_employees"] = (db.tables["tk_employees"] ?? []).filter((e) => e["id"] !== docs[0]!.employee_id); // fiche hoort bij een ander bedrijf
    await expect(stage(DOC1, fileBytes(1))).rejects.toThrow(/medewerker van dit document bestaat niet in dit bedrijf/);
    (db.tables["tk_import_runs"]![0]!["summary"] as { documents: DocumentEntry[] }).documents[1]!.path = "t/21000000-0000-4000-8000-000000000002/diploma.pdf";
    await expect(stage(DOC2, fileBytes(2))).rejects.toThrow(/pad van dit document is ongeldig/);
    expect(db.objects.size).toBe(0);
  });
});

describe("gelijktijdig opladen: nooit andermans bestand claimen of verwijderen", () => {
  const kinds = () => (db.tables["tk_import_files"] ?? []).map((r) => r["kind"]).reverse();
  it("een ander schrijft net vóór onze upload, zelfs met dezelfde inhoud: mislukt, niet van ons, niets verwijderd", async () => {
    for (const foreign of [new TextEncoder().encode("bestand van iemand anders"), fileBytes(1)]) {
      db.objects.clear(); db.tables["tk_import_files"] = [];
      db.beforeUpload = () => { db.objects.set(PATH1, foreign); db.ids.set(PATH1, "object-van-een-ander"); };
      await expect(stage(DOC1, fileBytes(1))).rejects.toThrow(/niets vastgelegd of verwijderd/);
      expect(db.objects.get(PATH1)).toBe(foreign);
      expect(kinds()).toEqual(["reserved", "failed"]);
      expect(logged()).toBe(0);
    }
  });
  it("twee beheerders tegelijk op hetzelfde document: precies één eigenaar", async () => {
    const results = await Promise.allSettled([stage(DOC1, fileBytes(1)), stage(DOC1, fileBytes(1))]);
    expect(results.filter((r) => r.status === "fulfilled" && r.value.state === "staged")).toHaveLength(1); // de andere: "staat er al" of geweigerd
    expect(kinds().filter((k) => k === "staged")).toHaveLength(1);
    expect(db.objects.size).toBe(1);
  });
  it("een upload met onbekende afloop of een intussen vervangen bestand telt nooit als eigen bestand", async () => {
    db.beforeUpload = () => { throw new Error("verbinding verbroken"); };
    await expect(stage(DOC1, fileBytes(1))).rejects.toThrow(/mislukt/);
    expect(logged()).toBe(0);
    delete db.beforeUpload;
    const storage = db.storage.from(BUCKET), replaced = new TextEncoder().encode("vervangen");
    db.storage = { from: () => ({ ...storage, upload: async (...a: Parameters<typeof storage.upload>) => { const out = await storage.upload(...a); db.objects.set(PATH1, replaced); return out; } }) };
    await expect(stage(DOC1, fileBytes(1))).rejects.toThrow(/intussen veranderd/);
    expect(db.objects.get(PATH1)).toBe(replaced);
    expect(logged()).toBe(0);
  });
});

describe("overschakelen rekent elk document op dat moment opnieuw na", () => {
  const WORDS = "OUDE TIKKLOK GESTOPT";
  const activated = () => db.calls.filter((c) => c.fn === "tk_cutover_activate");
  beforeEach(() => {
    db.objects.set(PATH1, fileBytes(1));
    db.tables["tk_import_runs"] = [{ id: RUN, kind: "dry_run", summary: { files: [{ path: PATH1, sha256: docs[0]!.sha256, size: docs[0]!.size }] } }];
  });
  it("geeft de zonet berekende vingerafdrukken en de vóóraf gelezen stand door", async () => {
    expect(await activateCutover(db, ACTOR, WORDS)).toEqual({ ok: true, already: false });
    expect(db.calls[0]?.fn).toBe("tk_import_target_fingerprint");
    expect(activated()[0]?.args).toEqual({ p_actor: ACTOR, p_run: RUN, p_target_fingerprint: db.fingerprint, p_files: [{ path: PATH1, sha256: docs[0]!.sha256, size: docs[0]!.size }], p_confirmation: WORDS });
  });
  it("een even groot maar ander, kleiner of verdwenen bestand houdt de overschakeling tegen", async () => {
    const other = fileBytes(1); other[12] = (other[12] ?? 0) ^ 1;
    for (const content of [other, fileBytes(2), null]) {
      if (content) db.objects.set(PATH1, content); else db.objects.delete(PATH1);
      await expect(activateCutover(db, ACTOR, WORDS)).rejects.toThrow(/document klopt niet meer/);
    }
    db.tables["tk_import_runs"] = [];
    await expect(activateCutover(db, ACTOR, WORDS)).rejects.toThrow(/nog geen proefrun/);
    expect(activated()).toHaveLength(0);
  });
});

describe("proefrun op de server", () => {
  const decisions: ReviewInput = { reviews: [], users: SOURCE_USERS, targetOnly: [], clockReview: null };
  it("controleert elk document tegen de private opslag en geeft pad, grootte en vingerafdruk zonder titel of bestandsnaam", async () => {
    const before = await buildCutover(db, ACTOR, env, decisions, { now: FIXTURE_NOW, sourceConfirmed: true });
    expect(before.documents.map((d) => [d.path, d.state])).toEqual([[PATH1, "missing"], ["employee-docs/02/diploma.pdf", "missing"]]);
    expect(JSON.stringify(before.documents)).not.toMatch(/Arbeidscontract|Diploma logistiek|title|file_name/);
    expect(before.plan.held.filter((h) => h.reason === "file-missing")).toHaveLength(2);
    await stage(DOC1, fileBytes(1));
    db.objects.set("employee-docs/02/diploma.pdf", fileBytes(1)); // verkeerd bestand op het juiste pad
    const after = await buildCutover(db, ACTOR, env, decisions, { now: FIXTURE_NOW, sourceConfirmed: true });
    expect(after.documents.map((d) => d.state)).toEqual(["ok", "mismatch"]);
    expect(after.plan.inserts["tk_employee_documents"]?.map((r) => r["id"])).toEqual([DOC1]);
    expect(after.plan.held.find((h) => h.table === "tk_employee_documents")).toMatchObject({ key: DOC2, reason: "file-mismatch" });
    expect(after.planHash).not.toBe(before.planHash);
  });
  it("geeft de databank alleen het stilzettijdstip uit de gecontroleerde export, nooit een ingetypte waarde", async () => {
    const built = await buildCutover(db, ACTOR, env, decisions, { now: FIXTURE_NOW, sourceConfirmed: true });
    const recorded = await recordDryRun(db, ACTOR, built);
    const args = db.calls.find((c) => c.fn === "tk_import_record_dry_run")!.args;
    expect(args["p_actor"]).toBe(ACTOR);
    expect(args["p_proof"]).toMatchObject({ format: EXPORT_FORMAT, kind: "final", complete: true, frozen_at: "2027-01-01T00:05:00+00:00", exported_at: "2027-01-01T00:07:00.000Z", source_confirmed: true, manifest_hash: env.meta["canonical_sha256"] });
    expect(recorded.proof.final).toBe(true);
    const legacy = await buildCutover(db, ACTOR, { meta: { frozen_at: "2027-01-01T00:05:00Z", exported_at: "2027-01-01T00:07:00Z", kind: "final" }, tables: { employees: env.tables["employees"], time_entries: env.tables["time_entries"] } }, { ...decisions, users: {} }, { now: FIXTURE_NOW, sourceConfirmed: true });
    const rehearsal = await recordDryRun(db, ACTOR, legacy);
    expect(db.calls.at(-1)!.args["p_proof"]).toMatchObject({ format: "legacy", frozen_at: null, manifest_hash: null, source_confirmed: false });
    expect(rehearsal.proof.final).toBe(false); // ook als de databank ja zou zeggen
  });
  it("een afwijkende registratie die hier behouden blijft: uren kloppen niet meer exact, dus geen eindbewijs", async () => {
    const entry = env.tables["time_entries"]![0]!;
    db.tables["tk_time_entries"] = [{ ...entry, clock_out: "2026-12-23T16:45:00+00:00", tenant_id: "t" }];
    const key = `tk_time_entries:${String(entry["id"])}`;
    const first = await buildCutover(db, ACTOR, env, decisions, { now: FIXTURE_NOW, sourceConfirmed: true });
    const kept: ReviewInput = { ...decisions, reviews: [{ key, digest: first.digests.differing[key]!, columns: [] }], clockReview: first.digests.clockReview };
    const built = await buildCutover(db, ACTOR, env, kept, { now: FIXTURE_NOW, sourceConfirmed: true });
    expect(built.plan.ready).toBe(true); // overnemen van de rest blijft mogelijk
    expect(built.plan.minutes.filter((m) => !m.exact)).toHaveLength(1);
    const recorded = await recordDryRun(db, ACTOR, built);
    expect(db.calls.at(-1)!.args["p_proof"]).toMatchObject({ integrity_blockers: 1 });
    expect(recorded.proof.final).toBe(false);
    expect(recorded.proof.notFinal.join(" ")).toMatch(/kloppen niet tot op de minuut/);
  });
  it("weigert een gewijzigde export nog vóór de bestemming gelezen wordt", async () => {
    (env.tables["time_entries"]![0] as Row)["clock_out"] = "2026-12-23T17:30:00+00:00";
    let read = false;
    const guarded = { ...db, from: (name: string) => { read = true; return db.from(name); } } as CutoverDb;
    await expect(buildCutover(guarded, ACTOR, env, decisions, { now: FIXTURE_NOW, sourceConfirmed: true })).rejects.toThrow(/vingerafdruk/);
    expect(read).toBe(false);
  });
});
