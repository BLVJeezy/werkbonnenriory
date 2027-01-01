import type { CutoverExport } from "@/lib/tikklok/cutover-plan";
import type { Row, Snapshot } from "@/lib/tikklok/reconcile";

// Volledig verzonnen: vijf fiches en uren die het echte aantal van 23 december nabootsen
// (242 in de oude tikklok, 177 al in Werkbonnen, 65 alleen in de bron: 61 + 3 overlappend + 1 open).
export const emp = (n: number) => `00000000-0000-4000-8000-0000000000e${n}`;
export const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const employee = (n: number, extra: Row = {}) => ({ id: emp(n), name: `Testpersoon ${n}`, active: true, created_at: "2026-01-01T08:00:00+00:00", user_id: null, current_technician_id: null, ...extra });
/** Dag d (vanaf 1 juni 2026), 07:00–15:00 UTC, één per medewerker per dag: nooit overlappend. */
export const shift = (n: number, employeeNo: number, day: number, from = 7, to = 15): Row => {
  const date = new Date(Date.UTC(2026, 5, 1 + day));
  const at = (h: number) => new Date(date.getTime() + h * 3_600_000).toISOString();
  return { id: uuid(n), employee_id: emp(employeeNo), clock_in: at(from), clock_out: at(to), created_at: at(from) };
};
export function cutoverFixture(cleanCount = 61) {
  const shared: Row[] = []; const clean: Row[] = [];
  let n = 1;
  for (let i = 0; i < 177; i++) shared.push(shift(n++, (i % 5) + 1, Math.floor(i / 5)));
  for (let i = 0; i < cleanCount; i++) clean.push(shift(n++, (i % 5) + 1, 40 + Math.floor(i / 5)));
  // Drie gesloten registraties in twee overlappende paren: a–b en b–c.
  const a = shift(n++, 1, 100, 7, 11), b = shift(n++, 1, 100, 10, 14), c = shift(n++, 1, 100, 13, 16);
  const open: Row = { ...shift(n++, 2, 101), clock_out: null };
  const employees = [1, 2, 3, 4, 5].map((i) => employee(i));
  const target: Snapshot = {
    tk_employees: employees.map((e, i) => ({ ...e, pin: "doel-hash", tenant_id: "t", user_id: `login-${i}` })),
    tk_time_entries: shared.map((r) => ({ ...r, tenant_id: "t" })),
  };
  const exp: CutoverExport = { meta: { exportedAt: "2026-12-31T22:30:00Z", sourceCommit: "851c4c13" }, files: [], tables: { employees: employees.map((e) => ({ ...e, pin: "bron-hash" })), time_entries: [...shared, ...clean, a, b, c, open] } };
  return { exp, target, ids: { a: String(a["id"]), b: String(b["id"]), c: String(c["id"]), open: String(open["id"]) }, clean };
}

// --- Export in het formaat tikklok-cutover-export/1 -------------------------------------------------------------
// De verzonnen bronexport van Time Keeper Pro (draft 8b6f413c), letterlijk zoals aangeleverd: twee demobedrijven
// (twee rijen firmagegevens en looninstellingen) en een versienummer van nullen. Geen echte gegevens.
import sourceEnvelopeText from "./fixtures/timekeeper-cutover-export.json?raw";
import { canonicalJson, sha256Hex } from "@/lib/tikklok/cutover-plan";

type Json = Record<string, unknown>;
export type Envelope = { meta: Json; tables: Record<string, Row[]>; files: { path: string; sha256: string }[] };
export const sourceEnvelope = (): Envelope => JSON.parse(sourceEnvelopeText) as Envelope;
export const REAL_COMMIT = "8b6f413cf8052b6a97c489cd00fae08dab3629a6";
/** Het moment waarop de tests "nu" zijn: 23 minuten na de verzonnen finale export. */
export const FIXTURE_NOW = new Date("2027-01-01T00:30:00Z");
/** Verzonnen bestandsinhoud voor de twee documenten (de aangeleverde vingerafdrukken horen bij onbekende inhoud). */
export const fileBytes = (n: number) => new TextEncoder().encode(`%PDF-1.4 verzonnen testbestand ${n}\n`.repeat(40 + n));

/** Rekent aantallen, bestandsaantal en vingerafdruk opnieuw uit, zoals de bron dat doet. */
export async function reseal(env: Envelope): Promise<Envelope> {
  env.meta["counts"] = Object.fromEntries(Object.entries(env.tables).map(([name, rows]) => [name, rows.length]));
  env.meta["file_count"] = env.files.length;
  env.meta["canonical_sha256"] = await sha256Hex(canonicalJson({ tables: env.tables, files: env.files }));
  return env;
}
/** Eén bedrijf, een echt versienummer en eigen testbestanden: een geldige finale export. */
export async function singleCompanyEnvelope(change?: (env: Envelope) => void): Promise<Envelope> {
  const env = sourceEnvelope();
  env.tables["company_settings"] = (env.tables["company_settings"] ?? []).slice(0, 1);
  env.tables["payroll_settings"] = (env.tables["payroll_settings"] ?? []).slice(0, 1);
  env.meta["source_commit"] = REAL_COMMIT;
  env.files = await Promise.all((env.tables["employee_documents"] ?? []).map(async (doc, i) => {
    const bytes = fileBytes(i + 1);
    doc["file_size"] = bytes.byteLength;
    return { path: String(doc["storage_path"]), sha256: await sha256Hex(bytes) };
  }));
  change?.(env);
  return reseal(env);
}
/** De bestemming zoals ze er vóór de overname uitziet: dezelfde twee fiches, eigen instellingen, verder leeg. */
export function emptyTarget(env: Envelope): Snapshot {
  const one = (name: string) => (env.tables[name] ?? []).slice(0, 1).map((r) => ({ ...r, tenant_id: "t" }));
  return {
    tk_employees: (env.tables["employees"] ?? []).map((e) => ({ ...e, pin: "doel-hash", user_id: null, current_technician_id: null, tenant_id: "t" })),
    tk_company_settings: one("company_settings"), tk_payroll_settings: one("payroll_settings"), tk_calendar_settings: one("calendar_settings"),
  };
}
export const SOURCE_USERS = { "00000000-0000-4000-8000-000000000001": null, "00000000-0000-4000-8000-000000000002": null };
