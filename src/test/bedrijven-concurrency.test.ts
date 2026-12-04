import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import migration from "../../drizzle/pending/bedrijven_pilot.sql?raw";
import { bz, bzBackend, bzSeed } from "./bedrijven-db";

// Alleen een uitdrukkelijk opgegeven wegwerpdatabase op een lokale socket. Nooit de beheerde databasegegevens overnemen.
const socket = process.env["BEDRIJVEN_LOCAL_PG_SOCKET"];
const enabled = socket === "/tmp/bedrijven-pg/socket";
const exec = promisify(execFile);
const DB = "bedrijven_fixture";
async function sql(command: string, database = DB) {
  if (!enabled || !socket) throw new Error("Wegwerpdatabase is niet ingeschakeld");
  const { stdout } = await exec("psql", ["-X", "-h", socket, "-p", "55441", "-U", "bz_fixture", "-d", database, "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", command], {
    env: { PATH: process.env["PATH"] ?? "/bin", LANG: "C", HOME: "/tmp" }, timeout: 20_000,
  });
  return stdout.trim();
}
const as = (user: string, command: string) => `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${user}',false); ${command}`;
const slow = (user: string, call: string) => as(user, `BEGIN; SELECT ${call}; SELECT pg_sleep(0.2); COMMIT;`);
const ok = (results: PromiseSettledResult<unknown>[]) => results.filter((r) => r.status === "fulfilled").length;
const errors = (results: PromiseSettledResult<unknown>[]) => results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason)).join(" ");

// Opt-in: de database in het geheugen heeft maar één verbinding en kan dus geen wachtende vergrendelingen tonen.
describe.skipIf(!enabled)("bedrijvenomgeving — gelijktijdige sessies op een echte wegwerpdatabase", () => {
  let A = "";
  let customer = "";
  beforeAll(async () => {
    await sql(`CREATE DATABASE ${DB}`, "postgres");
    await sql(bzBackend + migration + bzSeed);
    A = await sql("SELECT id FROM public.companies WHERE name = 'Dakwerken Voorbeeld'");
    await sql(`SET ROLE service_role; SELECT public.platform_add_member('${A}', '${bz.both}', 'owner', 'Dubbel'); SELECT public.platform_add_member('${A}', '${bz.plannerA}', 'planner', 'Planner A'); SELECT public.platform_add_member('${A}', '${bz.techA1}', 'technician', 'Uitvoerder A1');`);
    customer = (await sql(as(bz.ownerA, `SELECT public.company_save_customer('${A}', NULL, 'Klant Alfa', '', '', '', '', '', '', '')`))).split("\n").pop() ?? "";
  }, 60_000);
  afterAll(async () => {
    await sql(`DROP DATABASE ${DB}`, "postgres");
    await sql("DROP ROLE anon, authenticated, service_role", "postgres");
  });

  it("acht gelijktijdige aanmaken geven acht opeenvolgende nummers zonder dubbels of gaten", async () => {
    const users = [bz.ownerA, bz.plannerA, bz.both];
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
      sql(slow(users[i % 3]!, `public.company_create_work_order('${A}', '${customer}', NULL, 'Gelijktijdig ${i}', NULL, NULL)`))));
    expect(ok(results)).toBe(8);
    expect(await sql(`SELECT string_agg(number::text, ',' ORDER BY number) FROM public.company_work_orders WHERE company_id = '${A}'`)).toBe("1,2,3,4,5,6,7,8");
  });

  it("twee zaakvoerders die elkaar tegelijk terugzetten: precies één lukt en er blijft een zaakvoerder", async () => {
    const results = await Promise.allSettled([
      sql(slow(bz.ownerA, `public.company_set_member('${A}', '${bz.both}', 'planner', 'Dubbel', true)`)),
      sql(slow(bz.both, `public.company_set_member('${A}', '${bz.ownerA}', 'planner', 'Zaakvoerder A', true)`)),
    ]);
    expect(ok(results)).toBe(1);
    expect(errors(results)).toContain("Geen toegang");
    expect(await sql(`SELECT count(*) FROM public.company_members WHERE company_id = '${A}' AND role = 'owner' AND active`)).toBe("1");
  });

  it("afwerken en opnieuw toewijzen tegelijk: één van beide wint, nooit een halve toestand", async () => {
    const id = await sql(`SELECT id FROM public.company_work_orders WHERE company_id = '${A}' AND number = 1`);
    await sql(`UPDATE public.company_work_orders SET assigned_user_id = '${bz.techA1}' WHERE id = '${id}'`);
    const results = await Promise.allSettled([
      sql(slow(bz.techA1, `public.company_job_action('${A}', '${id}', 'complete', 'Klaar')`)),
      sql(slow(bz.plannerA, `public.company_plan_work_order('${A}', '${id}', '2031-05-01', NULL, NULL)`)),
    ]);
    expect(ok(results)).toBe(1);
    expect(errors(results)).toMatch(/niet meer verplaatst|niet aan u toegewezen/);
    const state = await sql(`SELECT status || '|' || coalesce(assigned_user_id::text, '-') || '|' || coalesce(completed_by::text, '-') FROM public.company_work_orders WHERE id = '${id}'`);
    expect([`afgewerkt|${bz.techA1}|${bz.techA1}`, "gepland|-|-"]).toContain(state);
  });
});
