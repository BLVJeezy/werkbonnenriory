import { describe, expect, it } from "vitest";
import { cutoverReport, parseCutoverExport, planCutover, planDigestInput, sha256Hex, sourceDigestInput, type CutoverExport } from "./cutover-plan";
import type { Row, Snapshot } from "./reconcile";
import { cutoverFixture, emp, employee, shift, uuid } from "@/test/cutover-fixture";

const after = (target: Snapshot, inserts: Snapshot): Snapshot => {
  const out: Snapshot = { ...target };
  for (const [t, rows] of Object.entries(inserts)) out[t] = [...(out[t] ?? []), ...rows];
  return out;
};

describe("aanvangstest 242 / 177 / 65", () => {
  const f = cutoverFixture();
  const plan = planCutover({ exp: f.exp, target: f.target });
  it("splitst de 65 ontbrekende in 61 over te nemen, 3 overlappend en 1 open", () => {
    const row = plan.matrix.find((m) => m.table === "tk_time_entries");
    expect(row).toMatchObject({ source: 242, target: 177, identical: 177, toInsert: 61, differing: 0, held: 4, targetOnly: 0 });
    expect(plan.held.filter((h) => h.reason === "overlap").map((h) => h.key).sort()).toEqual([f.ids.a, f.ids.b, f.ids.c].sort());
    expect(plan.held.filter((h) => h.reason === "open").map((h) => h.key)).toEqual([f.ids.open]);
    expect(plan.blockers).toEqual([]);
    expect(plan.ready).toBe(true);
    expect(plan.final).toBe(false);
  });
  it("neemt exact de 61 bronnummers over, ongewijzigd, en nooit een open of overlappende", () => {
    const ids = (plan.inserts["tk_time_entries"] ?? []).map((r) => String(r["id"])).sort();
    expect(ids).toEqual(f.clean.map((r) => String(r["id"])).sort());
    expect((plan.inserts["tk_time_entries"] ?? []).every((r) => r["clock_out"] != null)).toBe(true);
    const first = plan.inserts["tk_time_entries"]?.[0];
    expect(first?.["clock_in"]).toBe(f.clean.find((r) => r["id"] === first?.["id"])?.["clock_in"]);
  });
  it("toont de minuten tot op de minuut: bron min tegengehouden is doel na overname", () => {
    expect(plan.minutes.every((m) => m.exact)).toBe(true);
    expect(plan.minutes.reduce((n, m) => n + m.insertMinutes, 0)).toBe(61 * 480);
    expect(plan.minutes.reduce((n, m) => n + m.heldMinutes, 0)).toBe(240 + 240 + 180);
    expect(plan.minutes.reduce((n, m) => n + m.targetAfterMinutes, 0)).toBe((177 + 61) * 480);
  });
  it("een tweede run na de overname vindt niets nieuws en dezelfde vier open punten", () => {
    const second = planCutover({ exp: f.exp, target: after(f.target, plan.inserts) });
    expect(second.toInsert).toBe(0);
    expect(second.held).toHaveLength(4);
    expect(second.final).toBe(false);
  });
  it("is pas volledig gelijk wanneer de open en overlappende registraties in de bron opgelost zijn", () => {
    const solved: CutoverExport = { ...f.exp, tables: { ...f.exp.tables, time_entries: (f.exp.tables["time_entries"] ?? []).filter((r) => ![f.ids.a, f.ids.b, f.ids.c, f.ids.open].includes(String(r["id"]))) } };
    const done = planCutover({ exp: solved, target: after(f.target, plan.inserts) });
    expect(done).toMatchObject({ toInsert: 0, held: [], blockers: [], final: true });
  });
  it("geeft een rapport zonder namen, pincodes of rijinhoud en een vaste vingerafdruk", async () => {
    const report = JSON.stringify(cutoverReport(plan));
    expect(report).not.toMatch(/Testpersoon|bron-hash|doel-hash|login-/);
    expect(cutoverReport(plan).insertKeys["tk_time_entries"]).toHaveLength(61);
    const sourceHash = await sha256Hex(sourceDigestInput(f.exp));
    const again = planCutover({ exp: cutoverFixture().exp, target: cutoverFixture().target });
    expect(await sha256Hex(planDigestInput(again, sourceHash))).toBe(await sha256Hex(planDigestInput(plan, sourceHash)));
    expect(sourceHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("nooit blind overschrijven of meenemen", () => {
  const base = () => cutoverFixture();
  it("koppelt een medewerker alleen op hetzelfde nummer en maakt geen fiche aan", () => {
    const f = base();
    f.exp.tables["employees"]?.push(employee(9));
    f.exp.tables["time_entries"]?.push(shift(900, 9, 3));
    const plan = planCutover({ exp: f.exp, target: f.target });
    expect(plan.inserts["tk_employees"]).toBeUndefined();
    expect(plan.blockers.some((b) => b.includes(emp(9)))).toBe(true);
    expect(plan.ready).toBe(false);
    expect((plan.inserts["tk_time_entries"] ?? []).some((r) => r["employee_id"] === emp(9))).toBe(false);
  });
  it("laat een afwijkende bestaande rij staan tot er uitdrukkelijk voor de bestemming gekozen is", () => {
    const f = base();
    const changed = String(f.target["tk_time_entries"]?.[0]?.["id"]);
    (f.target["tk_time_entries"]?.[0] as Row)["clock_out"] = "2026-06-01T16:00:00.000Z";
    const plan = planCutover({ exp: f.exp, target: f.target });
    expect(plan.differing).toEqual([{ table: "tk_time_entries", key: changed, columns: ["clock_out"] }]);
    expect(plan.ready).toBe(false);
    const kept = planCutover({ exp: f.exp, target: f.target, decisions: { keepTarget: [`tk_time_entries:${changed}`], users: {} } });
    expect(kept.ready).toBe(true);
    expect(kept.matrix.find((m) => m.table === "tk_time_entries")?.keptTarget).toBe(1);
    expect((kept.inserts["tk_time_entries"] ?? []).some((r) => r["id"] === changed)).toBe(false);
  });
  it("vergelijkt geen pincode en neemt logins, toestellen en wachtrijen niet over", () => {
    const f = base();
    f.exp.tables["user_roles"] = [{ id: "r", user_id: "u", role: "admin" }];
    f.exp.tables["approved_devices"] = [{ id: "d", token_hash: "geheim" }];
    f.exp.tables["monthly_report_jobs"] = [{ id: "j" }];
    const plan = planCutover({ exp: f.exp, target: f.target });
    expect(plan.matrix.find((m) => m.table === "tk_employees")).toMatchObject({ identical: 5, differing: 0, toInsert: 0 });
    expect(Object.keys(plan.inserts)).toEqual(["tk_time_entries"]);
    expect(plan.notCarriedOver.map((n) => n.table).sort()).toEqual(["tk_approved_devices", "tk_monthly_report_jobs", "tk_user_roles"]);
    expect(JSON.stringify(cutoverReport(plan))).not.toContain("geheim");
  });
  it("vraagt een uitdrukkelijke keuze voor elke auteur uit de oude tikklok", () => {
    const f = base();
    f.exp.tables["overtime_week_notes"] = [{ id: uuid(5000), employee_id: emp(1), week_start: "2026-06-01", note: "Tekort", created_by: "bron-admin", created_at: "2026-06-08T08:00:00Z" }];
    const open = planCutover({ exp: f.exp, target: f.target });
    expect(open.userRefs).toEqual(["bron-admin"]);
    expect(open.ready).toBe(false);
    const decided = planCutover({ exp: f.exp, target: f.target, decisions: { keepTarget: [], users: { "bron-admin": null } } });
    expect(decided.ready).toBe(true);
    expect(decided.inserts["tk_overtime_week_notes"]?.[0]?.["created_by"]).toBeNull();
  });
  it("houdt een document tegen zonder bestand of met een afwijkende vingerafdruk", () => {
    const f = base();
    const doc = (n: number, path: string) => ({ id: uuid(n), employee_id: emp(1), title: "Attest", document_type: "other", storage_path: path, file_name: "a.pdf", mime_type: "application/pdf", file_size: 10, expires_on: null, created_at: "2026-06-01T08:00:00Z", updated_at: "2026-06-01T08:00:00Z" });
    f.exp.tables["employee_documents"] = [doc(6001, "a/ok.pdf"), doc(6002, "a/weg.pdf"), doc(6003, "a/anders.pdf"), doc(6004, "a/onbekend.pdf")];
    const plan = planCutover({ exp: f.exp, target: f.target, fileChecks: { "a/ok.pdf": "ok", "a/anders.pdf": "mismatch", "a/onbekend.pdf": "unverified" } });
    expect(plan.inserts["tk_employee_documents"]?.map((r) => r["id"])).toEqual([uuid(6001)]);
    expect(plan.held.filter((h) => h.table === "tk_employee_documents").map((h) => h.reason).sort()).toEqual(["file-mismatch", "file-missing", "file-unverified"]);
    expect(plan.ready).toBe(true);
  });
  it("maakt geen tweede loonberekening voor dezelfde medewerker en maand", () => {
    const f = base();
    f.target["tk_payroll_runs"] = [{ id: uuid(7001), employee_id: emp(1), period_month: "2026-11-01", status: "paid", tenant_id: "t" }];
    f.exp.tables["payroll_runs"] = [{ id: uuid(7002), employee_id: emp(1), period_month: "2026-11-01", status: "paid", paid_by: null }, { id: uuid(7003), employee_id: emp(1), period_month: "2026-12-01", status: "draft", paid_by: null }];
    const plan = planCutover({ exp: f.exp, target: f.target });
    expect(plan.inserts["tk_payroll_runs"]?.map((r) => r["id"])).toEqual([uuid(7003)]);
    expect(plan.held.find((h) => h.reason === "payroll-duplicate")).toMatchObject({ key: uuid(7002), with: uuid(7001) });
    expect(plan.matrix.find((m) => m.table === "tk_payroll_runs")?.targetOnly).toBe(1);
  });
  it("laat een correctieverzoek achter als de bijhorende registratie tegengehouden is", () => {
    const f = base();
    f.exp.tables["time_entry_requests"] = [{ id: uuid(8001), employee_id: emp(1), clock_in: "2026-09-09T07:00:00Z", clock_out: "2026-09-09T11:00:00Z", status: "approved", reviewed_by: null, approved_entry_id: f.ids.a }];
    const plan = planCutover({ exp: f.exp, target: f.target });
    expect(plan.inserts["tk_time_entry_requests"]).toBeUndefined();
    expect(plan.held.find((h) => h.table === "tk_time_entry_requests")).toMatchObject({ reason: "depends", with: f.ids.a });
  });
});

describe("exportbestand lezen", () => {
  it("aanvaardt beide vormen en weigert een leeg of onleesbaar bestand", () => {
    expect(parseCutoverExport({ employees: [{ id: "x" }] }).tables["employees"]).toHaveLength(1);
    const wrapped = parseCutoverExport({ meta: { exported_at: "2026-12-31T22:00:00Z" }, tables: { employees: [{ id: "x" }] }, files: [{ path: "a", sha256: "A".repeat(64) }, { path: "b", sha256: "kort" }] });
    expect(wrapped.meta.exportedAt).toBe("2026-12-31T22:00:00Z");
    expect(wrapped.files).toEqual([{ path: "a", sha256: "a".repeat(64) }]);
    expect(() => parseCutoverExport([])).toThrow();
    expect(() => parseCutoverExport({ tables: {} })).toThrow(/geen gegevens/);
    expect(() => parseCutoverExport({ employees: "x" })).toThrow(/geen lijst/);
  });
});
