/** Test-only adapters. Imported ONLY by the standalone fixture Vite server, never an app route. */
import { ids, pids, roleGrantSeed } from "./role-grants-db";
import { createPortalDb } from "./employee-portal-db";
import { timekeeperParts, tids } from "./timekeeper-db";
import { payrollMigration } from "./payroll-db";
import { loadMyWork, clockMe, loadMyHours, loadMyFiles, myDocumentUrl, myContractText, type PortalClient } from "../lib/employee-portal.server";
const FIXTURE_ADMIN = "beheerder@fixture.test";
// Taken krijgen een dag vlak na vandaag, zodat ze in het planningsvenster van de browsertest vallen.
// Alle klaargezette databasebestanden samen, met de verzonnen personen van beide testsets.
const dbReady = createPortalDb({ ...timekeeperParts, migration: `${timekeeperParts.migration}\n${payrollMigration}`, seed: `${timekeeperParts.seed}\nUPDATE public.work_orders SET sort_order = 0 WHERE sort_order IS NULL;\n${roleGrantSeed}` }).then(async (p) => {
  // Agenda: een item voor iedereen over twee dagen (herinnering 2 dagen vooraf) en een persoonlijk item van vandaag.
  await p.server(`UPDATE public.tk_calendar_events SET event_date = (now() AT TIME ZONE 'Europe/Brussels')::date + 2 WHERE id = '${tids.event}'`);
  await p.server(`UPDATE public.tk_calendar_events SET event_date = (now() AT TIME ZONE 'Europe/Brussels')::date WHERE id = '${tids.eventPersonal}'`);
  await p.server(`INSERT INTO public.tk_calendar_event_reminders (event_id, lead_days, updated_by) VALUES ('${tids.event}', '{2}', '${ids.admin}')`);
  await p.server("UPDATE public.work_orders SET scheduled_date = (now() AT TIME ZONE 'Europe/Brussels')::date + 1 WHERE scheduled_date IS NOT NULL AND status <> 'afgetekend'");
  // The screens ask several things at once; each call switches the database role, so they run one
  // after another here. Otherwise one caller's question could run under another caller's role.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T,>(job: () => Promise<T>): Promise<T> => { const next = queue.then(job, job); queue = next.catch(() => undefined); return next; };
  const { as, server } = p;
  p.as = (userId, sql) => inTurn(() => as(userId, sql));
  p.server = (sql) => inTurn(() => server(sql));
  return p;
});
export const fixtureDb = dbReady;
export const fixtureUser = () => current();
export const fixtureIsAdmin = () => identity === ids.admin;
const fixtureUsers: Record<string, string> = { [FIXTURE_ADMIN]: ids.admin, "testpersoon-planner@ploeg.riory.local": pids.userPlanner, "testpersoon-a@ploeg.riory.local": ids.userA, "testpersoon-b@ploeg.riory.local": ids.userB, "testpersoon-marketing@ploeg.riory.local": ids.userMarketingEmployee };
let identity = ""; // Fictional identity only; no Auth session, real user token, mailbox or production connection.
const listeners = new Set<() => void>();
const literal = (value: unknown) => value === null ? "NULL" : `'${String(value).replaceAll("'", "''")}'`;
const current = () => { if (!identity) throw new Error("Fixture login required"); return identity; };

function from(table: string) {
  if (!["user_roles", "tk_employees", "technicians", "tk_employee_crews"].includes(table)) throw new Error(`Fixture table denied: ${table}`);
  let columns = "*";
  const filters: string[] = [];
  const query = {
    select(c: string) { columns = c; return query; },
    eq(k: string, v: unknown) { filters.push(`${k}=${literal(v)}`); return query; },
    in(k: string, vs: unknown[]) { filters.push(`${k} IN (${vs.map(literal).join(",")})`); return query; },
    order(k: string) { void k; return query; },
    async maybeSingle() { const res = await execute(); return { ...res, data: res.data?.[0] ?? null }; },
    then(ok: (r: Awaited<ReturnType<typeof execute>>) => unknown) { return execute().then(ok); },
  };
  async function execute() {
    try {
      const p = await dbReady;
      return { data: await p.as(current(), `SELECT ${columns} FROM public.${table}${filters.length ? ` WHERE ${filters.join(" AND ")}` : ""}`), error: null };
    } catch (e) { return { data: null, error: e instanceof Error ? e : new Error("Fixture denied") }; }
  }
  return query;
}

export const supabase = {
  from,
  // Alleen de eigen-rechtenvraag van het menu; al het andere loopt via de serverfuncties.
  async rpc(name: string) {
    if (name !== "tk_my_entitlements") return { data: null, error: { message: "Fixture RPC denied" } };
    try { return { data: await (await dbReady).as(current(), "SELECT role, ends_on::text AS ends_on FROM public.tk_my_entitlements()"), error: null }; }
    catch (e) { return { data: null, error: { message: String(e) } }; }
  },
  auth: {
    async signInWithPassword(input: { email: string; password: string }) {
      identity = fixtureUsers[input.email] ?? "";
      if (!identity || input.password !== "fixture-only") return { error: { message: "Verzonnen testlogin onjuist" } };
      listeners.forEach(fn => fn());
      return { error: null };
    },
    async getUser() { return { data: { user: identity ? { id: identity } : null }, error: null }; },
    async getSession() { return { data: { session: identity ? { user: { id: identity } } : null } }; },
    async signOut() { identity = ""; listeners.forEach(fn=>fn()); return { error: null }; },
    onAuthStateChange(fn: (event: string) => void) {
      const callback = () => fn(identity ? "SIGNED_IN" : "SIGNED_OUT"); listeners.add(callback);
      return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } };
    },
  },
};

const client: PortalClient = {
  async rpc(name, args = {}) {
    const p = await dbReady;
    const allowed = ["tk_my_work", "tk_my_clock", "tk_my_hours", "tk_my_documents", "tk_my_contracts", "tk_my_document_file", "has_role"];
    if (!allowed.includes(name)) throw new Error("Fixture RPC denied");
    const values = Object.values(args).map(literal).join(",");
    try {
      const rows = await p.as<Record<string, unknown>>(current(), `SELECT * FROM public.${name}(${values})`);
      const scalar = ["tk_my_work", "tk_my_clock", "has_role"].includes(name);
      return { data: scalar ? rows[0]?.[name] ?? null : rows, error: null };
    } catch (e) { return { data: null, error: { message: String(e) } }; }
  },
  storage: { from(bucket) { return {
    async createSignedUrl(path, seconds) {
      const p = await dbReady;
      const rows = await p.as(current(), `SELECT id FROM storage.objects WHERE bucket_id=${literal(bucket)} AND name=${literal(path)}`);
      if (!rows.length || seconds !== 60) return { data: null, error: { message: "Fixture file denied" } };
      return { data: { signedUrl: "/fixture-download" }, error: null };
    },
  }; } },
};

export const getMyWork = () => loadMyWork(client);
export const clockMyself = ({ data }: { data: { action: "in" | "out" } }) => clockMe(client, data.action);
export const getMyHoursWindow = ({ data }: { data: { from: string; to: string } }) => loadMyHours(client, data);
export const getMyFiles = () => loadMyFiles(client);
export const getMyDocumentUrl = ({ data }: { data: { documentId: string } }) => myDocumentUrl(client, data.documentId);
export const getMyContractText = ({ data }: { data: { contractId: string } }) => myContractText(client, data.contractId);
