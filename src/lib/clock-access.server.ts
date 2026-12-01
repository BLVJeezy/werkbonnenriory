import { isMissingPortalFunction, type PortalError } from "./employee-portal";
import { CLOCK_ACCESS_NOT_READY, clockAccessErrorMessage, type ClockAccessEvent, type ClockAccessInput, type ClockAccessRow, type ClockSettings } from "./clock-access";

type Result = PromiseLike<{ data: unknown; error: PortalError }>;
/** The signed-in admin's own database client; every function re-checks the caller in the database. */
export type ClockAccessClient = { rpc: (fn: string, args?: Record<string, unknown>) => Result };
export const asClockAccessClient = (client: unknown) => client as ClockAccessClient;

function refuse(error: PortalError): never {
  throw new Error(isMissingPortalFunction(error) ? CLOCK_ACCESS_NOT_READY : clockAccessErrorMessage(error));
}

export async function listClockAccess(client: ClockAccessClient): Promise<{ ready: boolean; rows: ClockAccessRow[]; settings: ClockSettings | null }> {
  const [rows, settings] = await Promise.all([client.rpc("tk_list_clock_access"), client.rpc("tk_clock_settings_state")]);
  if (rows.error) {
    if (isMissingPortalFunction(rows.error)) return { ready: false, rows: [], settings: null };
    refuse(rows.error);
  }
  if (settings.error) refuse(settings.error);
  const s = settings.data as ClockSettings;
  return { ready: true, rows: (rows.data as ClockAccessRow[] | null) ?? [], settings: { ...s, undecided: Number(s.undecided), open_shifts: Number(s.open_shifts) } };
}

export async function listClockAccessEvents(client: ClockAccessClient, employeeId: string | null): Promise<ClockAccessEvent[]> {
  const { data, error } = await client.rpc("tk_list_clock_access_events", { p_employee_id: employeeId });
  if (error) {
    if (isMissingPortalFunction(error)) return [];
    refuse(error);
  }
  return (data as ClockAccessEvent[] | null) ?? [];
}

export async function setClockAccess(client: ClockAccessClient, input: ClockAccessInput) {
  const { data, error } = await client.rpc("tk_set_clock_access", {
    p_employee_id: input.employeeId, p_allowed: input.allowed, p_ends_on: input.allowed ? input.endsOn : null, p_note: input.note ?? null,
    p_open_shift: input.allowed ? null : input.openShift, p_close_at: input.allowed ? null : input.closeAt,
  });
  if (error) refuse(error);
  const row = (data ?? {}) as { allowed?: boolean; open_shift?: boolean; closed?: boolean };
  return { allowed: row.allowed === true, openShift: row.open_shift === true, closed: row.closed === true };
}

export async function setKioskEnforcement(client: ClockAccessClient, input: { enabled: boolean; undecided: number }) {
  const { error } = await client.rpc("tk_set_kiosk_clock_enforcement", { p_enabled: input.enabled, p_undecided: input.undecided });
  if (error) refuse(error);
  return { ok: true as const };
}

export async function setClockWriter(client: ClockAccessClient, input: { writer: "standalone" | "integrated"; confirmation: string }) {
  const { error } = await client.rpc("tk_set_clock_writer", { p_writer: input.writer, p_confirmation: input.confirmation });
  if (error) refuse(error);
  return { ok: true as const };
}
