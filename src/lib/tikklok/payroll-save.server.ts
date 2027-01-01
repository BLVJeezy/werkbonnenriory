type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Bewaart een maandberekening. Een al betaalde loonberekening blijft exact zoals ze betaald is, ook als de uren
 * intussen gecorrigeerd of uitgesloten zijn; de databank weigert dat ook zelf (TK_PAYROLL_PAID).
 */
export async function savePayrollRuns(db: { from: (table: string) => Any }, firstDay: string, rows: { employee_id: string }[]) {
  const { data, error } = await db.from("tk_payroll_runs").select("employee_id").eq("period_month", firstDay).not("paid_at", "is", null);
  if (error) throw new Error("Betaalde lonen konden niet worden gecontroleerd. Er is niets berekend.");
  const paid = new Set(((data ?? []) as { employee_id: string }[]).map((r) => r.employee_id));
  const open = rows.filter((r) => !paid.has(r.employee_id));
  if (open.length > 0) {
    const { error: saveError } = await db.from("tk_payroll_runs").upsert(open, { onConflict: "employee_id,period_month" });
    if (saveError) throw new Error(String(saveError.message ?? "").includes("TK_PAYROLL_PAID") ? "Het loon van deze maand is intussen betaald. Er is niets herberekend." : "Berekening opslaan mislukt");
  }
  return { calculated: open.length, keptPaid: rows.length - open.length };
}
