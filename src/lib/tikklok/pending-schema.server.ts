/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Access to tables, columns and functions from `drizzle/pending/*.sql` that are not in the
 * generated database types yet. Every caller must treat `schemaMissing` as "not installed",
 * so the app keeps its previous behaviour until the release step applies the SQL.
 */
export type LooseClient = { from: (table: string) => any; rpc: (fn: string, args?: Record<string, unknown>) => any };
export const loose = (client: unknown) => client as LooseClient;

export function schemaMissing(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (["42703", "42P01", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(error.code ?? "")) return true;
  return /could not find the (function|table|'[a-z_]+' column)|does not exist/i.test(error.message ?? "");
}

/** Confirmed holiday replacement days of one employee; an empty list while the column is absent. */
export async function loadHolidayParameters(client: unknown, employeeId: string): Promise<any[]> {
  const { data, error } = await loose(client).from("tk_payroll_profiles").select("holiday_parameters").eq("employee_id", employeeId).maybeSingle();
  if (error) {
    if (schemaMissing(error)) return [];
    throw new Error("Feestdagparameters konden niet worden geladen");
  }
  return Array.isArray(data?.holiday_parameters) ? data.holiday_parameters : [];
}
