import { isMissingPortalFunction, type PortalError } from "./employee-portal";
import {
  grantErrorMessage,
  isEntitlementRole,
  planningErrorMessage,
  type EntitlementRole,
  type PlanningCrew,
  type PlanningMove,
  type PlanningPatch,
  type PlanningTask,
  type RoleEvent,
  type RoleGrant,
} from "./role-grants";

type Result = PromiseLike<{ data: unknown; error: PortalError }>;
/** The signed-in caller's own database client. Every function below re-checks the caller in the database. */
export type GrantClient = { rpc: (fn: string, args?: Record<string, unknown>) => Result };
export const asGrantClient = (client: unknown) => client as GrantClient;

const rows = <T>(data: unknown) => ((data as T[] | null) ?? []);

// ---------------------------------------------------------------------------
// Admin: grant, revoke, overview and history. The database refuses every non-admin caller.
// ---------------------------------------------------------------------------

export async function listRoleGrants(client: GrantClient, employeeId: string | null): Promise<{ ready: boolean; grants: RoleGrant[] }> {
  const { data, error } = await client.rpc("tk_list_employee_role_grants", { p_employee_id: employeeId });
  if (error) {
    if (isMissingPortalFunction(error)) return { ready: false, grants: [] };
    throw new Error(grantErrorMessage(error));
  }
  return { ready: true, grants: rows<RoleGrant>(data).filter((g) => isEntitlementRole(g.role)) };
}

export async function listRoleHistory(client: GrantClient, employeeId: string): Promise<{ events: RoleEvent[]; moves: PlanningMove[] }> {
  const [events, moves] = await Promise.all([
    client.rpc("tk_list_employee_role_events", { p_employee_id: employeeId }),
    client.rpc("tk_list_planning_moves", { p_employee_id: employeeId }),
  ]);
  if (events.error) {
    if (isMissingPortalFunction(events.error)) return { events: [], moves: [] };
    throw new Error(grantErrorMessage(events.error));
  }
  if (moves.error) throw new Error(grantErrorMessage(moves.error));
  return { events: rows<RoleEvent>(events.data), moves: rows<PlanningMove>(moves.data) };
}

export async function grantRole(client: GrantClient, input: { employeeId: string; role: EntitlementRole; startsOn: string; endsOn: string }) {
  const { data, error } = await client.rpc("tk_grant_employee_role", {
    p_employee_id: input.employeeId, p_role: input.role, p_starts_on: input.startsOn, p_ends_on: input.endsOn,
  });
  if (error) throw new Error(grantErrorMessage(error));
  return { ok: true as const, grantId: String(data) };
}

export async function revokeRole(client: GrantClient, grantId: string) {
  const { error } = await client.rpc("tk_revoke_employee_role", { p_grant_id: grantId });
  if (error) throw new Error(grantErrorMessage(error));
  return { ok: true as const };
}

// ---------------------------------------------------------------------------
// Employee: what do I hold right now, and the planning itself. No employee ID is ever passed:
// the database takes the caller from the verified session and the moment from its own clock.
// ---------------------------------------------------------------------------

export async function loadPlanningBoard(client: GrantClient, window: { from: string; to: string }): Promise<{ crews: PlanningCrew[]; tasks: PlanningTask[] }> {
  const [crews, tasks] = await Promise.all([
    client.rpc("tk_planning_crews"),
    client.rpc("tk_planning_tasks", { p_from: window.from, p_to: window.to }),
  ]);
  const error = crews.error ?? tasks.error;
  if (error) throw new Error(planningErrorMessage(error));
  return { crews: rows<PlanningCrew>(crews.data), tasks: rows<PlanningTask>(tasks.data) };
}

/** Moves one existing task. Only the validated allowlisted fields are forwarded. */
export async function movePlanningTask(client: GrantClient, input: { workOrderId: string; patch: PlanningPatch }) {
  const { error } = await client.rpc("tk_planning_move", { p_work_order_id: input.workOrderId, p_patch: input.patch });
  if (error) throw new Error(planningErrorMessage(error));
  return { ok: true as const };
}
