import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import m1 from "../../drizzle/migrations/0267_tikklok_cutover_import_audit_and_gate.sql?raw";
import m2 from "../../drizzle/migrations/0268_tikklok_cutover_final_proof_and_file_staging.sql?raw";
import m3 from "../../drizzle/migrations/0269_tikklok_cutover_target_columns.sql?raw";
import m4 from "../../drizzle/migrations/0270_tikklok_cutover_bound_proof_and_review.sql?raw";
import m5 from "../../drizzle/migrations/0280_tikklok_cutover_clock_exclusion_and_authors.sql?raw";
import m6 from "../../drizzle/migrations/0281_tikklok_cutover_correction_proof_and_paid_payroll.sql?raw";
import tables from "./fixtures/tikklok-tables.sql?raw";
import { applyCategory, buildCutover, excludeEntries, reconcileCategory, recordDryRun, verifiedAdmins, type CutoverDb } from "@/lib/tikklok/cutover.server";
import { EXCLUDE_WORDS, type ReviewInput } from "@/lib/tikklok/cutover-plan";
import type { Row } from "@/lib/tikklok/reconcile";
import { savePayrollRuns } from "@/lib/tikklok/payroll-save.server";
import { reseal, singleCompanyEnvelope, type Envelope } from "./cutover-fixture";

// De echte servercode op een losse testdatabank met twee bedrijven. Alle personen, uren en adressen zijn verzonnen.
const HOME = "00000000-0000-4000-8000-000000000101", OTHER = "00000000-0000-4000-8000-000000000102";
const ADMIN = "00000000-0000-4000-8000-0000000000a0", SECOND = "00000000-0000-4000-8000-0000000000a3", UNCONFIRMED = "00000000-0000-4000-8000-0000000000a4";
const OTHER_ADMIN = "00000000-0000-4000-8000-0000000000a1", TECH = "00000000-0000-4000-8000-0000000000a2";
const [OLD1, OLD2] = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
const E1 = "01000000-0000-4000-8000-000000000001", E2 = "01000000-0000-4000-8000-000000000002", FOREIGN = "01000000-0000-4000-8000-000000000008";
const WRONG1 = "90000000-0000-4000-8000-000000000001", WRONG2 = "90000000-0000-4000-8000-000000000002", KEEP = "90000000-0000-4000-8000-000000000003", LINKED = "90000000-0000-4000-8000-000000000004", FOREIGN_ROW = "90000000-0000-4000-8000-000000000008";
const SHARED = "20000000-0000-4000-8000-000000000001", PAID = "19000000-0000-4000-8000-0000000000f1";
const TIMEOUT = 60_000, REASON = "Vergeten uit te tikken, dubbel geregistreerd";
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
let pg: PGlite, env: Envelope;

const root = async (sql: string) => { await pg.exec("RESET ROLE; SELECT set_config('tk_import.writing','on',false)"); const rows = (await pg.query<Row>(sql)).rows; await pg.exec("SELECT set_config('tk_import.writing','',false)"); return rows; };
/** De databank zoals de server ze ziet: dezelfde aanroepen als in de app, echt uitgevoerd op de testdatabank. */
const server = (tenant = HOME): CutoverDb => ({
  from: (table: string) => {
    const where = [`tenant_id='${tenant}'`]; let cols = "*", order: string[] = [];
    const run = async (tail = "") => { await pg.exec("RESET ROLE"); return { data: (await pg.query<{ j: Row }>(`SELECT to_jsonb(x) AS j FROM (SELECT ${cols} FROM public.${table} WHERE ${where.join(" AND ")} ${order.length ? `ORDER BY ${order.join(",")}` : ""} ${tail}) x`)).rows.map((r) => r.j), error: null }; };
    const q = { select: (c: string) => { cols = c; return q; }, order: (c: string) => { order = [...order, c]; return q; }, range: (a: number, b: number) => run(`LIMIT ${b - a + 1} OFFSET ${a}`), eq: (c: string, v: string) => { where.push(`${c}='${v}'`); return q; }, limit: (n: number) => { order = order.map((c) => `${c} DESC`); return run(`LIMIT ${n}`); } };
    return q;
  },
  rpc: async (fn, args = {}) => {
    await pg.exec("RESET ROLE; SELECT set_config('tk_import.writing','',false); SET ROLE service_role");
    const names = Object.keys(args), values = Object.values(args).map((v) => (Array.isArray(v) && fn === "tk_import_entry_hashes" ? `{${v.join(",")}}` : v !== null && typeof v === "object" ? JSON.stringify(v) : v));
    try { return { data: (await pg.query<{ r: unknown }>(`SELECT public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(",")}) AS r`, values)).rows[0]?.r, error: null }; }
    catch (e) { return { data: null, error: { message: e instanceof Error ? e.message : String(e), code: (e as { code?: string }).code ?? null } }; }
    finally { await pg.exec("RESET ROLE"); }
  },
  storage: { from: () => ({ list: async () => ({ data: [], error: null }), download: async () => ({ data: null, error: null }), upload: async () => ({ error: null }) }) },
});
const base = (change: Partial<ReviewInput> = {}): ReviewInput => ({ reviews: [], users: { [OLD1]: null, [OLD2]: null }, targetOnly: [], clockReview: null, exclusions: [], authors: {}, ...change });
const build = (input: ReviewInput, actor = ADMIN) => buildCutover(server(), actor, env, input, { sourceConfirmed: true });
/** Bevestigt alles wat ook op het scherm bevestigd moet worden, zoals de beheerder doet. */
async function confirmed(change: Partial<ReviewInput>): Promise<ReviewInput> {
  let input = base(change);
  const first = await build(input);
  input = { ...input, targetOnly: first.plan.targetOnly.map((t) => `${t.table}:${t.count}@${first.digests.targetOnly[t.table]}`) };
  return { ...input, clockReview: (await build(input)).digests.clockReview };
}
const hashOf = async (id: string) => String((await build(base())).clockHashes[id]?.hash);
const pick = async (ids: string[], reason = REASON) => Promise.all(ids.map(async (id) => ({ id, hash: await hashOf(id), reason })));
const dry = async (input: ReviewInput) => { const built = await build(input); return { built, done: await recordDryRun(server(), ADMIN, built) }; };
const exclude = async (input: ReviewInput, planHash: string, words = EXCLUDE_WORDS, actor = ADMIN) => excludeEntries(server(), actor, await build(input, actor), planHash, words);
const ids = async () => (await root("SELECT id FROM public.tk_time_entries ORDER BY id")).map((r) => String(r["id"]));
const rollback = async (run: string) => { await pg.exec(`RESET ROLE; SELECT set_config('test.uid','${ADMIN}',false), set_config('test.tenant','${HOME}',false), set_config('tk_import.writing','',false); SET ROLE authenticated`); try { return (await pg.query<{ r: Row }>("SELECT public.tk_import_rollback($1::uuid,'OVERNAME TERUGDRAAIEN') AS r", [run])).rows[0]!.r; } finally { await pg.exec("RESET ROLE"); } };
const whole = async (id: string) => (await root(`SELECT to_jsonb(x) AS j FROM public.tk_time_entries x WHERE id='${id}'`))[0]?.["j"];
const paid = async () => (await root("SELECT to_jsonb(x) AS j FROM public.tk_payroll_runs x ORDER BY id")).map((r) => r["j"]);

beforeEach(async () => {
  await pg?.close();
  env = await singleCompanyEnvelope((e) => {
    e.meta["exported_at"] = ago(20); e.meta["frozen_at"] = ago(40);
    e.tables["employee_documents"] = []; e.files = [];
  });
  pg = new PGlite();
  await pg.exec(`SET timezone='UTC'; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; CREATE SCHEMA storage;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
    INSERT INTO auth.users VALUES ('${ADMIN}','beheer@example.com',now()),('${SECOND}','Tweede@example.com',now()),('${UNCONFIRMED}','nieuw@example.com',NULL),('${OTHER_ADMIN}','ander@example.com',now()),('${TECH}','ploeg@example.com',now());
    CREATE TABLE public.platform_admins(user_id uuid PRIMARY KEY, company_login boolean NOT NULL DEFAULT false);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid AND r='admin' $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.home_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.tenant_id := coalesce(NEW.tenant_id, public.current_tenant_id()); RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE t uuid; BEGIN EXECUTE format('SELECT tenant_id FROM public.%I WHERE id=$1', TG_ARGV[0]) INTO t USING (to_jsonb(NEW)->>TG_ARGV[1])::uuid; NEW.tenant_id := coalesce(NEW.tenant_id,t); RETURN NEW; END $$;
    CREATE FUNCTION public.tk_clock_events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Historiek kan niet gewijzigd of verwijderd worden' USING ERRCODE='42501'; END $$;
    ${tables}
    ALTER TABLE public.tk_employees ALTER COLUMN pin SET DEFAULT 'x';
    CREATE FUNCTION public.tk_set_hr_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'open');
    CREATE TABLE public.user_roles(user_id uuid, role text, tenant_id uuid);
    INSERT INTO public.tenants VALUES ('${HOME}'),('${OTHER}');
    INSERT INTO public.user_roles VALUES ('${ADMIN}','admin','${HOME}'),('${SECOND}','admin','${HOME}'),('${UNCONFIRMED}','admin','${HOME}'),('${OTHER_ADMIN}','admin','${OTHER}'),('${TECH}','technician','${HOME}');
    CREATE TABLE public.tk_clock_settings(tenant_id uuid PRIMARY KEY, clock_writer text NOT NULL DEFAULT 'standalone', updated_by uuid, updated_at timestamptz);
    CREATE TABLE public.tk_employee_clock_access(employee_id uuid PRIMARY KEY, allowed boolean);
    CREATE TABLE public.tk_clock_access_events(id uuid DEFAULT gen_random_uuid(), action text, actor uuid, detail text, tenant_id uuid);
    CREATE FUNCTION public.tk_clock_allowed(p uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
    CREATE FUNCTION public.tk_set_clock_writer(p_writer text, p_confirmation text) RETURNS void LANGUAGE sql AS $$ SELECT 1 $$;
    CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(), bucket_id text, name text, metadata jsonb, created_at timestamptz DEFAULT now());`);
  for (const m of [m1, m2, m3, m4, m5, m6]) await pg.exec(m);
  const put = async (table: string, rows: Row[], tenant = HOME) => { await root("SELECT 1"); await pg.exec("SELECT set_config('tk_import.writing','on',false)"); for (const r of rows) await pg.query(`INSERT INTO public.${table} SELECT * FROM jsonb_populate_record(NULL::public.${table}, $1::jsonb)`, [JSON.stringify({ pin: "x", ...r, tenant_id: tenant })]); };
  await put("tk_employees", env.tables["employees"]!); await put("tk_employees", [{ ...env.tables["employees"]![0]!, id: FOREIGN, name: "Ander bedrijf" }], OTHER);
  for (const t of ["company_settings", "payroll_settings", "calendar_settings", "time_entries", "time_entry_requests"]) await put(`tk_${t}`, (env.tables[t] ?? []).map((r) => ("reviewed_by" in r ? { ...r, reviewed_by: null } : r)));
  const clock = (id: string, employee_id: string, day: string, hours: number): Row => ({ id, employee_id, clock_in: `${day}T07:00:00+00:00`, clock_out: new Date(Date.parse(`${day}T07:00:00Z`) + hours * 3_600_000).toISOString(), created_at: `${day}T07:00:01.123456+00:00` });
  await put("tk_time_entries", [clock(WRONG1, E1, "2026-10-05", 62), clock(WRONG2, E2, "2026-11-10", 40), clock(KEEP, E2, "2026-09-01", 2), clock(LINKED, E1, "2026-08-03", 30)]);
  await put("tk_time_entries", [clock(FOREIGN_ROW, FOREIGN, "2026-10-05", 50)], OTHER);
  await put("tk_time_entry_requests", [{ ...env.tables["time_entry_requests"]![0]!, id: "21000000-0000-4000-8000-0000000000f1", status: "approved", approved_entry_id: LINKED }]);
  await put("tk_payroll_runs", [{ ...env.tables["payroll_runs"]![0]!, id: PAID, period_month: "2026-10-01", paid_at: "2026-11-05T08:00:00+00:00" }]);
  await root("SELECT 1"); // de klokbewaking staat weer aan
}, TIMEOUT);
afterAll(async () => { await pg?.close(); });

describe("een foutieve registratie die alleen hier staat uitsluiten", () => {
  it("verplaatst alleen de twee gekozen rijen volledig naar het logboek; betaald loon en de rest blijven gelijk", async () => {
    const before = [await whole(WRONG1), await whole(WRONG2)], wages = await paid(), all = await ids();
    const input = await confirmed({ exclusions: await pick([WRONG1, WRONG2]) });
    const { built, done } = await dry(input);
    expect(done.report.blockers).toEqual([]);
    expect(done.proof.final).toBe(true);
    expect(done.clockHashes[WRONG1]?.paid).toBe(true);
    expect(done.clockHashes[WRONG2]?.paid).toBe(false);
    expect(await ids()).toEqual(all); // een proefrun wijzigt niets
    // Zolang er iets uit te sluiten is, gaat niets anders voor.
    await expect(applyCategory(server(), ADMIN, built, built.planHash, "tk_employee_profiles")).rejects.toThrow(/Sluit eerst/);
    await expect(exclude(input, done.planHash, "ja")).rejects.toThrow(/Typ letterlijk/);
    const result = await exclude(input, done.planHash);
    expect(result).toMatchObject({ written: 2, already: false });
    expect(await ids()).toEqual(all.filter((id) => id !== WRONG1 && id !== WRONG2));
    expect(await paid()).toEqual(wages);
    const log = await root(`SELECT row_key, before_values, reason, detail, op FROM public.tk_import_run_rows WHERE run_id='${result.runId}' ORDER BY row_key`);
    expect(log.map((r) => r["before_values"])).toEqual(before);
    expect(log.map((r) => r["reason"])).toEqual([REASON, REASON]);
    expect((log[0]!["detail"] as Row)["paid_payroll"]).toMatchObject([{ id: PAID, period_month: "2026-10-01" }]);
    expect((await root(`SELECT of_run, actor, source_manifest_hash, target_fingerprint FROM public.tk_import_runs WHERE id='${result.runId}'`))[0]).toEqual({ of_run: done.runId, actor: ADMIN, source_manifest_hash: env.meta["canonical_sha256"], target_fingerprint: built.fingerprint });
    await expect(root("UPDATE public.tk_import_run_rows SET reason='andere reden hier'")).rejects.toThrow(/Historiek/);
    // Nog eens uitvoeren kan niet: de rij bestaat niet meer, dus de oude keuze en het oude plan gelden niet.
    await expect(exclude(input, done.planHash)).rejects.toThrow(/nieuwe proefrun/);
    // Terugdraaien zet exact dezelfde rijen terug.
    expect(await rollback(result.runId)).toMatchObject({ deleted: 2 });
    expect([await whole(WRONG1), await whole(WRONG2)]).toEqual(before);
  }, TIMEOUT);

  it("zonder keuze blijft alles zoals het was: de rijen vragen een bevestiging dat ze blijven", async () => {
    const { plan } = await build(base());
    expect(plan.exclusions).toEqual([]);
    expect(plan.targetOnly.find((t) => t.table === "tk_time_entries")).toMatchObject({ count: 4, accepted: false });
    expect(plan.targetOnlyClocks.map((c) => c.id)).not.toContain(FOREIGN_ROW);
    expect((await build(await confirmed({}))).plan.blockers).toEqual([]);
  }, TIMEOUT);

  it.each<[string, (e: Envelope) => void]>([
    ["een voorlopige export", (e) => { e.meta["kind"] = "rehearsal"; }],
    ["een onvolledige export", (e) => { e.meta["complete"] = false; }],
    ["een onbekende versie", (e) => { e.meta["source_commit"] = "unknown"; }],
    ["open punten in de bron", (e) => { e.meta["blockers"] = [{ type: "x" }]; }],
    ["geen stilzettijdstip", (e) => { e.meta["frozen_at"] = null; }],
    ["een verouderde export", (e) => { e.meta["exported_at"] = ago(13 * 60); e.meta["frozen_at"] = ago(14 * 60); }],
  ])("weigert met %s", async (_name, change) => {
    change(env);
    const input = await confirmed({ exclusions: await pick([WRONG1]) });
    const { built, done } = await dry(input);
    expect(done.proof.final).toBe(false);
    expect((await server().rpc("tk_import_exclude", { p_actor: ADMIN, p_rows: built.plan.exclusions, p_source_hash: built.sourceHash, p_plan_hash: built.planHash, p_confirmation: EXCLUDE_WORDS })).error?.message).toMatch(/TKI_PROOF_REQUIRED/);
    await expect(exclude(input, done.planHash)).rejects.toThrow(/geldig eindbewijs/);
    expect(await ids()).toContain(WRONG1);
  }, TIMEOUT);

  it("weigert een gekoppeld correctieverzoek, een open registratie, een bronrij en een rij van een ander bedrijf", async () => {
    const direct = (id: string, hash = "a".repeat(64)) => build(base({ exclusions: [{ id, hash, reason: REASON }] }));
    expect((await build(base({ exclusions: await pick([LINKED]) }))).plan.blockers.join()).toMatch(/correctieverzoek/);
    for (const id of [SHARED, FOREIGN_ROW]) expect((await direct(id)).plan.exclusions).toEqual([]);
    await root(`INSERT INTO public.tk_time_entries(id,employee_id,clock_in,tenant_id) VALUES('90000000-0000-4000-8000-000000000009','${E2}',now()-interval '2 hours','${HOME}')`);
    expect((await build(base({ exclusions: await pick([WRONG2]) }))).plan.blockers.join()).toMatch(/open registratie/);
  }, TIMEOUT);

  it("weigert een gewijzigde rij, een andere stand, een ander plan, een andere beheerder en na de overschakeling", async () => {
    const exclusions = await pick([WRONG1]), input = await confirmed({ exclusions }), { built, done } = await dry(input);
    const call = (rows: unknown = built.plan.exclusions, actor = ADMIN, plan = built.planHash) => server().rpc("tk_import_exclude", { p_actor: actor, p_rows: rows, p_source_hash: built.sourceHash, p_plan_hash: plan, p_confirmation: EXCLUDE_WORDS }).then((r) => r.error?.message ?? "gelukt");
    for (const actor of [OTHER_ADMIN, TECH]) expect(await call(undefined, actor)).toMatch(/Alleen de beheerder/);
    expect(await call(undefined, ADMIN, "b".repeat(64))).toMatch(/TKI_NO_DRY_RUN/);
    expect(await call([{ ...exclusions[0]!, hash: "b".repeat(64) }])).toMatch(/TKI_EXCLUDE_SET/);
    expect(await call([{ ...exclusions[0]!, id: KEEP }])).toMatch(/TKI_EXCLUDE_SET/);
    expect(await call([...exclusions, { id: KEEP, hash: await hashOf(KEEP), reason: REASON }])).toMatch(/TKI_EXCLUDE_SET/);
    await root(`INSERT INTO public.tk_clock_settings VALUES('${HOME}','integrated')`);
    expect(await call()).toMatch(/TKI_WRITER/);
    await root("UPDATE public.tk_clock_settings SET clock_writer='standalone'");
    await root(`UPDATE public.tk_time_entries SET clock_out = clock_out - interval '1 minute' WHERE id='${KEEP}'`); // iets anders veranderde
    expect(await call()).toMatch(/TKI_TARGET_CHANGED/);
    await root(`UPDATE public.tk_time_entries SET clock_out = clock_out - interval '1 minute' WHERE id='${WRONG1}'`); // de gekozen rij zelf
    expect((await build(input)).plan.exclusions).toEqual([]);
    await expect(exclude(input, done.planHash)).rejects.toThrow(/nieuwe proefrun/);
    expect(await ids()).toContain(WRONG1);
    expect((await root("SELECT count(*)::int AS n FROM public.tk_import_runs WHERE kind='exclude'"))[0]).toEqual({ n: 0 });
  }, TIMEOUT);

  it("een aangemelde gebruiker kan het niet rechtstreeks, en de klokbewaking blijft gewoon werken", async () => {
    await pg.exec("RESET ROLE; SET ROLE authenticated");
    for (const sql of [`SELECT public.tk_import_exclude('${ADMIN}','[]'::jsonb,'','','')`, `SELECT public.tk_import_verified_admins('${ADMIN}')`, `SELECT public.tk_import_entry_hashes('${ADMIN}','{}')`, "SELECT * FROM public.tk_import_run_rows"]) await expect(pg.query(sql)).rejects.toThrow(/permission denied/);
    await pg.exec("RESET ROLE");
    await expect(pg.query(`DELETE FROM public.tk_time_entries WHERE id='${WRONG1}'`)).rejects.toThrow(/TK_WRITER_STANDALONE/);
  }, TIMEOUT);
});

describe("een tijdcorrectie uit de bron", () => {
  it("neemt begin en einde samen over, bewaart de volledige vorige rij en haar basis, en laat de koppeling met een verzoek intact", async () => {
    const row = env.tables["time_entries"]!.find((r) => r["id"] === SHARED)!;
    await root(`UPDATE public.tk_time_entries SET clock_in='2026-12-22T08:00:00Z', clock_out='2026-12-23T20:00:00Z' WHERE id='${SHARED}'`);
    await root(`INSERT INTO public.tk_time_entry_requests(id,employee_id,clock_in,clock_out,status,approved_entry_id,tenant_id) VALUES('21000000-0000-4000-8000-0000000000f2','${E1}','2026-12-22T08:00:00Z','2026-12-23T20:00:00Z','approved','${SHARED}','${HOME}')`);
    const old = await whole(SHARED), key = `tk_time_entries:${SHARED}`;
    const choose = async (columns: string[]) => confirmed({ reviews: [{ key, digest: (await build(base())).digests.differing[key]!, columns }] });
    expect((await build(await choose(["clock_out"]))).plan.blockers.join()).toMatch(/begin én einde samen/);
    const input = await choose(["clock_in", "clock_out"]), { done } = await dry(input);
    expect(done.report.blockers).toEqual([]);
    const result = await reconcileCategory(server(), ADMIN, await build(input), done.planHash, "tk_time_entries");
    const now = (await whole(SHARED)) as Row;
    expect([Date.parse(String(now["clock_in"])), Date.parse(String(now["clock_out"]))]).toEqual([Date.parse(String(row["clock_in"])), Date.parse(String(row["clock_out"]))]);
    const log = (await root(`SELECT before_values, detail FROM public.tk_import_run_rows WHERE run_id='${result.runId}'`))[0]!;
    expect(log["before_values"]).toEqual(old);
    expect(log["detail"]).toMatchObject({ approved_by: ADMIN, after: now, linked_requests: ["21000000-0000-4000-8000-0000000000f2"] });
    expect((await root("SELECT approved_entry_id FROM public.tk_time_entry_requests WHERE id='21000000-0000-4000-8000-0000000000f2'"))[0]).toEqual({ approved_entry_id: SHARED });
    await rollback(result.runId);
    expect(await whole(SHARED)).toEqual(old);
  }, TIMEOUT);
});

describe("een tijdcorrectie vraagt hetzelfde bewijs als uitsluiten", () => {
  const KEY = `tk_time_entries:${SHARED}`, PAID_DEC = "19000000-0000-4000-8000-0000000000f2";
  const logged = async () => (await root("SELECT count(*)::int AS n FROM public.tk_import_runs WHERE kind IN ('reconcile','exclude','apply')"))[0]!["n"];
  /** De rij wijkt hier af, in een al betaalde maand. */
  const prepare = async () => {
    await root(`UPDATE public.tk_time_entries SET clock_in='2026-12-22T08:00:00Z', clock_out='2026-12-23T20:00:00Z' WHERE id='${SHARED}'`);
    await root(`INSERT INTO public.tk_payroll_runs SELECT * FROM jsonb_populate_record(NULL::public.tk_payroll_runs, (SELECT to_jsonb(x) || '{"id":"${PAID_DEC}","period_month":"2026-12-01","paid_at":"2026-12-31T08:00:00Z"}' FROM public.tk_payroll_runs x WHERE id='${PAID}'))`);
    return { row: await whole(SHARED), wages: await paid() };
  };
  const choose = async () => confirmed({ reviews: [{ key: KEY, digest: (await build(base())).digests.differing[KEY]!, columns: ["clock_in", "clock_out"] }] });
  const direct = (built: Awaited<ReturnType<typeof build>>, changes: unknown = built.clockUpdates) => server().rpc("tk_import_reconcile", { p_actor: ADMIN, p_category: "tk_time_entries", p_changes: changes, p_source_hash: built.sourceHash, p_plan_hash: built.planHash }).then((r) => r.error?.message ?? "gelukt");
  const later = async (sql: string) => { await pg.exec("RESET ROLE; ALTER TABLE public.tk_import_runs DISABLE TRIGGER USER"); await root(sql); await pg.exec("RESET ROLE; ALTER TABLE public.tk_import_runs ENABLE TRIGGER USER"); };

  it.each<[string, (e: Envelope) => void, boolean]>([
    ["een voorlopige export in hetzelfde formaat", (e) => { e.meta["kind"] = "rehearsal"; }, true],
    ["een onvolledige export", (e) => { e.meta["complete"] = false; }, true],
    ["open punten in de bron", (e) => { e.meta["blockers"] = [{ type: "x" }]; }, true],
    ["geen stilzettijdstip", (e) => { e.meta["frozen_at"] = null; }, true],
    ["een export ouder dan 12 uur", (e) => { e.meta["exported_at"] = ago(13 * 60); e.meta["frozen_at"] = ago(14 * 60); }, true],
    ["een niet bevestigde bron", () => undefined, false],
  ])("weigert met %s, in de server en in de databank; rij en betaald loon blijven gelijk", async (_name, change, sourceConfirmed) => {
    const before = await prepare();
    change(env);
    const input = await choose(), built = await buildCutover(server(), ADMIN, env, input, { sourceConfirmed }), done = await recordDryRun(server(), ADMIN, built);
    expect(done.report.blockers).toEqual([]);
    expect(done.proof.format).toBe("tikklok-cutover-export/1");
    expect(done.proof.final).toBe(false);
    await expect(reconcileCategory(server(), ADMIN, built, done.planHash, "tk_time_entries")).rejects.toThrow(/geldig eindbewijs/);
    expect(await direct(built)).toMatch(/TKI_PROOF_REQUIRED/);
    expect({ row: await whole(SHARED), wages: await paid() }).toEqual(before);
    expect(await logged()).toBe(0);
  }, TIMEOUT);

  it("een bewijs dat intussen verouderde telt niet meer, ook niet voor uitsluiten", async () => {
    const before = await prepare(), input = await choose(), { built, done } = await dry(input);
    expect(done.proof.final).toBe(true);
    for (const [sql, undo] of [
      ["created_at = created_at - interval '6 hours 1 minute'", "created_at = created_at + interval '6 hours 1 minute'"],
      ["source_exported_at = source_exported_at - interval '12 hours', source_frozen_at = source_frozen_at - interval '12 hours'", "source_exported_at = source_exported_at + interval '12 hours', source_frozen_at = source_frozen_at + interval '12 hours'"],
      ["source_confirmed = false", "source_confirmed = true"], ["proof_final = false", "proof_final = true"],
    ] as const) {
      await later(`UPDATE public.tk_import_runs SET ${sql} WHERE id='${done.runId}'`);
      await expect(reconcileCategory(server(), ADMIN, built, done.planHash, "tk_time_entries")).rejects.toThrow(/geldig eindbewijs/);
      expect(await direct(built)).toMatch(/TKI_PROOF_REQUIRED/);
      await later(`UPDATE public.tk_import_runs SET ${undo} WHERE id='${done.runId}'`);
    }
    expect({ row: await whole(SHARED), wages: await paid() }).toEqual(before);
    const gone = await confirmed({ exclusions: await pick([WRONG1]), reviews: input.reviews }), second = await dry(gone);
    await later(`UPDATE public.tk_import_runs SET created_at = created_at - interval '6 hours 1 minute'`);
    await expect(exclude(gone, second.done.planHash)).rejects.toThrow(/geldig eindbewijs/);
    expect((await server().rpc("tk_import_exclude", { p_actor: ADMIN, p_rows: second.built.plan.exclusions, p_source_hash: second.built.sourceHash, p_plan_hash: second.built.planHash, p_confirmation: EXCLUDE_WORDS })).error?.message).toMatch(/TKI_PROOF_REQUIRED/);
    expect(await ids()).toContain(WRONG1);
    expect(await logged()).toBe(0);
  }, TIMEOUT);

  it("aanvaardt alleen exact de rij, de waarden, de bron en de stand uit de proefrun", async () => {
    const before = await prepare(), { built } = await dry(await choose()), [one] = built.clockUpdates;
    expect(one!.hash).toMatch(/^[0-9a-f]{64}$/);
    for (const changes of [[{ ...one, hash: "b".repeat(64) }], [{ key: one!.key, set: one!.set }], [{ ...one, key: KEEP }], [{ ...one, set: { ...one!.set, clock_out: "2026-12-22T09:00:00Z" } }], [one, one]]) expect(await direct(built, changes)).toMatch(/TKI_CORRECTION_SET/);
    expect(await direct({ ...built, sourceHash: "c".repeat(64) })).toMatch(/TKI_NO_DRY_RUN/);
    expect({ row: await whole(SHARED), wages: await paid() }).toEqual(before);
    await root(`UPDATE public.tk_time_entries SET created_at = created_at + interval '1 second' WHERE id='${SHARED}'`);
    expect(await direct(built)).toMatch(/TKI_TARGET_CHANGED/);
    expect(await logged()).toBe(0);
  }, TIMEOUT);

  it("correctie, aanvulling uit de bron en uitsluiting in een betaalde maand laten de betaalde berekening exact staan", async () => {
    await prepare();
    const LATE = "20000000-0000-4000-8000-0000000000f9";
    env.tables["time_entries"]!.push({ id: LATE, employee_id: E1, clock_in: "2026-10-20T07:00:00+00:00", clock_out: "2026-10-20T15:00:00+00:00", created_at: "2026-10-20T07:00:00+00:00" });
    await reseal(env);
    const wages = await paid(), reviews = (await choose()).reviews;
    const first = await confirmed({ reviews, exclusions: await pick([WRONG1]) });
    await exclude(first, (await dry(first)).done.planHash);
    const second = await confirmed({ reviews }), fix = await dry(second);
    await reconcileCategory(server(), ADMIN, fix.built, fix.done.planHash, "tk_time_entries");
    const third = await confirmed({}), add = await dry(third);
    expect(await applyCategory(server(), ADMIN, add.built, add.done.planHash, "tk_time_entries")).toMatchObject({ written: 1 });
    expect(await ids()).toContain(LATE);
    expect(await ids()).not.toContain(WRONG1);
    expect(await paid()).toEqual(wages);
  }, TIMEOUT);

  it("een maand opnieuw berekenen slaat betaalde lonen over, en de databank weigert het ook rechtstreeks", async () => {
    const wages = await paid(), saved: unknown[] = [];
    const db = { from: () => { const q = { select: () => q, eq: () => q, not: async () => ({ data: [{ employee_id: E1 }], error: null }), upsert: async (rows: unknown[]) => { saved.push(...rows); return { error: null }; } }; return q; } };
    expect(await savePayrollRuns(db, "2026-10-01", [{ employee_id: E1 }, { employee_id: E2 }])).toEqual({ calculated: 1, keptPaid: 1 });
    expect(saved).toEqual([{ employee_id: E2 }]);
    await expect(pg.query(`UPDATE public.tk_payroll_runs SET net = net + 1 WHERE id='${PAID}'`)).rejects.toThrow(/TK_PAYROLL_PAID/);
    expect(await paid()).toEqual(wages);
    await pg.query(`UPDATE public.tk_payroll_runs SET paid_at = NULL WHERE id='${PAID}'`); // betaling uitdrukkelijk ongedaan maken
    await pg.query(`UPDATE public.tk_payroll_runs SET net = net + 1 WHERE id='${PAID}'`);
  }, TIMEOUT);
});

describe("auteur uit de oude tikklok", () => {
  it("toont alleen andere beheerders van dit bedrijf met een bevestigd adres", async () => {
    expect((await verifiedAdmins(server(), ADMIN)).map((a) => a.email)).toEqual(["beheer@example.com", "tweede@example.com"]);
  }, TIMEOUT);
  it("aanvaardt alleen de bevestigde beheerder met hetzelfde bevestigde adres, en bewaart het oude nummer per rij", async () => {
    for (const [target, email] of [[SECOND, ""], [SECOND, "iets@example.com"], [UNCONFIRMED, "nieuw@example.com"], [OTHER_ADMIN, "ander@example.com"], [TECH, "ploeg@example.com"]] as const)
      await expect(build(base({ users: { [OLD1]: target, [OLD2]: null }, authors: { [OLD1]: email } }))).rejects.toThrow(/alleen een beheerder van dit bedrijf/);
    await root(`UPDATE public.tk_time_entry_requests SET reviewed_by='${SECOND}' WHERE id='21000000-0000-4000-8000-000000000002'`);
    const input = await confirmed({ users: { [OLD1]: SECOND, [OLD2]: null }, authors: { [OLD1]: "tweede@example.com" } });
    const { built, done } = await dry(input);
    expect(done.report.blockers).toEqual([]);
    const summary = (await root(`SELECT summary FROM public.tk_import_runs WHERE id='${done.runId}'`))[0]!["summary"] as Row;
    expect(summary["authors"]).toContainEqual({ source: OLD1, target: SECOND, basis: "zelfde-email-bevestigd", email: "tweede@example.com" });
    const note = env.tables["employee_notes"]![0]!;
    expect(summary["authorRows"]).toContainEqual({ table: "tk_employee_notes", key: note["id"], column: "created_by", source: OLD1 });
    const result = await applyCategory(server(), ADMIN, built, done.planHash, "tk_employee_notes");
    expect((await root(`SELECT created_by FROM public.tk_employee_notes WHERE id='${note["id"] as string}'`))[0]).toEqual({ created_by: SECOND });
    expect((await root(`SELECT of_run FROM public.tk_import_runs WHERE id='${result.runId}'`))[0]).toEqual({ of_run: done.runId });
    // De databank controleert het zelf opnieuw: een ander nummer meegeven kan niet.
    const forged = await server().rpc("tk_import_record_dry_run", { p_actor: ADMIN, p_source_hash: "a".repeat(64), p_plan_hash: "b".repeat(64), p_to_insert: 0, p_held: 0, p_blockers: 0, p_summary: { authors: [{ source: OLD1, target: OTHER_ADMIN, email: "ander@example.com" }] }, p_proof: { format: "legacy" }, p_target_fingerprint: (await server().rpc("tk_import_target_fingerprint", { p_actor: ADMIN })).data });
    expect(forged.error?.message).toMatch(/TKI_AUTHOR/);
  }, TIMEOUT);
});
