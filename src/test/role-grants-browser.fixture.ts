/** Test-only adapters for the temporary-role screens. Imported ONLY by the standalone fixture Vite server. */
import { asLooseClient, assertPortalAdmin } from "../lib/employee-portal.server";
import { grantRole, listRoleGrants, listRoleHistory, loadPlanningBoard, movePlanningTask, revokeRole, type GrantClient } from "../lib/role-grants.server";
import type { EntitlementRole, PlanningPatch } from "../lib/role-grants";
import { fixtureDb, fixtureUser } from "./employee-portal-browser.fixture";

const ALLOWED = ["has_role", "tk_list_employee_role_grants", "tk_list_employee_role_events", "tk_list_planning_moves", "tk_grant_employee_role", "tk_revoke_employee_role", "tk_planning_crews", "tk_planning_tasks", "tk_planning_move"];
const SCALAR = ["has_role", "tk_grant_employee_role", "tk_revoke_employee_role", "tk_planning_move"];
const literal = (value: unknown) =>
  value === null || value === undefined ? "NULL"
  : typeof value === "object" ? `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
  : `'${String(value).replaceAll("'", "''")}'`;

// Runs each call as the fictional signed-in user (role authenticated, RLS on) against the in-memory database.
const client: GrantClient = {
  async rpc(name, args = {}) {
    if (!ALLOWED.includes(name)) return { data: null, error: { message: "Fixture RPC denied" } };
    try {
      const rows = await (await fixtureDb).as<Record<string, unknown>>(fixtureUser(), `SELECT * FROM public.${name}(${Object.values(args).map(literal).join(",")})`);
      // The in-memory database returns Date objects; the real API returns text (a day as YYYY-MM-DD).
      const asText = (value: unknown) =>
        value instanceof Date ? (value.toISOString().endsWith("T00:00:00.000Z") ? value.toISOString().slice(0, 10) : value.toISOString()) : value;
      const plain = rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, asText(v)])));
      const data = JSON.parse(JSON.stringify(SCALAR.includes(name) ? plain[0]?.[name] ?? null : plain));
      return { data, error: null };
    } catch (e) { return { data: null, error: { message: String(e) } }; }
  },
};
const admin = () => assertPortalAdmin(asLooseClient(client), fixtureUser());

export const getRoleGrants = async ({ data }: { data: { employeeId: string | null } }) => { await admin(); return listRoleGrants(client, data.employeeId); };
export const getRoleHistory = async ({ data }: { data: { employeeId: string } }) => { await admin(); return listRoleHistory(client, data.employeeId); };
export const grantEmployeeRole = async ({ data }: { data: { employeeId: string; role: EntitlementRole; startsOn: string; endsOn: string } }) => { await admin(); return grantRole(client, data); };
export const revokeEmployeeRole = async ({ data }: { data: { grantId: string } }) => { await admin(); return revokeRole(client, data.grantId); };
export const getPlanningBoard = ({ data }: { data: { from: string; to: string } }) => loadPlanningBoard(client, data);
export const moveTaskInPlanning = ({ data }: { data: { workOrderId: string; patch: PlanningPatch } }) => movePlanningTask(client, data);

/** Fixture-only: lets the browser test move time forward (the running grant ended yesterday). */
export async function fixtureExpireGrants() {
  await (await fixtureDb).server("UPDATE public.tk_employee_role_grants SET starts_on = (now() AT TIME ZONE 'Europe/Brussels')::date - 5, ends_on = (now() AT TIME ZONE 'Europe/Brussels')::date - 1");
}
