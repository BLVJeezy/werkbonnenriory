import { describe, expect, it } from "vitest";
import { planReconciliation, reconciliationReport, snapshotAfter, type Snapshot } from "./reconcile";

// Entirely fictional people and hours.
const A = "00000000-0000-4000-8000-00000000000a", B = "00000000-0000-4000-8000-00000000000b", C = "00000000-0000-4000-8000-00000000000c";
const T_B = "00000000-0000-4000-8000-0000000000b2";
const U1 = "00000000-0000-4000-8000-0000000000f1", ADMIN = "00000000-0000-4000-8000-0000000000f9";
const emp = (id: string, name: string, extra = {}) => ({ id, name, pin: "hash", active: true, created_at: "2026-01-01T08:00:00+00:00", user_id: null, ...extra });
const entry = (id: string, employee_id: string, clock_in: string, clock_out: string | null) => ({ id, employee_id, clock_in, clock_out, created_at: clock_in });

const target = (): Snapshot => ({
  tk_employees: [emp(A, "Testpersoon Een", { user_id: "login-a", current_technician_id: "crew-1" }), emp(T_B, "Testpersoon Twee")],
  tk_time_entries: [entry("e1", A, "2026-03-02T07:00:00+00:00", "2026-03-02T15:00:00+00:00")],
});
const source = (): Snapshot => ({
  employees: [emp(A, "Testpersoon Een"), emp(B, "Testpersoon Twee"), emp(C, "Testpersoon Drie")],
  time_entries: [
    entry("e1", A, "2026-03-02T08:00:00+01:00", "2026-03-02T16:00:00+01:00"), // same instant, other notation
    entry("e2", A, "2026-03-03T07:00:00+00:00", "2026-03-03T15:30:00+00:00"),
    entry("e3", B, "2026-03-03T07:00:00+00:00", "2026-03-03T11:00:00+00:00"),
    entry("e4", C, "2026-03-04T07:00:00+00:00", null),
  ],
  overtime_adjustments: [{ id: "adj1", employee_id: B, adjustment_type: "recovered", minutes: 60, effective_on: "2026-03-06", created_by: U1, leave_request_id: null }],
});
const reviewed = { employees: { [B]: T_B, [C]: "new" }, users: { [U1]: ADMIN }, openShifts: { e4: "skip" as const } };

describe("planReconciliation", () => {
  it("links nobody by name: an unreviewed person blocks and brings no rows", () => {
    const plan = planReconciliation({ source: source(), target: target() });
    expect(plan.employees.map((e) => e.status)).toEqual(["same-id", "unmapped", "unmapped"]);
    expect(plan.employees[1]?.suggestions).toEqual([T_B]);
    expect(plan.inserts["tk_time_entries"]?.map((r) => r["id"])).toEqual(["e2"]);
    expect(plan.inserts["tk_employees"]).toBeUndefined();
    expect(plan.blockers.some((b) => b.includes(B) && b.includes("nakijken"))).toBe(true);
  });

  it("applies the reviewed crosswalk, remaps references and leaves timestamps untouched", () => {
    const plan = planReconciliation({ source: source(), target: target(), crosswalk: reviewed });
    expect(plan.blockers).toEqual([]);
    expect(plan.employees.map((e) => e.status)).toEqual(["same-id", "mapped", "new"]);
    expect(plan.inserts["tk_employees"]).toEqual([expect.objectContaining({ id: C, user_id: null })]);
    const e3 = plan.inserts["tk_time_entries"]?.find((r) => r["id"] === "e3");
    expect(e3).toMatchObject({ employee_id: T_B, clock_in: "2026-03-03T07:00:00+00:00", clock_out: "2026-03-03T11:00:00+00:00" });
    expect(plan.inserts["tk_overtime_adjustments"]).toEqual([expect.objectContaining({ employee_id: T_B, created_by: ADMIN })]);
    const entries = plan.tables.find((t) => t.table === "tk_time_entries");
    expect(entries).toMatchObject({ source: 4, target: 1, identical: 1, toInsert: 2, differing: 0, skipped: 1 });
  });

  it("never copies a source login or crew onto an existing or new person", () => {
    const src = source(); src["employees"] = [emp(C, "Testpersoon Drie", { user_id: "source-login" })]; src["time_entries"] = []; src["overtime_adjustments"] = [];
    const plan = planReconciliation({ source: src, target: target(), crosswalk: { employees: { [C]: "new" } } });
    expect(plan.inserts["tk_employees"]?.[0]).toMatchObject({ user_id: null, current_technician_id: null });
  });

  it("is idempotent: a second run over the result finds nothing to add", () => {
    const first = planReconciliation({ source: source(), target: target(), crosswalk: reviewed });
    const again = planReconciliation({ source: source(), target: snapshotAfter(target(), first), crosswalk: reviewed });
    expect(Object.keys(again.inserts)).toEqual([]);
    expect(again.blockers).toEqual([]);
    expect(again.tables.find((t) => t.table === "tk_time_entries")).toMatchObject({ identical: 3, toInsert: 0 });
  });

  it("reports an existing row with other content and never overwrites it", () => {
    const src = source(); src["time_entries"]![0] = entry("e1", A, "2026-03-02T07:00:00+00:00", "2026-03-02T15:45:00+00:00");
    const plan = planReconciliation({ source: src, target: target(), crosswalk: reviewed });
    expect(plan.differing).toEqual([{ table: "tk_time_entries", key: "e1", columns: ["clock_out"] }]);
    expect(plan.inserts["tk_time_entries"]?.some((r) => r["id"] === "e1")).toBe(false);
    expect(plan.blockers).toHaveLength(1);
    const kept = planReconciliation({ source: src, target: target(), crosswalk: { ...reviewed, differing: { "tk_time_entries:e1": "keep-target" } } });
    expect(kept.blockers).toEqual([]);
    expect(kept.tables.find((t) => t.table === "tk_time_entries")?.keptTarget).toBe(1);
  });

  it("refuses two source people on one destination record", () => {
    const plan = planReconciliation({ source: source(), target: target(), crosswalk: { ...reviewed, employees: { [B]: A, [C]: "new" } } });
    expect(plan.employees[1]).toMatchObject({ status: "conflict", targetId: null });
    expect(plan.blockers.some((b) => b.includes("dezelfde fiche"))).toBe(true);
  });

  it("refuses a chosen destination that does not exist; 'new' on an id that is already there is compared, not duplicated", () => {
    const src = source(); src["employees"]![0] = emp(A, "Andere Naam");
    const plan = planReconciliation({ source: src, target: target(), crosswalk: { employees: { [A]: "new", [B]: "nope", [C]: "new" } } });
    expect(plan.employees.map((e) => e.status)).toEqual(["same-id", "conflict", "new"]);
    expect(plan.inserts["tk_employees"]?.map((r) => r["id"])).toEqual([C]);
    expect(plan.differing).toContainEqual({ table: "tk_employees", key: A, columns: ["name"] });
  });

  it("blocks an overlapping registration under another id and keeps it out of the plan", () => {
    const src = source(); src["time_entries"]!.push(entry("e9", A, "2026-03-02T14:00:00+00:00", "2026-03-02T18:00:00+00:00"));
    const plan = planReconciliation({ source: src, target: target(), crosswalk: reviewed });
    expect(plan.overlaps).toEqual([{ id: "e9", employee: A, with: "e1" }]);
    expect(plan.inserts["tk_time_entries"]?.some((r) => r["id"] === "e9")).toBe(false);
    expect(plan.totals.find((t) => t.employee === A)).toMatchObject({ targetAfterEntries: 2 });
  });

  it("asks a decision for every open shift and never creates a second open one", () => {
    const undecided = planReconciliation({ source: source(), target: target(), crosswalk: { ...reviewed, openShifts: {} } });
    expect(undecided.openShifts).toEqual([{ id: "e4", employee: C, clockIn: "2026-03-04T07:00:00+00:00", decision: null }]);
    expect(undecided.blockers.some((b) => b.includes("e4"))).toBe(true);
    const imported = planReconciliation({ source: source(), target: target(), crosswalk: { ...reviewed, openShifts: { e4: "import-open" } } });
    expect(imported.inserts["tk_time_entries"]?.find((r) => r["id"] === "e4")).toMatchObject({ clock_out: null });

    const tgt = target(); tgt["tk_time_entries"]!.push(entry("open-here", A, "2026-03-05T07:00:00+00:00", null));
    const src = source(); src["time_entries"]!.push(entry("open-there", A, "2026-03-05T07:10:00+00:00", null));
    const both = planReconciliation({ source: src, target: tgt, crosswalk: { ...reviewed, openShifts: { e4: "skip", "open-there": "import-open" } } });
    expect(both.inserts["tk_time_entries"]?.some((r) => r["id"] === "open-there")).toBe(false);
    expect(both.blockers.some((b) => b.includes("tweede open"))).toBe(true);
  });

  it("clears an unreviewed login reference and says so", () => {
    const plan = planReconciliation({ source: source(), target: target(), crosswalk: { ...reviewed, users: {} } });
    expect(plan.inserts["tk_overtime_adjustments"]?.[0]).toMatchObject({ created_by: null });
    expect(plan.clearedUserRefs).toEqual([{ table: "tk_overtime_adjustments", key: "adj1", column: "created_by" }]);
    expect(plan.blockers).toHaveLength(1);
    const explicit = planReconciliation({ source: source(), target: target(), crosswalk: { ...reviewed, users: { [U1]: null } } });
    expect(explicit.blockers).toEqual([]);
  });

  it("only plans a document whose file is already in the private store", () => {
    const src = source(); src["employee_documents"] = [{ id: "d1", employee_id: A, title: "x", storage_path: `${A}/d1.pdf`, file_name: "d1.pdf" }];
    const missing = planReconciliation({ source: src, target: target(), crosswalk: reviewed });
    expect(missing.files).toEqual([{ documentId: "d1", path: `${A}/d1.pdf`, present: false }]);
    expect(missing.inserts["tk_employee_documents"]).toBeUndefined();
    const there = planReconciliation({ source: src, target: target(), crosswalk: reviewed, targetFiles: [`${A}/d1.pdf`] });
    expect(there.inserts["tk_employee_documents"]).toHaveLength(1);
    expect(there.blockers).toEqual([]);
  });

  it("does not carry over device tokens or mail queues, and blocks unknown parts", () => {
    const src = source(); src["approved_devices"] = [{ id: "dev", token_hash: "t" }]; src["birthday_email_jobs"] = [{ id: "j" }]; src["mystery"] = [];
    const plan = planReconciliation({ source: src, target: target(), crosswalk: reviewed });
    expect(plan.notCarriedOver.map((n) => n.table)).toEqual(["tk_approved_devices", "tk_birthday_email_jobs"]);
    expect(plan.inserts["tk_approved_devices"]).toBeUndefined();
    expect(plan.blockers).toEqual(["Onbekend onderdeel in de export: tk_mystery"]);
  });

  it("keeps read markers once per person and notice, also on a retry", () => {
    const src = source(); src["calendar_notification_reads"] = [
      { employee_id: A, notification_key: "event:1", occurrence_date: "2026-03-02", read_at: "2026-03-02T08:00:00+00:00" },
      { employee_id: A, notification_key: "event:1", occurrence_date: "2026-03-02", read_at: "2026-03-02T09:00:00+00:00" },
    ];
    const plan = planReconciliation({ source: src, target: target(), crosswalk: reviewed });
    expect(plan.inserts["tk_calendar_notification_reads"]).toHaveLength(1);
    expect(plan.blockers.some((b) => b.includes("twee keer"))).toBe(true);
  });

  it("gives auditable minute totals and a report without names, pins or texts", () => {
    const plan = planReconciliation({ source: source(), target: target(), crosswalk: reviewed });
    expect(plan.totals.find((t) => t.employee === A)).toEqual({ employee: A, sourceEntries: 2, sourceMinutes: 990, targetBeforeMinutes: 480, targetAfterEntries: 2, targetAfterMinutes: 990 });
    expect(plan.totals.find((t) => t.employee === T_B)).toMatchObject({ sourceMinutes: 240, targetBeforeMinutes: 0, targetAfterMinutes: 240 });
    const text = JSON.stringify(reconciliationReport(plan, { sourceCommit: "abc", generatedAt: "2026-12-01T00:00:00Z" }));
    expect(text).not.toContain("Testpersoon");
    expect(text).not.toContain("hash");
    expect(text).toContain('"ready":true');
    expect(text).toContain("dry-run");
  });
});
