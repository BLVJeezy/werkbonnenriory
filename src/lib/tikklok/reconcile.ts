/**
 * Dry-run reconciliation of a Time Keeper Pro export against the tk_ tables in Werkbonnen.
 * Pure: it takes two exported snapshots and a hand-reviewed crosswalk, and returns a plan and a
 * report. It never connects to a database, never copies a file and has no apply mode.
 *
 * Rules: rows are matched by their stable source id (or natural key) only; a person is linked by
 * the same id or by an explicit crosswalk entry, never by name; an existing row that differs is
 * reported and never overwritten; timestamps are carried over verbatim; logins of the source are
 * never copied.
 */
export type Row = Record<string, unknown>;
export type Snapshot = Record<string, Row[]>;
export type OpenShiftDecision = "import-open" | "skip";
export type Crosswalk = {
  /** source employee id → target employee id, or "new" to carry the person over with its own id. */
  employees?: Record<string, string>;
  /** source auth user id → target auth user id (or null: clear the reference). */
  users?: Record<string, string | null>;
  /** source time-entry id of a still open shift → what to do with it. */
  openShifts?: Record<string, OpenShiftDecision>;
  /** source row "table:key" → "keep-target": an existing differing row was reviewed and stays. */
  differing?: Record<string, "keep-target">;
};

type TableRule = { key: string[]; employee?: string; users?: string[]; fks?: Record<string, string>; singleton?: boolean; never?: string };
/** Order matters: parents first. */
export const RECONCILE_TABLES: Record<string, TableRule> = {
  tk_employees: { key: ["id"] },
  tk_company_settings: { key: ["id"], singleton: true },
  tk_payroll_settings: { key: ["id"], singleton: true },
  tk_calendar_settings: { key: ["id"], singleton: true },
  tk_time_entries: { key: ["id"], employee: "employee_id" },
  tk_employee_profiles: { key: ["employee_id"], employee: "employee_id" },
  tk_employee_absences: { key: ["id"], employee: "employee_id" },
  tk_employee_documents: { key: ["id"], employee: "employee_id" },
  tk_employee_notes: { key: ["id"], employee: "employee_id", users: ["created_by"] },
  tk_payroll_profiles: { key: ["employee_id"], employee: "employee_id" },
  tk_payroll_runs: { key: ["id"], employee: "employee_id", users: ["paid_by"] },
  tk_leave_requests: { key: ["id"], employee: "employee_id", users: ["reviewed_by"], fks: { absence_id: "tk_employee_absences" } },
  tk_employee_messages: { key: ["id"], employee: "employee_id", users: ["created_by"] },
  tk_employee_message_reads: { key: ["employee_id", "message_id"], employee: "employee_id", fks: { message_id: "tk_employee_messages" } },
  tk_employment_contracts: { key: ["id"], employee: "employee_id", users: ["created_by"] },
  tk_overtime_adjustments: { key: ["id"], employee: "employee_id", users: ["created_by"], fks: { leave_request_id: "tk_leave_requests" } },
  tk_overtime_week_notes: { key: ["employee_id", "week_start"], employee: "employee_id", users: ["created_by"] },
  tk_employee_hours_history: { key: ["id"], employee: "employee_id", users: ["created_by"] },
  tk_calendar_events: { key: ["id"], employee: "employee_id", users: ["created_by"] },
  tk_calendar_notification_reads: { key: ["employee_id", "notification_key", "occurrence_date"], employee: "employee_id" },
  tk_employee_incidents: { key: ["id"], employee: "employee_id", users: ["created_by"], fks: { message_id: "tk_employee_messages" } },
  tk_time_entry_requests: { key: ["id"], employee: "employee_id", users: ["reviewed_by"], fks: { approved_entry_id: "tk_time_entries" } },
  // Never carried over: device tokens, queued mails and logins belong to the installation that made them.
  tk_approved_devices: { key: ["id"], never: "toesteltokens blijven bij de oude tikklok; toestellen worden opnieuw goedgekeurd" },
  tk_birthday_email_jobs: { key: ["id"], never: "mailwachtrij: overnemen zou mails dubbel kunnen versturen" },
  tk_monthly_report_jobs: { key: ["id"], never: "mailwachtrij: overnemen zou rapporten dubbel kunnen versturen" },
};
/** Columns the source owns but Werkbonnen decides itself. */
const TARGET_OWNED: Record<string, string[]> = { tk_employees: ["user_id", "current_technician_id"] };
/** Columns that never appear in a report or in the provenance: they hold secrets or personal content. */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

const tableName = (name: string) => (name.startsWith("tk_") ? name : `tk_${name}`);
export function normalizeSnapshot(raw: Snapshot): Snapshot {
  const out: Snapshot = {};
  for (const [name, rows] of Object.entries(raw)) {
    const t = tableName(name);
    if (!Array.isArray(rows)) throw new Error(`Onderdeel ${name} is geen lijst`);
    if (out[t]) throw new Error(`Onderdeel ${t} komt twee keer voor`);
    out[t] = rows;
  }
  return out;
}

const keyOf = (rule: TableRule, row: Row) => rule.key.map((k) => String(row[k] ?? "")).join("|");
/** Two values are the same when they are the same instant, the same number or the same JSON. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === "string" && typeof b === "string" && TIMESTAMP.test(a) && TIMESTAMP.test(b)) return Date.parse(a) === Date.parse(b);
  if ((typeof a === "number" || typeof b === "number") && Number(a) === Number(b) && String(a).trim() !== "" && String(b).trim() !== "") return true;
  return canonical(a) === canonical(b);
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Row)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
const differingColumns = (table: string, a: Row, b: Row) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((c) => !(TARGET_OWNED[table] ?? []).includes(c) && !sameValue(a[c], b[c])).sort();

const ms = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
const minutes = (rows: Row[]) => rows.reduce((sum, r) => (r["clock_out"] ? sum + Math.round((ms(r["clock_out"]) - ms(r["clock_in"])) / 60000) : sum), 0);

export type EmployeeLink = { sourceId: string; targetId: string | null; status: "same-id" | "mapped" | "new" | "unmapped" | "conflict"; suggestions: string[] };
export type TableReport = { table: string; source: number; target: number; identical: number; toInsert: number; differing: number; keptTarget: number; skipped: number; targetOnly: number };
export type Plan = {
  dryRun: true;
  employees: EmployeeLink[];
  tables: TableReport[];
  /** Rows that would be added, already remapped. Parents before children. */
  inserts: Snapshot;
  differing: { table: string; key: string; columns: string[] }[];
  openShifts: { id: string; employee: string; clockIn: string; decision: OpenShiftDecision | null }[];
  overlaps: { id: string; employee: string; with: string }[];
  clearedUserRefs: { table: string; key: string; column: string }[];
  files: { documentId: string; path: string; present: boolean }[];
  totals: { employee: string; sourceEntries: number; sourceMinutes: number; targetBeforeMinutes: number; targetAfterEntries: number; targetAfterMinutes: number }[];
  notCarriedOver: { table: string; rows: number; reason: string }[];
  blockers: string[];
};

export type ReconcileInput = { source: Snapshot; target: Snapshot; crosswalk?: Crosswalk; /** Private storage paths already present at the destination. */ targetFiles?: string[];
  /** Target time-entry id → approved column values. Only the overlap scan reads it: comparison, counts and the reported rows keep the current state. */
  entryEdits?: ReadonlyMap<string, Row> };

export function planReconciliation(input: ReconcileInput): Plan {
  const source = normalizeSnapshot(input.source);
  const target = normalizeSnapshot(input.target);
  const cw = input.crosswalk ?? {};
  const blockers: string[] = [];
  for (const t of Object.keys(source)) if (!RECONCILE_TABLES[t]) blockers.push(`Onbekend onderdeel in de export: ${t}`);

  // 1. People. Same id, or an explicit reviewed mapping. A matching name is only ever a suggestion.
  const norm = (v: unknown) => String(v ?? "").trim().toLocaleLowerCase("nl-BE").replace(/\s+/g, " ");
  const targetEmployees = target["tk_employees"] ?? [];
  const targetIds = new Set(targetEmployees.map((e) => String(e["id"])));
  const employeeMap = new Map<string, string>();
  const claimed = new Map<string, string>();
  const employees: EmployeeLink[] = (source["tk_employees"] ?? []).map((e) => {
    const sourceId = String(e["id"]);
    const suggestions = targetEmployees.filter((t) => norm(t["name"]) !== "" && norm(t["name"]) === norm(e["name"]) && String(t["id"]) !== sourceId).map((t) => String(t["id"]));
    const choice = cw.employees?.[sourceId];
    let targetId: string | null = null; let status: EmployeeLink["status"] = "unmapped";
    if (choice === "new") {
      // Already there under its own id (a retry after an earlier run): the row itself is compared below.
      targetId = sourceId; status = targetIds.has(sourceId) ? "same-id" : "new";
    } else if (choice) {
      if (!targetIds.has(choice)) { status = "conflict"; blockers.push(`Medewerker ${sourceId}: gekozen doel ${choice} bestaat niet in Werkbonnen`); }
      else { targetId = choice; status = choice === sourceId ? "same-id" : "mapped"; }
    } else if (targetIds.has(sourceId)) {
      if (suggestions.length > 0) { status = "conflict"; blockers.push(`Medewerker ${sourceId}: bestaat met hetzelfde id, maar ook ${suggestions.length} andere fiche(s) met dezelfde naam; kies uitdrukkelijk`); }
      else { targetId = sourceId; status = "same-id"; }
    } else blockers.push(`Medewerker ${sourceId}: geen koppeling gekozen${suggestions.length ? ` (${suggestions.length} mogelijke fiche(s) met dezelfde naam, nakijken)` : ' (kies een bestaande fiche of "new")'}`);
    if (targetId) {
      const other = claimed.get(targetId);
      if (other) { status = "conflict"; blockers.push(`Medewerkers ${other} en ${sourceId} wijzen naar dezelfde fiche ${targetId}`); targetId = null; }
      else { claimed.set(targetId, sourceId); employeeMap.set(sourceId, targetId); }
    }
    return { sourceId, targetId, status, suggestions };
  });

  // 2. Rows, parents first.
  const inserts: Snapshot = {};
  const tables: TableReport[] = [];
  const differing: Plan["differing"] = [];
  const clearedUserRefs: Plan["clearedUserRefs"] = [];
  const notCarriedOver: Plan["notCarriedOver"] = [];
  const openShifts: Plan["openShifts"] = [];
  const files: Plan["files"] = [];
  const present = new Set(input.targetFiles ?? []);
  /** Keys that exist at the destination after the plan, per table: used to check references. */
  const known = new Map<string, Set<string>>();

  for (const [table, rule] of Object.entries(RECONCILE_TABLES)) {
    const rows = source[table] ?? [];
    const existing = new Map((target[table] ?? []).map((r) => [keyOf(rule, r), r]));
    const after = new Set(existing.keys());
    known.set(table, after);
    if (rule.never) { if (rows.length) notCarriedOver.push({ table, rows: rows.length, reason: rule.never }); continue; }
    const report: TableReport = { table, source: rows.length, target: existing.size, identical: 0, toInsert: 0, differing: 0, keptTarget: 0, skipped: 0, targetOnly: 0 };
    const seen = new Set<string>();
    const planned: Row[] = [];
    for (const raw of rows) {
      const row: Row = { ...raw };
      const sourceKey = keyOf(rule, raw);
      if (table === "tk_employees") {
        const link = employeeMap.get(String(raw["id"]));
        if (!link) { report.skipped++; continue; }
        row["id"] = link;
        for (const c of TARGET_OWNED[table] ?? []) row[c] = null;
      } else if (rule.employee && raw[rule.employee] != null) {
        const link = employeeMap.get(String(raw[rule.employee]));
        if (!link) { report.skipped++; continue; }
        row[rule.employee] = link;
      }
      for (const column of rule.users ?? []) {
        const user = raw[column];
        if (user == null) continue;
        const mapped = cw.users?.[String(user)];
        if (mapped) row[column] = mapped;
        else { row[column] = null; clearedUserRefs.push({ table, key: sourceKey, column }); if (mapped === undefined) blockers.push(`${table} ${sourceKey}: ${column} verwijst naar een login van de oude tikklok; kies een login of null`); }
      }
      let orphan = false;
      for (const [column, parent] of Object.entries(rule.fks ?? {})) {
        if (row[column] != null && !known.get(parent)?.has(String(row[column]))) { orphan = true; blockers.push(`${table} ${sourceKey}: ${column} verwijst naar een rij die niet (mee) overkomt`); }
      }
      if (orphan) { report.skipped++; continue; }
      const key = keyOf(rule, row);
      if (seen.has(key)) { report.skipped++; blockers.push(`${table}: sleutel ${key} komt twee keer voor in de export`); continue; }
      seen.add(key);
      const current = existing.get(key) ?? (rule.singleton && existing.size === 1 ? [...existing.values()][0] : undefined);
      if (current) {
        const columns = differingColumns(table, row, current).filter((c) => !(rule.singleton && c === "id"));
        if (columns.length === 0) report.identical++;
        else if (cw.differing?.[`${table}:${sourceKey}`] === "keep-target") report.keptTarget++;
        else { report.differing++; differing.push({ table, key: sourceKey, columns }); blockers.push(`${table} ${sourceKey}: bestaat al met andere inhoud (${columns.join(", ")}); nakijken, er wordt niets overschreven`); }
        continue;
      }
      if (table === "tk_time_entries" && row["clock_out"] == null) {
        const decision = cw.openShifts?.[String(raw["id"])] ?? null;
        openShifts.push({ id: String(raw["id"]), employee: String(row["employee_id"]), clockIn: String(raw["clock_in"]), decision });
        if (decision !== "import-open") { report.skipped++; if (!decision) blockers.push(`Open registratie ${String(raw["id"])}: beslis "import-open" of "skip" (bij voorkeur eerst uittikken in de oude tikklok)`); continue; }
      }
      if (table === "tk_employee_documents") {
        const path = String(row["storage_path"] ?? "");
        const ok = present.has(path);
        files.push({ documentId: String(row["id"]), path, present: ok });
        if (!ok) { report.skipped++; blockers.push(`Document ${String(row["id"])}: het bestand staat nog niet in de private opslag van Werkbonnen`); continue; }
      }
      planned.push(row); after.add(key); report.toInsert++;
    }
    report.targetOnly = [...existing.keys()].filter((k) => !seen.has(k)).length;
    if (rule.singleton && existing.size > 0) report.targetOnly = 0;
    if (planned.length) inserts[table] = planned;
    tables.push(report);
  }

  // 3. Clock rows: no overlap and at most one open shift per person after the plan.
  const overlaps: Plan["overlaps"] = [];
  const plannedEntries = inserts["tk_time_entries"] ?? [];
  const dropped = new Set<string>();
  const byEmployee = new Map<string, Row[]>();
  for (const current of target["tk_time_entries"] ?? []) {
    const r = { ...current, ...input.entryEdits?.get(String(current["id"])) };
    byEmployee.set(String(r["employee_id"]), [...(byEmployee.get(String(r["employee_id"])) ?? []), r]);
  }
  const end = (r: Row) => (r["clock_out"] ? ms(r["clock_out"]) : Infinity);
  for (const entry of plannedEntries) {
    const employee = String(entry["employee_id"]);
    const others = byEmployee.get(employee) ?? [];
    const clash = others.find((o) => ms(entry["clock_in"]) < end(o) && ms(o["clock_in"]) < end(entry));
    if (clash) {
      overlaps.push({ id: String(entry["id"]), employee, with: String(clash["id"]) });
      dropped.add(String(entry["id"]));
      blockers.push(entry["clock_out"] == null || clash["clock_out"] == null
        ? `Registratie ${String(entry["id"])}: zou een tweede open of overlappende registratie geven naast ${String(clash["id"])}`
        : `Registratie ${String(entry["id"])} overlapt met ${String(clash["id"])} van dezelfde medewerker`);
    } else byEmployee.set(employee, [...others, entry]);
  }
  if (dropped.size) {
    inserts["tk_time_entries"] = plannedEntries.filter((r) => !dropped.has(String(r["id"])));
    const report = tables.find((t) => t.table === "tk_time_entries");
    if (report) { report.toInsert -= dropped.size; report.skipped += dropped.size; }
  }

  // 4. Auditable totals per person (closed registrations only), in minutes.
  const sourceEntries = source["tk_time_entries"] ?? [];
  const totals = [...employeeMap.entries()].map(([sourceId, targetId]) => {
    const mine = sourceEntries.filter((r) => String(r["employee_id"]) === sourceId);
    const before = (target["tk_time_entries"] ?? []).filter((r) => String(r["employee_id"]) === targetId);
    const afterRows = byEmployee.get(targetId) ?? [];
    return { employee: targetId, sourceEntries: mine.length, sourceMinutes: minutes(mine), targetBeforeMinutes: minutes(before), targetAfterEntries: afterRows.length, targetAfterMinutes: minutes(afterRows) };
  });

  return { dryRun: true, employees, tables, inserts, differing, openShifts, overlaps, clearedUserRefs, files, totals, notCarriedOver, blockers: [...new Set(blockers)] };
}

/** What the destination would hold after the plan. Only for checking a second run finds nothing new. */
export function snapshotAfter(target: Snapshot, plan: Plan): Snapshot {
  const out: Snapshot = { ...normalizeSnapshot(target) };
  for (const [table, rows] of Object.entries(plan.inserts)) out[table] = [...(out[table] ?? []), ...rows];
  return out;
}

/** The report that is written to disk: counts and ids only, no names, texts, wages or pincodes. */
export function reconciliationReport(plan: Plan, meta: { sourceCommit: string; generatedAt: string }) {
  const { inserts, ...rest } = plan;
  return {
    ...meta, mode: "dry-run: er is niets geschreven",
    ...rest,
    plannedInserts: Object.fromEntries(Object.entries(inserts).map(([t, rows]) => [t, rows.map((r) => keyOf(RECONCILE_TABLES[t] ?? { key: ["id"] }, r))])),
    provenance: { origin: "time-keeper-pro", sourceCommit: meta.sourceCommit },
    ready: plan.blockers.length === 0,
  };
}
