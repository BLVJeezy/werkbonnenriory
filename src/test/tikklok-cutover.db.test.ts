import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0267_tikklok_cutover_import_audit_and_gate.sql?raw";
import proofMigration from "../../drizzle/migrations/0268_tikklok_cutover_final_proof_and_file_staging.sql?raw";
import boundMigration from "../../drizzle/migrations/0270_tikklok_cutover_bound_proof_and_review.sql?raw";
import exclusionMigration from "../../drizzle/migrations/0280_tikklok_cutover_clock_exclusion_and_authors.sql?raw";
import correctionMigration from "../../drizzle/migrations/0281_tikklok_cutover_correction_proof_and_paid_payroll.sql?raw";
import tables from "./fixtures/tikklok-tables.sql?raw";
import { EXPORT_FORMAT, planCutover, planDigestInput, sha256Hex, sourceDigestInput } from "@/lib/tikklok/cutover-plan";
import { REAL_COMMIT, cutoverFixture, emp, uuid } from "./cutover-fixture";

// Losse testdatabank in het geheugen met verzonnen medewerkers en uren. Niets raakt een echte database.
const HOME = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002";
const ADMIN = "00000000-0000-4000-8000-0000000000a0", OTHER_ADMIN = "00000000-0000-4000-8000-0000000000a1", EMPLOYEE = "00000000-0000-4000-8000-0000000000a2";
const TIMEOUT = 60_000;
let db: PGlite;
const f = cutoverFixture();
const plan = planCutover({ exp: f.exp, target: f.target });
let sourceHash = "", planHash = "";
const H = (c: string) => c.repeat(64);
/** Een tijdstip zoveel minuten geleden: stilzetten en exporteren liggen altijd in het verleden. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

let who: { uid: string | null; tenant: string } = { uid: ADMIN, tenant: HOME };
const login = async (uid: string | null = ADMIN, tenant = HOME) => { who = { uid, tenant }; await db.exec(`RESET ROLE; SELECT set_config('test.uid','${uid ?? ""}',false), set_config('test.tenant','${tenant}',false), set_config('tk_import.writing','',false); SET ROLE ${uid ? "authenticated" : "anon"};`); };
/** De server van de app: volledige rechten, zonder aangemelde gebruiker. De handelende beheerder gaat uitdrukkelijk mee. */
const asServer = () => db.exec("RESET ROLE; SELECT set_config('test.uid','',false), set_config('test.tenant','',false), set_config('tk_import.writing','',false); SET ROLE service_role;");
const asUser = () => login(who.uid, who.tenant);
/** Testopzet: zet gegevens klaar buiten de klokbewaking om. */
const root = async (sql: string) => { await db.exec("RESET ROLE; SELECT set_config('tk_import.writing','on',false);"); return (await db.query<Record<string, unknown>>(sql)).rows; };
const count = async (table: string) => Number((await root(`SELECT count(*) AS n FROM public.${table}`))[0]?.["n"]);
const call = async <T>(sql: string, params: unknown[] = []) => (await db.query<{ r: T }>(sql, params)).rows[0]!.r;
type Proof = Record<string, unknown>;
const LEGACY: Proof = { format: "legacy" };
/** Een geldig eindbewijs: finale export, 30 minuten oud, een halfuur na het stilzetten gemaakt, bron bevestigd. */
const finalProof = (change: Proof = {}): Proof => ({ format: EXPORT_FORMAT, kind: "final", complete: true, source_blockers: 0, missing_files: 0, integrity_blockers: 0, source_commit: REAL_COMMIT, manifest_hash: H("a"), exported_at: ago(30), frozen_at: ago(60), source_confirmed: true, ...change });
const currentPrint = async () => { await asServer(); return call<string>("SELECT public.tk_import_target_fingerprint($1::uuid) AS r", [ADMIN]); };
const record = async (p: string, s: string, blockers: number, toInsert: number, held: number, proof: Proof, summary: unknown = {}, actor = ADMIN, fingerprint?: string) => {
  const seen = fingerprint ?? await currentPrint();
  await asServer();
  return call<{ run: string; proof_final: boolean }>("SELECT public.tk_import_record_dry_run($1::uuid,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9) AS r", [actor, s, p, toInsert, held, blockers, JSON.stringify(summary), JSON.stringify(proof), seen]);
};
const dryRun = (p = planHash, s = sourceHash, blockers = 0, toInsert = 61, held = 4, proof: Proof = LEGACY) => record(p, s, blockers, toInsert, held, proof);
const apply = async (category: string, rows: unknown[], p = planHash, s = sourceHash, actor = ADMIN) => {
  await asServer();
  return call<{ run: string; written: number; already: boolean }>("SELECT public.tk_import_apply($1::uuid,$2,$3::jsonb,$4,$5) AS r", [actor, category, JSON.stringify(rows), s, p]);
};
const rollback = async (run: string, words = "OVERNAME TERUGDRAAIEN") => { await asUser(); return call<{ deleted: number; already: boolean }>("SELECT public.tk_import_rollback($1::uuid,$2) AS r", [run, words]); };
const state = async () => { await asUser(); return call<{ id: string; kind: string; category: string; rolled_back: boolean; proof_final: boolean; source_format: string | null }[]>("SELECT public.tk_import_state() AS r"); };
const preflight = async () => { await asUser(); return call<Record<string, unknown>>("SELECT public.tk_cutover_preflight() AS r"); };
const entries = plan.inserts["tk_time_entries"] ?? [];

beforeAll(async () => {
  sourceHash = await sha256Hex(sourceDigestInput(f.exp));
  planHash = await sha256Hex(planDigestInput(plan, sourceHash));
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA storage;
    GRANT USAGE ON SCHEMA auth, storage TO authenticated, anon;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
    CREATE TABLE public.platform_admins(user_id uuid PRIMARY KEY, company_login boolean NOT NULL DEFAULT false);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u IN ('${ADMIN}'::uuid,'${OTHER_ADMIN}'::uuid) AND r='admin' $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.home_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id IS NULL THEN NEW.tenant_id := public.current_tenant_id(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE t uuid; parent uuid; BEGIN parent := (to_jsonb(NEW)->>TG_ARGV[1])::uuid;
      EXECUTE format('SELECT tenant_id FROM public.%I WHERE id=$1', TG_ARGV[0]) INTO t USING parent;
      IF NEW.tenant_id IS NULL THEN NEW.tenant_id := t; END IF; IF NEW.tenant_id IS DISTINCT FROM t THEN RAISE EXCEPTION 'Ander bedrijf'; END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_clock_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Historiek kan niet gewijzigd of verwijderd worden' USING ERRCODE='42501'; END $$;
    ${tables}
    ALTER TABLE public.tk_employees ALTER COLUMN pin SET DEFAULT 'x';
    CREATE FUNCTION public.tk_set_hr_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at=now(); RETURN NEW; END $$;
    CREATE TRIGGER tk_updated_at BEFORE UPDATE ON public.tk_employee_profiles FOR EACH ROW EXECUTE FUNCTION public.tk_set_hr_updated_at();
    CREATE TABLE public.tenants(id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'open');
    CREATE TABLE public.user_roles(user_id uuid NOT NULL, role text NOT NULL, tenant_id uuid NOT NULL);
    INSERT INTO public.tenants(id) VALUES ('${HOME}'), ('${OTHER}');
    INSERT INTO public.user_roles VALUES ('${ADMIN}','admin','${HOME}'), ('${OTHER_ADMIN}','admin','${OTHER}'), ('${EMPLOYEE}','technician','${HOME}');
    CREATE TABLE public.tk_clock_settings(tenant_id uuid PRIMARY KEY, clock_writer text NOT NULL DEFAULT 'standalone', kiosk_enforced boolean NOT NULL DEFAULT false, updated_by uuid, updated_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.tk_employee_clock_access(employee_id uuid PRIMARY KEY, allowed boolean NOT NULL DEFAULT true);
    CREATE TABLE public.tk_clock_access_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), action text NOT NULL, actor uuid, detail text, tenant_id uuid);
    CREATE FUNCTION public.tk_clock_allowed(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS (SELECT 1 FROM public.tk_employee_clock_access a WHERE a.employee_id = p AND a.allowed) $$;
    CREATE FUNCTION public.tk_set_clock_writer(p_writer text, p_confirmation text) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
    GRANT EXECUTE ON FUNCTION public.tk_set_clock_writer(text, text) TO authenticated;
    CREATE TABLE storage.objects(id uuid NOT NULL DEFAULT gen_random_uuid(), bucket_id text, name text, version text DEFAULT gen_random_uuid()::text, metadata jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(bucket_id, name));`);
  await db.exec(migration);
  await db.exec(proofMigration);
  await db.exec(boundMigration);
  await db.exec(exclusionMigration);
  await db.exec(correctionMigration);
  await db.exec("SELECT set_config('tk_import.writing','on',false)");
  for (const e of f.target["tk_employees"] ?? []) await db.query("INSERT INTO public.tk_employees(id,name,tenant_id) VALUES($1,$2,$3)", [e["id"], e["name"], HOME]);
  await db.query("INSERT INTO public.tk_employees(id,name,tenant_id) VALUES($1,'Ander bedrijf',$2)", [emp(8), OTHER]);
  for (const r of f.target["tk_time_entries"] ?? []) await db.query("INSERT INTO public.tk_time_entries(id,employee_id,clock_in,clock_out,created_at,tenant_id) VALUES($1,$2,$3,$4,$5,$6)", [r["id"], r["employee_id"], r["clock_in"], r["clock_out"], r["created_at"], HOME]);
}, TIMEOUT);
afterAll(async () => { await db.close(); });

describe("wie mag", () => {
  it("vastleggen en overnemen kan alleen de server, voor een beheerder van het eerste bedrijf; niemand leest het logboek rechtstreeks", async () => {
    // Een aangemelde gebruiker, ook de beheerder zelf, kan deze functies niet rechtstreeks aanroepen.
    for (const uid of [ADMIN, EMPLOYEE]) {
      await login(uid);
      await expect(db.query("SELECT public.tk_import_record_dry_run($1::uuid,$2,$3,0,0,0,'{}'::jsonb,$4::jsonb,$2)", [ADMIN, sourceHash, planHash, JSON.stringify(finalProof())])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_import_apply($1::uuid,'tk_time_entries',$2::jsonb,$3,$4)", [ADMIN, JSON.stringify(entries), sourceHash, planHash])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_import_file_reserve($1::uuid,$2::uuid,$2::uuid,'a/x.pdf',$3,10)", [ADMIN, uuid(1), H("1")])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_import_file_settle($1::uuid,$1::uuid,null)", [ADMIN])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_import_reconcile($1::uuid,'tk_employee_profiles','[]'::jsonb,$2,$3)", [ADMIN, sourceHash, planHash])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_cutover_activate($1::uuid,$1::uuid,$2,'[]'::jsonb,'OUDE TIKKLOK GESTOPT')", [ADMIN, planHash])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_import_target_fingerprint($1::uuid)", [ADMIN])).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT public.tk_import_actor_guard($1::uuid)", [ADMIN])).rejects.toThrow(/permission denied/);
    }
    // De server kan het alleen namens een beheerder van het eerste bedrijf.
    for (const actor of [EMPLOYEE, OTHER_ADMIN, uuid(404)]) {
      await expect(record(planHash, sourceHash, 0, 61, 4, finalProof(), {}, actor)).rejects.toThrow(/Alleen de beheerder/);
      await expect(apply("tk_time_entries", entries, planHash, sourceHash, actor)).rejects.toThrow(/Alleen de beheerder/);
    }
    await login(EMPLOYEE);
    await expect(preflight()).rejects.toThrow(/Alleen de beheerder/);
    await expect(db.query("SELECT public.tk_import_file_state()")).rejects.toThrow(/Alleen de beheerder/);
    await expect(db.query("SELECT * FROM public.tk_import_runs")).rejects.toThrow(/permission denied/);
    await expect(db.query("SELECT * FROM public.tk_import_run_rows")).rejects.toThrow(/permission denied/);
    await expect(db.query("SELECT * FROM public.tk_import_files")).rejects.toThrow(/permission denied/);
    await login(OTHER_ADMIN, OTHER);
    await expect(state()).rejects.toThrow(/TKI_HOME_ONLY/);
    await expect(preflight()).rejects.toThrow(/TKI_HOME_ONLY/);
    await login(null);
    await expect(db.query("SELECT public.tk_import_state()")).rejects.toThrow(/permission denied/);
    await login(ADMIN);
    await expect(db.query("SELECT * FROM public.tk_import_runs")).rejects.toThrow(/permission denied/);
    expect(await count("tk_import_runs")).toBe(0);
  }, TIMEOUT);
});

describe("overnemen: alles of niets, één keer", () => {
  it("weigert zonder proefrun, met een blokkerende proefrun of met een ander plan", async () => {
    await login();
    await expect(apply("tk_time_entries", entries)).rejects.toThrow(/TKI_NO_DRY_RUN/);
    await dryRun(planHash, sourceHash, 2);
    await expect(apply("tk_time_entries", entries)).rejects.toThrow(/TKI_NO_DRY_RUN/);
    await dryRun(H("b"), sourceHash, 0);
    await expect(apply("tk_time_entries", entries)).rejects.toThrow(/TKI_NO_DRY_RUN/);
    await expect(apply("tk_employees", [{ id: emp(9), name: "Nieuw" }])).rejects.toThrow(/TKI_CATEGORY/);
    await expect(apply("tk_approved_devices", [{ id: uuid(1) }])).rejects.toThrow(/TKI_CATEGORY/);
    expect(await count("tk_time_entries")).toBe(177);
  }, TIMEOUT);

  it("weigert een open of overlappende registratie en schrijft dan niets", async () => {
    await dryRun();
    const open = (f.exp.tables["time_entries"] ?? []).find((r) => r["id"] === f.ids.open)!;
    const a = (f.exp.tables["time_entries"] ?? []).find((r) => r["id"] === f.ids.a)!, b = (f.exp.tables["time_entries"] ?? []).find((r) => r["id"] === f.ids.b)!;
    await expect(apply("tk_time_entries", [...entries, open])).rejects.toThrow(/TKI_OPEN/);
    await expect(apply("tk_time_entries", [...entries, a, b])).rejects.toThrow(/TKI_OVERLAP/);
    const existing = f.target["tk_time_entries"]![0]!;
    await expect(apply("tk_time_entries", [{ ...existing, id: uuid(9001), tenant_id: undefined }])).rejects.toThrow(/TKI_OVERLAP/);
    await expect(apply("tk_time_entries", [{ ...entries[0], clock_out: entries[0]!["clock_in"] }])).rejects.toThrow(/TKI_INVALID/);
    expect(await count("tk_time_entries")).toBe(177);
    expect(Number((await root("SELECT count(*) AS n FROM public.tk_import_runs WHERE kind='apply'"))[0]?.["n"])).toBe(0);
  }, TIMEOUT);

  it("neemt exact de 61 registraties over met hun eigen nummer en tijdstip, voor het juiste bedrijf", async () => {
    await login();
    const result = await apply("tk_time_entries", entries.map((r) => ({ ...r, tenant_id: OTHER })));
    expect(result).toMatchObject({ written: 61, already: false });
    expect(await count("tk_time_entries")).toBe(238);
    const rows = await root(`SELECT e.id, e.clock_in, e.tenant_id FROM public.tk_time_entries e JOIN public.tk_import_run_rows rr ON rr.row_key = e.id::text WHERE rr.run_id='${result.run}'`);
    expect(rows).toHaveLength(61);
    expect(rows.every((r) => r["tenant_id"] === HOME)).toBe(true);
    const first = entries[0]!;
    expect(new Date(String(rows.find((r) => r["id"] === first["id"])?.["clock_in"])).toISOString()).toBe(first["clock_in"]);
  }, TIMEOUT);

  it("opnieuw insturen schrijft niets dubbel", async () => {
    await login();
    const again = await apply("tk_time_entries", entries);
    expect(again).toMatchObject({ written: 61, already: true });
    expect(await count("tk_time_entries")).toBe(238);
    expect(Number((await root("SELECT count(*) AS n FROM public.tk_import_runs WHERE kind='apply'"))[0]?.["n"])).toBe(1);
  }, TIMEOUT);

  it("het logboek kan niet gewijzigd of gewist worden", async () => {
    await db.exec("RESET ROLE");
    await expect(db.exec("UPDATE public.tk_import_runs SET rows_written = 0")).rejects.toThrow(/Historiek/);
    await expect(db.exec("DELETE FROM public.tk_import_run_rows")).rejects.toThrow(/Historiek/);
  }, TIMEOUT);
});

describe("loonberekeningen en documenten", () => {
  it("geen tweede loonberekening voor dezelfde maand; geen document zonder bestand", async () => {
    await root(`INSERT INTO public.tk_payroll_runs(id,employee_id,period_month,status,tenant_id) VALUES('${uuid(7001)}','${emp(1)}','2026-11-01','paid','${HOME}')`);
    await login(); await dryRun(H("c"), sourceHash);
    await expect(apply("tk_payroll_runs", [{ id: uuid(7002), employee_id: emp(1), period_month: "2026-11-01", status: "paid" }], H("c"))).rejects.toThrow(/TKI_PAYROLL_DUPLICATE/);
    const doc = { id: uuid(6001), employee_id: emp(1), title: "Attest", document_type: "other", file_name: "attest.pdf", mime_type: "application/pdf", created_at: "2026-06-01T08:00:00Z", updated_at: "2026-06-01T08:00:00Z", storage_path: "a/ok.pdf", file_size: 10 };
    await expect(apply("tk_employee_documents", [doc], H("c"))).rejects.toThrow(/TKI_FILE_MISSING/);
    await root(`INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('andere-bucket','a/ok.pdf','{"size":10}')`);
    await dryRun(H("c"), sourceHash);
    await expect(apply("tk_employee_documents", [doc], H("c"))).rejects.toThrow(/TKI_FILE_MISSING/);
    await root(`INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('tikklok-documents','a/ok.pdf','{"size":11}')`);
    await dryRun(H("c"), sourceHash);
    await expect(apply("tk_employee_documents", [doc], H("c"))).rejects.toThrow(/TKI_FILE_MISSING/); // andere grootte dan het document
    await root(`UPDATE storage.objects SET metadata = '{"size":10}' WHERE bucket_id = 'tikklok-documents'`);
    await expect(apply("tk_employee_documents", [doc], H("c"))).rejects.toThrow(/TKI_TARGET_CHANGED/); // het bestand veranderde na de proefrun
    await dryRun(H("c"), sourceHash);
    expect(await apply("tk_employee_documents", [doc], H("c"))).toMatchObject({ written: 1, already: false });
    expect(await count("tk_payroll_runs")).toBe(1);
  }, TIMEOUT);

  it("een rij van een medewerker van een ander bedrijf komt er niet in", async () => {
    await login();
    await dryRun(H("c"), sourceHash);
    await expect(apply("tk_overtime_week_notes", [{ id: uuid(5001), employee_id: emp(7), week_start: "2026-06-01", note: "x" }], H("c"))).rejects.toThrow();
    expect(await count("tk_overtime_week_notes")).toBe(0);
  }, TIMEOUT);
});

describe("terugdraaien", () => {
  it("vraagt de letterlijke bevestiging en gaat in omgekeerde volgorde", async () => {
    await login();
    const runs = await state();
    const entryRun = runs.find((r) => r.kind === "apply" && r.category === "tk_time_entries")!, docRun = runs.find((r) => r.kind === "apply" && r.category === "tk_employee_documents")!;
    await expect(rollback(entryRun.id, "ja")).rejects.toThrow(/TKI_CONFIRM_REQUIRED/);
    await expect(rollback(entryRun.id)).rejects.toThrow(/TKI_ORDER/);
    await expect(rollback(uuid(1))).rejects.toThrow(/TKI_NOT_FOUND/);
    expect(await rollback(docRun.id)).toMatchObject({ deleted: 1, already: false });
    expect(await count("tk_employee_documents")).toBe(0);
  }, TIMEOUT);

  it("draait niets terug zodra één overgenomen rij gewijzigd is", async () => {
    const id = String(entries[0]!["id"]);
    await root(`UPDATE public.tk_time_entries SET clock_out = clock_out + interval '1 minute' WHERE id='${id}'`);
    await login();
    const run = (await state()).find((r) => r.kind === "apply" && r.category === "tk_time_entries")!;
    await expect(rollback(run.id)).rejects.toThrow(/TKI_CHANGED/);
    expect(await count("tk_time_entries")).toBe(238);
    await root(`UPDATE public.tk_time_entries SET clock_out = clock_out - interval '1 minute' WHERE id='${id}'`);
    await login();
    expect(await rollback(run.id)).toMatchObject({ deleted: 61, already: false });
    expect(await count("tk_time_entries")).toBe(177);
    expect(await rollback(run.id)).toMatchObject({ already: true });
    const kept = await root(`SELECT count(*) AS n FROM public.tk_time_entries WHERE id = ANY(ARRAY[${(f.target["tk_time_entries"] ?? []).map((r) => `'${String(r["id"])}'`).join(",")}]::uuid[])`);
    expect(Number(kept[0]?.["n"])).toBe(177);
  }, TIMEOUT);

  it("na terugdraaien kan hetzelfde plan opnieuw overgenomen worden", async () => {
    await expect(apply("tk_time_entries", entries)).rejects.toThrow(/TKI_NO_DRY_RUN|TKI_TARGET_CHANGED/); // eerst een nieuwe proefrun
    await dryRun();
    expect(await apply("tk_time_entries", entries)).toMatchObject({ written: 61, already: false });
    expect(await count("tk_time_entries")).toBe(238);
  }, TIMEOUT);
});

describe("private bestanden: reserveren, opladen, pas dan vastleggen", () => {
  const PATH = "employee-docs/01/attest.pdf", SHA = H("1"), DOC = uuid(6101);
  const documents = [
    { id: DOC, employee_id: emp(1), path: PATH, sha256: SHA, size: 10 },
    { id: uuid(6102), employee_id: emp(8), path: "employee-docs/08/ander-bedrijf.pdf", sha256: H("2"), size: 10 },
    { id: uuid(6103), employee_id: emp(2), path: "employee-docs/02/race.pdf", sha256: H("3"), size: 10 },
  ];
  let run = "", legacyRun = "";
  const reserve = async (document = DOC, path = PATH, sha = SHA, size = 10, r = run, actor = ADMIN) => {
    await asServer();
    return (await call<{ reservation: string }>("SELECT public.tk_import_file_reserve($1::uuid,$2::uuid,$3::uuid,$4,$5,$6) AS r", [actor, r, document, path, sha, size])).reservation;
  };
  const settle = async (reservation: string, objectId: string | null, actor = ADMIN) => { await asServer(); return call<{ staged: boolean }>("SELECT public.tk_import_file_settle($1::uuid,$2::uuid,$3) AS r", [actor, reservation, objectId]); };
  /** De opslag: één object per pad; een tweede upload zonder overschrijven faalt. Geeft het objectnummer terug. */
  const upload = async (path: string, size = 10) => String((await root(`INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('tikklok-documents','${path}','{"size":${size}}') RETURNING id`))[0]!["id"]);
  const kinds = async (path: string) => (await root(`SELECT kind FROM public.tk_import_files WHERE storage_path='${path}' ORDER BY created_at, id`)).map((r) => r["kind"]);

  it("alleen een document uit een recente, gecontroleerde export, voor een medewerker van dit bedrijf", async () => {
    run = (await record(H("f"), sourceHash, 0, 1, 0, finalProof({ kind: "rehearsal" }), { documents })).run;
    legacyRun = (await record(H("f"), sourceHash, 0, 1, 0, LEGACY, { documents })).run;
    await expect(reserve(DOC, PATH, H("9"))).rejects.toThrow(/TKI_FILE_NOT_IN_EXPORT/);
    await expect(reserve(DOC, PATH, SHA, 11)).rejects.toThrow(/TKI_FILE_NOT_IN_EXPORT/);
    await expect(reserve(DOC, "employee-docs/01/ander.pdf")).rejects.toThrow(/TKI_FILE_NOT_IN_EXPORT/);
    await expect(reserve(DOC, PATH, SHA, 10, legacyRun)).rejects.toThrow(/TKI_FILE_NOT_IN_EXPORT/);
    await expect(reserve(uuid(6102), "employee-docs/08/ander-bedrijf.pdf", H("2"))).rejects.toThrow(/TKI_FILE_EMPLOYEE/);
    await expect(reserve(DOC, PATH, SHA, 10, run, EMPLOYEE)).rejects.toThrow(/Alleen de beheerder/);
    await expect(reserve(DOC, PATH, SHA, 10, run, OTHER_ADMIN)).rejects.toThrow(/Alleen de beheerder/);
    expect(await count("tk_import_files")).toBe(0);
  }, TIMEOUT);

  it("een reservatie is nog geen eigendom; pas het eigen object na een geslaagde upload telt", async () => {
    const r = await reserve();
    expect(await kinds(PATH)).toEqual(["reserved"]);
    await expect(reserve()).rejects.toThrow(/TKI_FILE_BUSY/); // tweede gelijktijdige poging
    await expect(settle(r, uuid(1))).rejects.toThrow(/TKI_FILE_LOST/); // er staat nog niets
    const object = await upload(PATH);
    await expect(settle(r, uuid(1))).rejects.toThrow(/TKI_FILE_LOST/); // ander objectnummer
    expect(await settle(r, object)).toEqual({ staged: true });
    await expect(settle(r, object)).rejects.toThrow(/TKI_FILE_LOST/); // één keer
    expect(await kinds(PATH)).toEqual(["reserved", "staged"]);
    await expect(reserve()).rejects.toThrow(/TKI_FILE_EXISTS/);
    await expect(root("UPDATE public.tk_import_files SET sha256 = sha256")).rejects.toThrow(/Historiek/);
  }, TIMEOUT);

  it("verloren race: iemand anders zette zijn bestand op het pad, dus wij leggen niets vast en niets wordt verwijderd", async () => {
    const path = "employee-docs/02/race.pdf";
    const ours = await reserve(uuid(6103), path, H("3"));
    const foreign = await upload(path); // de ander was eerst
    await expect(upload(path)).rejects.toThrow(/duplicate key/); // onze upload faalt
    expect(await settle(ours, null)).toEqual({ staged: false });
    expect(await kinds(path)).toEqual(["reserved", "failed"]);
    await expect(settle(ours, foreign)).rejects.toThrow(/TKI_FILE_LOST/); // ook achteraf niet te claimen
    expect(await root(`SELECT id FROM storage.objects WHERE name='${path}'`)).toEqual([{ id: foreign }]);
    // Verwijderen via de overdracht bestaat niet.
    expect(await root("SELECT 1 FROM pg_proc WHERE proname = 'tk_import_file_removed'")).toEqual([]);
  }, TIMEOUT);

  it("een verlaten reservatie blokkeert niet eeuwig, maar geeft de oude poging nooit meer recht op het object", async () => {
    const path = "employee-docs/02/race.pdf";
    await root(`DELETE FROM storage.objects WHERE name='${path}'`);
    const first = await reserve(uuid(6103), path, H("3"));
    await db.exec("RESET ROLE; ALTER TABLE public.tk_import_files DISABLE TRIGGER USER"); // tijd vooruitspoelen in de test
    await root(`UPDATE public.tk_import_files SET created_at = created_at - interval '16 minutes' WHERE id='${first}'`);
    await db.exec("RESET ROLE; ALTER TABLE public.tk_import_files ENABLE TRIGGER USER");
    const second = await reserve(uuid(6103), path, H("3"));
    const object = await upload(path);
    await expect(settle(first, object)).rejects.toThrow(/TKI_FILE_LOST/);
    expect(await settle(second, object)).toEqual({ staged: true });
  }, TIMEOUT);
});

describe("beoordeelde verschillen", () => {
  const before = { street: "Werkbonnenstraat 1", phone: "011 00 00 00" };
  const reconcile = async (category: string, changes: unknown[], p: string) => { await asServer(); return call<{ run: string; written: number }>("SELECT public.tk_import_reconcile($1::uuid,$2,$3::jsonb,$4,$5) AS r", [ADMIN, category, JSON.stringify(changes), sourceHash, p]); };
  const profile = async () => (await root(`SELECT street_address, phone, updated_at::text AS at FROM public.tk_employee_profiles WHERE employee_id='${emp(1)}'`))[0];
  it("past alleen de gekozen velden aan, bewaart de beginstand en draait exact terug", async () => {
    await root(`INSERT INTO public.tk_employee_profiles(employee_id,street_address,phone,weekly_hours,updated_at,tenant_id) VALUES('${emp(1)}','${before.street}','${before.phone}',38,'2026-11-01T08:00:00Z','${HOME}')`);
    const original = await profile();
    await dryRun(H("1"));
    const change = [{ key: emp(1), set: { street_address: "Bronstraat 9", updated_at: "2026-12-01T08:00:00+00:00" } }];
    const done = await reconcile("tk_employee_profiles", change, H("1"));
    expect(done.written).toBe(1);
    expect(await profile()).toMatchObject({ street_address: "Bronstraat 9", phone: before.phone, at: expect.stringContaining("2026-12-01") });
    await expect(reconcile("tk_employee_profiles", change, H("1"))).rejects.toThrow(/TKI_TARGET_CHANGED/); // elke stap vraagt een nieuwe proefrun
    expect(await rollback(done.run)).toMatchObject({ deleted: 1 });
    expect(await profile()).toEqual(original);
  }, TIMEOUT);
  it("weigert vaste velden, ondertekende contracten, betaalde lonen en overlappende tijden", async () => {
    await root(`INSERT INTO public.tk_employment_contracts(id,employee_id,contract_type,job_title,body,employee_signed_at,tenant_id) VALUES('${uuid(4001)}','${emp(1)}','onbepaald','Chauffeur','ondertekende tekst',now(),'${HOME}')`);
    await dryRun(H("2"));
    await expect(reconcile("tk_employee_profiles", [{ key: emp(1), set: { tenant_id: OTHER } }], H("2"))).rejects.toThrow(/TKI_COLUMN/);
    await expect(reconcile("tk_employee_profiles", [{ key: emp(1), set: { onbekend: 1 } }], H("2"))).rejects.toThrow(/TKI_COLUMN/);
    await expect(reconcile("tk_employees", [{ key: emp(1), set: { user_id: ADMIN } }], H("2"))).rejects.toThrow(/TKI_COLUMN/);
    await expect(reconcile("tk_employment_contracts", [{ key: uuid(4001), set: { body: "andere tekst" } }], H("2"))).rejects.toThrow(/TKI_SIGNED/);
    await expect(reconcile("tk_payroll_runs", [{ key: uuid(7001), set: { status: "draft" } }], H("2"))).rejects.toThrow(/TKI_PAID/);
    // In de echte gegevens is "betaald" een datum; status is daar het statuut van de medewerker.
    await root(`UPDATE public.tk_payroll_runs SET status='employee', paid_at='2026-12-05T08:00:00Z' WHERE id='${uuid(7001)}'`);
    await dryRun(H("2"));
    await expect(reconcile("tk_payroll_runs", [{ key: uuid(7001), set: { net: 1 } }], H("2"))).rejects.toThrow(/TKI_PAID/);
    const own = (f.target["tk_time_entries"] ?? []).filter((r) => r["employee_id"] === emp(1));
    // Uren corrigeren vraagt een geldig eindbewijs; een oefenbestand of onvolledige export telt niet.
    await expect(reconcile("tk_time_entries", [{ key: own[0]!["id"], set: { clock_out: own[1]!["clock_out"] } }], H("2"))).rejects.toThrow(/TKI_PROOF_REQUIRED/);
    await asServer();
    const hash = (await call<Record<string, { hash: string }>>("SELECT public.tk_import_entry_hashes($1::uuid,$2::uuid[]) AS r", [ADMIN, [own[0]!["id"]]]))[String(own[0]!["id"])]!.hash;
    for (const [clock_out, proof, why] of [[own[1]!["clock_out"], finalProof({ complete: false }), /TKI_PROOF_REQUIRED/], [own[1]!["clock_out"], finalProof(), /TKI_OVERLAP/], [null, finalProof(), /TKI_OPEN/], [new Date().toISOString(), finalProof(), /TKI_NOT_HISTORICAL/]] as const) {
      const changes = [{ key: own[0]!["id"], hash, set: { clock_out } }];
      await record(H("2"), sourceHash, 0, 1, 0, proof, { clockUpdates: changes });
      await expect(reconcile("tk_time_entries", changes, H("2"))).rejects.toThrow(why);
    }
    await expect(reconcile("tk_approved_devices", [{ key: uuid(1), set: { value: "x" } }], H("2"))).rejects.toThrow(/TKI_CATEGORY/);
    expect((await root("SELECT count(*) AS n FROM public.tk_import_runs WHERE kind='reconcile'"))[0]?.["n"]).toBe(1);
  }, TIMEOUT);
});

describe("één schrijvende klok", () => {
  const WORDS = "OUDE TIKKLOK GESTOPT", DOC_PATH = "a/ok.pdf", DOC_SHA = H("5");
  const FILES = [{ path: DOC_PATH, sha256: DOC_SHA, size: 10 }];
  const writer = async () => String((await root(`SELECT clock_writer FROM public.tk_clock_settings WHERE tenant_id='${HOME}'`))[0]?.["clock_writer"] ?? "standalone");
  let proofRun = "";
  const clean = async (proof: Proof, held = 0, summary: unknown = { files: FILES }) => { const done = await record(H("d"), sourceHash, 0, 0, held, proof, summary); proofRun = done.run; return done; };
  const activate = async (change: { run?: string; fingerprint?: string; files?: unknown; words?: string; actor?: string } = {}) => {
    const fingerprint = change.fingerprint ?? await currentPrint();
    await asServer();
    return call<{ already: boolean; run?: string }>("SELECT public.tk_cutover_activate($1::uuid,$2::uuid,$3,$4::jsonb,$5) AS r", [change.actor ?? ADMIN, change.run ?? proofRun, fingerprint, JSON.stringify(change.files ?? FILES), change.words ?? WORDS]);
  };
  const refused = async (proof: Proof) => {
    expect(await clean(proof)).toMatchObject({ proof_final: false });
    expect(await preflight()).toMatchObject({ ready: false });
    await expect(activate()).rejects.toThrow(/TKC_(PREFLIGHT|SOURCE_STALE)/);
  };
  /** Het bewijs staat vast en is groen; daarna verandert er iets: overschakelen moet weigeren. */
  const staleAfter = async (change: () => Promise<unknown>) => {
    await clean(finalProof());
    expect(await preflight()).toMatchObject({ ready: true });
    const seen = await currentPrint();
    await change();
    expect(await preflight()).toMatchObject({ ready: false, dry_run: { current: false, clean: true, frozen: true } });
    await expect(activate()).rejects.toThrow(/TKC_TARGET_CHANGED/);
    await expect(activate({ fingerprint: seen })).rejects.toThrow(/TKC_TARGET_CHANGED/);
    expect(await writer()).toBe("standalone");
  };

  it("zolang de oude tikklok de klok is, komt hier geen registratie bij; alleen een open registratie afsluiten kan", async () => {
    await root(`INSERT INTO public.tk_employee_clock_access SELECT id FROM public.tk_employees WHERE tenant_id='${HOME}'`);
    await root(`INSERT INTO public.tk_employee_documents(id,employee_id,title,document_type,file_name,mime_type,storage_path,file_size,tenant_id) VALUES('${uuid(6001)}','${emp(1)}','Attest','other','attest.pdf','application/pdf','${DOC_PATH}',10,'${HOME}')`);
    const id = String(f.target["tk_time_entries"]![0]!["id"]);
    await root(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,tenant_id) VALUES('${uuid(9500)}','${emp(3)}', now() - interval '1 hour','${HOME}')`);
    await asServer();
    await expect(db.exec(`INSERT INTO public.tk_time_entries(employee_id,clock_in,tenant_id) VALUES('${emp(4)}', now(),'${HOME}')`)).rejects.toThrow(/permission denied|TK_WRITER_STANDALONE/);
    await db.exec("RESET ROLE; SELECT set_config('tk_import.writing','',false)");
    await expect(db.exec(`INSERT INTO public.tk_time_entries(employee_id,clock_in,tenant_id) VALUES('${emp(4)}', now(),'${HOME}')`)).rejects.toThrow(/TK_WRITER_STANDALONE/);
    await expect(db.exec(`UPDATE public.tk_time_entries SET clock_in = clock_in - interval '1 minute' WHERE id='${id}'`)).rejects.toThrow(/TK_WRITER_STANDALONE/);
    await expect(db.exec(`UPDATE public.tk_time_entries SET clock_out = clock_out + interval '1 minute' WHERE id='${id}'`)).rejects.toThrow(/TK_WRITER_STANDALONE/);
    await expect(db.exec(`DELETE FROM public.tk_time_entries WHERE id='${id}'`)).rejects.toThrow(/TK_WRITER_STANDALONE/);
    await db.exec(`UPDATE public.tk_time_entries SET clock_out = now() WHERE id='${uuid(9500)}'`);
    await root(`DELETE FROM public.tk_time_entries WHERE id='${uuid(9500)}'`);
  }, TIMEOUT);

  it("een oefening of een ingetypt stilzettijdstip is nooit een bewijs, en rechtstreeks overschakelen kan niet meer", async () => {
    await refused({ ...finalProof(), format: "legacy" });
    expect((await root("SELECT source_frozen_at, source_manifest_hash, source_confirmed FROM public.tk_import_runs ORDER BY created_at DESC LIMIT 1"))[0]).toEqual({ source_frozen_at: null, source_manifest_hash: null, source_confirmed: false });
    await refused(LEGACY);
    await expect(clean({ format: "iets-anders" })).rejects.toThrow(/TKI_FORMAT/);
    await expect(clean(finalProof({ manifest_hash: "kort" }))).rejects.toThrow(/TKI_HASH/);
    await clean(finalProof());
    await asUser();
    await expect(db.exec(`SELECT public.tk_set_clock_writer('integrated','${WORDS}')`)).rejects.toThrow(/TKC_USE_CUTOVER/);
    await expect(activate({ words: "ja" })).rejects.toThrow(/TKC_CONFIRM_REQUIRED/);
    for (const actor of [EMPLOYEE, OTHER_ADMIN]) await expect(activate({ actor })).rejects.toThrow(/Alleen de beheerder/);
  }, TIMEOUT);

  it.each<[string, Proof]>([
    ["concept", { kind: "draft" }],
    ["oefenexport", { kind: "rehearsal" }],
    ["onvolledig", { complete: false }],
    ["open punten in de bron", { source_blockers: 1 }],
    ["ontbrekende bestanden", { missing_files: 1 }],
    ["gegevens van twee bedrijven", { integrity_blockers: 2 }],
    ["versie onbekend", { source_commit: "unknown" }],
    ["versie van nullen", { source_commit: "0".repeat(40) }],
    ["geen stilzettijdstip", { frozen_at: null }],
    ["export vóór het stilzetten", { exported_at: ago(30), frozen_at: ago(15) }],
    ["export in de toekomst", { exported_at: new Date(Date.now() + 3_600_000).toISOString() }],
    ["verouderde export", { exported_at: ago(13 * 60), frozen_at: ago(14 * 60) }],
    ["bron niet bevestigd door de beheerder", { source_confirmed: false }],
  ])("overschakelen geweigerd: %s", async (_name, change) => {
    await refused(finalProof(change));
    expect(await writer()).toBe("standalone");
  }, TIMEOUT);

  it("een vergelijking die tijdens het lezen verouderde, wordt niet eens vastgelegd", async () => {
    const seen = await currentPrint();
    await root(`UPDATE public.tk_employee_profiles SET phone = '011 11 11 11' WHERE employee_id='${emp(1)}'`);
    await expect(record(H("d"), sourceHash, 0, 0, 0, finalProof(), { files: FILES }, ADMIN, seen)).rejects.toThrow(/TKI_TARGET_CHANGED/);
  }, TIMEOUT);

  it.each<[string, () => Promise<unknown>]>([
    ["een personeelsfiche wijzigt", () => root(`UPDATE public.tk_employee_profiles SET phone = '011 22 22 22' WHERE employee_id='${emp(1)}'`)],
    ["een klokregistratie wijzigt", () => root(`UPDATE public.tk_time_entries SET clock_out = clock_out - interval '1 minute' WHERE id='${String(f.target["tk_time_entries"]![5]!["id"])}'`)],
    ["looninstellingen wijzigen", () => root(`INSERT INTO public.tk_payroll_settings(employee_rsz_pct,tenant_id) VALUES(0.1307,'${HOME}')`)],
    ["een contract komt erbij", () => root(`INSERT INTO public.tk_employment_contracts(id,employee_id,contract_type,job_title,body,tenant_id) VALUES('${uuid(4002)}','${emp(2)}','onbepaald','Hulp','','${HOME}')`)],
    ["een bestand wordt vervangen door een even groot bestand", () => root(`UPDATE storage.objects SET version = gen_random_uuid()::text WHERE name='${DOC_PATH}' AND bucket_id='tikklok-documents'`)],
    ["een bestand komt erbij", () => root("INSERT INTO storage.objects(bucket_id,name,metadata) VALUES('tikklok-documents','a/nieuw.pdf','{\"size\":3}')")],
  ])("het eindbewijs vervalt zodra %s", async (_name, change) => { await staleAfter(change); }, TIMEOUT);

  it("het eindbewijs vervalt na een overname, en blijft vervallen na het terugdraaien ervan", async () => {
    const note = { id: uuid(5002), employee_id: emp(1), week_start: "2026-06-08", note: "verzonnen", created_at: "2026-06-08T08:00:00Z" };
    await clean(finalProof());
    expect(await preflight()).toMatchObject({ ready: true });
    const applied = await apply("tk_overtime_week_notes", [note], H("d"));
    expect(await preflight()).toMatchObject({ ready: false, dry_run: { current: false } });
    await expect(activate()).rejects.toThrow(/TKC_TARGET_CHANGED/);
    await rollback(applied.run);
    expect(await count("tk_overtime_week_notes")).toBe(0); // de gegevens zijn weer gelijk, het bewijs telt toch niet meer
    await expect(activate()).rejects.toThrow(/TKC_TARGET_CHANGED/);
  }, TIMEOUT);

  it("de ouderdom van de export telt op het moment van overschakelen, niet alleen bij het vastleggen", async () => {
    await clean(finalProof({ exported_at: ago(11 * 60 + 59), frozen_at: ago(12 * 60 + 30) }));
    expect(await preflight()).toMatchObject({ ready: true, dry_run: { source_fresh: true } });
    await db.exec("RESET ROLE; ALTER TABLE public.tk_import_runs DISABLE TRIGGER USER"); // twee minuten later
    await root(`UPDATE public.tk_import_runs SET source_exported_at = source_exported_at - interval '2 minutes' WHERE id='${proofRun}'`);
    await db.exec("RESET ROLE; ALTER TABLE public.tk_import_runs ENABLE TRIGGER USER");
    expect(await preflight()).toMatchObject({ ready: false, dry_run: { source_fresh: false, fresh: true, current: true, frozen: true } });
    await expect(activate()).rejects.toThrow(/TKC_SOURCE_STALE/);
  }, TIMEOUT);

  it("elk document moet op dat moment opnieuw exact kloppen", async () => {
    await clean(finalProof());
    await expect(activate({ files: [] })).rejects.toThrow(/TKC_FILES_CHANGED/);
    await expect(activate({ files: [{ ...FILES[0], sha256: H("6") }] })).rejects.toThrow(/TKC_FILES_CHANGED/);
    await expect(activate({ files: [...FILES, { path: "a/nieuw.pdf", sha256: H("7"), size: 3 }] })).rejects.toThrow(/TKC_FILES_CHANGED/);
    await clean(finalProof(), 0, { files: [] }); // bewijs zonder het document dat hier staat
    await expect(activate({ files: [] })).rejects.toThrow(/TKC_FILES_CHANGED/);
  }, TIMEOUT);

  it("geen overschakeling met iets tegengehouden, open, overlappend of van een ander bedrijf", async () => {
    expect(await clean(finalProof(), 1)).toMatchObject({ proof_final: true });
    await expect(activate()).rejects.toThrow(/TKC_PREFLIGHT/);
    const blocked = async (sql: string, undo: string, seen: Record<string, unknown>) => {
      await root(sql);
      await clean(finalProof()); // ook een vers bewijs helpt niet
      expect(await preflight()).toMatchObject({ ready: false, ...seen });
      await expect(activate()).rejects.toThrow(/TKC_PREFLIGHT/);
      await root(undo);
    };
    const gone = `DELETE FROM public.tk_time_entries WHERE id='${uuid(9500)}'`, e = f.target["tk_time_entries"]![0]!;
    await blocked(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,tenant_id) VALUES('${uuid(9500)}','${emp(3)}', now() - interval '1 hour','${HOME}')`, gone, { open_shifts: 1 });
    await blocked(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,clock_out,tenant_id) VALUES('${uuid(9500)}','${String(e["employee_id"])}','${String(e["clock_in"])}','${String(e["clock_out"])}','${HOME}')`, gone, { overlaps: 1 });
    await blocked(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,clock_out,tenant_id) VALUES('${uuid(9500)}','${emp(8)}','2026-01-01T08:00:00Z','2026-01-01T09:00:00Z','${HOME}')`, gone, { foreign_rows: 1 });
    await blocked(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,clock_out,tenant_id) VALUES('${uuid(9500)}','${emp(3)}','2026-01-01T08:00:00Z','2026-01-01T09:00:00Z',NULL)`, gone, { foreign_rows: 1 });
  }, TIMEOUT);

  it("met alles groen: één keer overschakelen, vastgelegd in het logboek met het bewijs", async () => {
    const old = (await clean(finalProof())).run;
    await clean(finalProof());
    await expect(activate({ run: old })).rejects.toThrow(/TKC_PROOF_REPLACED/);
    const ready = await preflight();
    expect(ready).toMatchObject({ ready: true, open_shifts: 0, overlaps: 0, foreign_rows: 0, undecided: 0, allowed: 5 });
    expect(ready["dry_run"]).toMatchObject({ frozen: true, clean: true, fresh: true, source_fresh: true, current: true, source_format: EXPORT_FORMAT, source_kind: "final", source_commit: REAL_COMMIT, source_confirmed: true });
    const done = await activate();
    expect(done).toMatchObject({ already: false });
    expect(await writer()).toBe("integrated");
    expect((await root(`SELECT kind, of_run, actor FROM public.tk_import_runs WHERE id='${done.run}'`))[0]).toEqual({ kind: "activate", of_run: proofRun, actor: ADMIN });
    expect(await activate()).toEqual({ already: true });
  }, TIMEOUT);

  it("daarna mag er hier geklokt worden en kan er geen registratie meer overgenomen worden; terug kan altijd, maar vraagt dan een nieuw bewijs", async () => {
    await db.exec("RESET ROLE; SELECT set_config('tk_import.writing','',false)");
    await db.exec(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,clock_out,tenant_id) VALUES('${uuid(9700)}','${emp(5)}','2026-12-31T22:55:00Z','2026-12-31T23:20:00Z','${HOME}')`);
    await dryRun(H("e"), sourceHash);
    await expect(apply("tk_time_entries", [{ id: uuid(9600), employee_id: emp(4), clock_in: "2027-01-02T07:00:00Z", clock_out: "2027-01-02T08:00:00Z" }], H("e"))).rejects.toThrow(/TKI_WRITER/);
    const run = (await state()).find((r) => r.kind === "apply" && r.category === "tk_time_entries" && !r.rolled_back)!;
    await expect(rollback(run.id)).rejects.toThrow(/TKI_WRITER/);
    await clean(finalProof());
    await asUser();
    await db.exec("SELECT public.tk_set_clock_writer('standalone','')");
    expect(await writer()).toBe("standalone");
    await db.exec("RESET ROLE; SELECT set_config('tk_import.writing','',false)");
    await expect(db.exec(`INSERT INTO public.tk_time_entries(employee_id,clock_in,tenant_id) VALUES('${emp(4)}', now(),'${HOME}')`)).rejects.toThrow(/TK_WRITER_STANDALONE/);
    expect((await root("SELECT action FROM public.tk_clock_access_events ORDER BY action")).map((r) => r["action"])).toEqual(["writer_integrated", "writer_standalone"]);
  }, TIMEOUT);
});
