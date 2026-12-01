import { clockErrorMessage, isMissingPortalFunction, type PortalError } from "@/lib/employee-portal";

/* eslint-disable @typescript-eslint/no-explicit-any */
type ServiceClient = {
  rpc: (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: PortalError }>;
  from: (table: string) => any;
};
/* eslint-enable @typescript-eslint/no-explicit-any */

export type ClockResult = { action: "in"; clockIn: string } | { action: "out"; clockIn: string; clockOut: string };

/**
 * Clocks an already identified employee in or out. The PIN terminal and the personal login share
 * the atomic database function, so they can never leave two open entries or close one twice.
 * Until that function is installed, the terminal keeps its previous behaviour unchanged.
 */
export async function clockEmployee(service: unknown, employee: { id: string; name: string }, action: "in" | "out"): Promise<ClockResult> {
  const client = service as ServiceClient;
  // Guarded version first (per-employee 'Mag in- en uittikken', only enforced on the terminal once
  // the owner switches that on). While it is not installed the terminal behaves exactly as before.
  let { data, error } = await client.rpc("tk_clock_employee_checked", { p_employee_id: employee.id, p_action: action, p_channel: "kiosk" });
  if (error && isMissingPortalFunction(error)) {
    ({ data, error } = await client.rpc("tk_clock_employee", { p_employee_id: employee.id, p_action: action }));
  }
  if (!error) {
    const row = data as { clock_in: string; clock_out?: string };
    return action === "in" ? { action, clockIn: row.clock_in } : { action, clockIn: row.clock_in, clockOut: row.clock_out ?? new Date().toISOString() };
  }
  if (!isMissingPortalFunction(error)) throw new Error(clockErrorMessage(error, employee.name));

  const { data: openEntry } = await client
    .from("tk_time_entries")
    .select("id, clock_in")
    .eq("employee_id", employee.id)
    .is("clock_out", null)
    .order("clock_in", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (action === "in") {
    if (openEntry) throw new Error(`${employee.name} is al ingetikt`);
    const { data: inserted, error: insertError } = await client.from("tk_time_entries").insert({ employee_id: employee.id }).select("clock_in").single();
    if (insertError) throw new Error("Intikken mislukt");
    return { action, clockIn: inserted.clock_in };
  }
  if (!openEntry) throw new Error(`${employee.name} is niet ingetikt`);
  const clockOut = new Date().toISOString();
  const { error: updateError } = await client.from("tk_time_entries").update({ clock_out: clockOut }).eq("id", openEntry.id);
  if (updateError) throw new Error("Uittikken mislukt");
  return { action, clockIn: openEntry.clock_in, clockOut };
}
