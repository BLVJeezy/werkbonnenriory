import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import migration from "../../drizzle/pending/employee_portal.sql?raw";
import { fixtureSchema, fixtureSeed, ids } from "./employee-portal-db";

// Explicit disposable local socket only. Never inherit managed PG credentials, host or database.
const socket = process.env["PORTAL_LOCAL_PG_SOCKET"];
const enabled = socket === "/tmp/employee-portal-pg/socket";
const exec = promisify(execFile);
async function sql(command: string, database = "employee_portal_fixture") {
  if (!enabled || !socket) throw new Error("Disposable local test database is not enabled");
  const { stdout } = await exec("psql", ["-X", "-h", socket, "-p", "55439", "-U", "portal_fixture", "-d", database, "-v", "ON_ERROR_STOP=1", "-A", "-t", "-c", command], {
    env: { PATH: process.env["PATH"] ?? "/bin", LANG: "C", HOME: "/tmp" }, timeout: 15_000,
  });
  return stdout.trim();
}
const asA = (command: string) => `SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','${ids.userA}',false); ${command}`;

// This suite is opt-in because PGlite cannot exercise row locks across independent connections.
describe.skipIf(!enabled)("two real PostgreSQL sessions — isolated fixtures only", () => {
  beforeAll(async () => {
    await sql("CREATE DATABASE employee_portal_fixture", "postgres");
    await sql(fixtureSchema + migration + fixtureSeed);
  }, 30_000);
  afterAll(async () => {
    await sql("DROP DATABASE employee_portal_fixture", "postgres");
    await sql("DROP ROLE anon, authenticated, service_role", "postgres");
  });

  it("two simultaneous clock-ins leave exactly one open entry", async () => {
    const calls = await Promise.allSettled([
      sql(asA("BEGIN; SELECT public.tk_my_clock('in'); SELECT pg_sleep(0.15); COMMIT;")),
      sql(asA("BEGIN; SELECT public.tk_my_clock('in'); SELECT pg_sleep(0.15); COMMIT;")),
    ]);
    expect(calls.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(calls.filter(r => r.status === "rejected").map(r => String(r.reason)).join(" ")).toContain("TK_ALREADY_IN");
    expect(await sql(`SELECT count(*) FROM public.tk_time_entries WHERE employee_id='${ids.empA}' AND clock_out IS NULL`)).toBe("1");
    expect(await sql(`SELECT count(*) FROM public.tk_employee_crew_assignments WHERE employee_id='${ids.empA}' AND ended_at IS NULL`)).toBe("1");
  });

  it("personal login and verified PIN server path racing to clock out close one entry only", async () => {
    const calls = await Promise.allSettled([
      sql(asA("BEGIN; SELECT public.tk_my_clock('out'); SELECT pg_sleep(0.15); COMMIT;")),
      sql(`SET ROLE service_role; BEGIN; SELECT public.tk_clock_employee('${ids.empA}','out'); SELECT pg_sleep(0.15); COMMIT;`),
    ]);
    expect(calls.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(calls.filter(r => r.status === "rejected").map(r => String(r.reason)).join(" ")).toContain("TK_NOT_IN");
    expect(await sql(`SELECT count(*) FROM public.tk_time_entries WHERE employee_id='${ids.empA}' AND clock_out IS NULL`)).toBe("0");
    expect(await sql(`SELECT count(*) FROM public.tk_time_entries WHERE employee_id='${ids.empA}' AND clock_out IS NOT NULL`)).toBe("1");
  });

  it("direct administrative insertion cannot race the employee clock into a second open entry", async () => {
    const calls = await Promise.allSettled([
      sql(asA("BEGIN; SELECT public.tk_my_clock('in'); SELECT pg_sleep(0.15); COMMIT;")),
      sql(`SET ROLE service_role; BEGIN; INSERT INTO public.tk_time_entries(employee_id) VALUES('${ids.empA}'); SELECT pg_sleep(0.15); COMMIT;`),
    ]);
    expect(calls.filter(r => r.status === "fulfilled")).toHaveLength(1);
    expect(calls.filter(r => r.status === "rejected").map(r => String(r.reason)).join(" ")).toContain("TK_ALREADY_IN");
    expect(await sql(`SELECT count(*) FROM public.tk_time_entries WHERE employee_id='${ids.empA}' AND clock_out IS NULL`)).toBe("1");
  });
});
