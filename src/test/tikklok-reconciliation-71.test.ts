import { describe, expect, it } from "vitest";
import { acceptedDecisions, cutoverReport, planCutover, reviewDigests, shownDifferences, type CutoverExport, type ReviewInput } from "@/lib/tikklok/cutover-plan";
import type { Row, Snapshot } from "@/lib/tikklok/reconcile";
import { cutoverFixture, emp, uuid } from "./cutover-fixture";

// Volledig verzonnen: 71 registraties alleen in de bron (67 + 3 overlappend + 1 open) en 9 gedeelde HR-/loonrijen met verschillen.
const NOTHING: ReviewInput = { reviews: [], users: {}, targetOnly: [], clockReview: null };
const at = "2026-11-01T08:00:00+00:00", later = "2026-12-20T08:00:00+00:00";
function fixture() {
  const f = cutoverFixture(67);
  const pair = (table: string, source: Row, target: Row) => {
    (f.exp.tables[table.slice(3)] ??= []).push({ ...source });
    (f.target[table] ??= []).push({ ...source, ...target, tenant_id: "t" });
  };
  const profile = (n: number) => ({ employee_id: emp(n), phone: "011 00 00 00", street_address: "Bronstraat 1", weekly_hours: 38, created_at: at, updated_at: later });
  pair("tk_employee_profiles", profile(1), { street_address: "Oude straat 5", updated_at: at });
  pair("tk_employee_profiles", profile(2), { phone: "0470 00 00 00", street_address: "Oude straat 6" }); // telefoon hier bijgewerkt, adres in de bron
  pair("tk_employee_profiles", profile(3), { weekly_hours: 32 });
  const wage = (n: number) => ({ id: uuid(7100 + n), employee_id: emp(n), status: "arbeider", hourly_wage: 20, updated_at: later });
  pair("tk_payroll_profiles", wage(1), { hourly_wage: 19.5 });
  pair("tk_payroll_profiles", wage(2), { hourly_wage: 21 });
  const run = (n: number, status: string) => ({ id: uuid(7200 + n), employee_id: emp(n), period_month: "2026-11-01", status, net: 1900, snapshot: { rsz: 13.07 } });
  pair("tk_payroll_runs", run(1, "draft"), { net: 1850 });
  pair("tk_payroll_runs", run(2, "draft"), { status: "paid", net: 1950 }); // hier al betaald
  const contract = (n: number) => ({ id: uuid(4100 + n), employee_id: emp(n), job_title: "Plaatser", body: "contracttekst", employee_signed_at: null, employee_signature_image: null });
  pair("tk_employment_contracts", contract(1), { job_title: "Hulp" });
  pair("tk_employment_contracts", contract(2), { body: "ondertekende tekst", employee_signed_at: at, employee_signature_image: "data:image/png;base64,AAAA" });
  return f;
}
type F = ReturnType<typeof fixture>;
const review = async (f: { exp: CutoverExport; target: Snapshot }, input: ReviewInput) => {
  const open = planCutover({ exp: f.exp, target: f.target });
  const digests = await reviewDigests(open, f.target);
  const { decisions, expired } = acceptedDecisions(input, digests, open);
  return { open, digests, expired, plan: planCutover({ exp: f.exp, target: f.target, decisions }) };
};
/** De stand na de overname, zoals de databank ze schrijft. */
const written = (f: F, plan: ReturnType<typeof planCutover>): Snapshot => {
  const out: Snapshot = Object.fromEntries(Object.entries(f.target).map(([t, rows]) => [t, rows.map((r) => ({ ...r }))]));
  for (const u of plan.updates) { const row = out[u.table]!.find((r) => String(r["id"]) === u.targetKey || String(r["employee_id"]) === u.targetKey)!; Object.assign(row, u.set); }
  for (const [t, rows] of Object.entries(plan.inserts)) out[t] = [...(out[t] ?? []), ...rows];
  return out;
};

describe("71 registraties alleen in de oude tikklok", () => {
  it("toont ze alle 71 met hun oorspronkelijke UTC-tijden: 67 over te nemen, 3 overlappend, 1 open", () => {
    const f = fixture(), plan = planCutover({ exp: f.exp, target: f.target });
    const by = (v: string) => plan.clockReview.filter((r) => r.verdict === v);
    expect(plan.clockReview).toHaveLength(71);
    expect([by("candidate").length, by("overlap").length, by("open").length, by("blocked").length]).toEqual([67, 3, 1, 0]);
    expect(by("overlap").find((r) => r.id === f.ids.b)?.with.sort()).toEqual([f.ids.a, f.ids.c].sort());
    expect(by("open")[0]).toMatchObject({ id: f.ids.open, clockOut: null, minutes: null });
    const raw = new Map((f.exp.tables["time_entries"] ?? []).map((r) => [r["id"], r]));
    for (const r of plan.clockReview) expect([r.clockIn, r.clockOut]).toEqual([raw.get(r.id)?.["clock_in"], raw.get(r.id)?.["clock_out"]]);
    expect(plan.inserts["tk_time_entries"]?.map((r) => r["id"]).sort()).toEqual(f.clean.map((r) => r["id"]).sort());
  });
  it("overlappende en open registraties zijn hier met geen enkele keuze over te nemen; pas verbeterd in de bron worden het er 71", async () => {
    const f = fixture();
    const forced = planCutover({ exp: f.exp, target: f.target, decisions: { keepTarget: [], users: {}, useSource: Object.fromEntries([f.ids.a, f.ids.open].map((id) => [`tk_time_entries:${id}`, ["clock_out"]])) } });
    expect(forced.inserts["tk_time_entries"]).toHaveLength(67);
    expect(forced.updates).toEqual([]);
    expect(forced.final).toBe(false);
    const fix: Record<string, Row> = { [f.ids.a]: { clock_out: "2026-09-09T10:00:00.000Z" }, [f.ids.b]: { clock_out: "2026-09-09T13:00:00.000Z" }, [f.ids.open]: { clock_out: "2026-09-10T15:00:00.000Z" } };
    f.exp.tables["time_entries"] = (f.exp.tables["time_entries"] ?? []).map((r) => ({ ...r, ...(fix[String(r["id"])] ?? {}) }));
    const solved = planCutover({ exp: f.exp, target: f.target });
    expect(solved.inserts["tk_time_entries"]).toHaveLength(71);
    expect(solved.held).toEqual([]);
  });
});

describe("9 gedeelde HR- en loonrijen met andere waarden", () => {
  it("blokkeert tot elke rij apart beoordeeld is en toont beide waarden, nooit een handtekening", async () => {
    const f = fixture(), { open } = await review(f, NOTHING);
    expect(open.differing).toHaveLength(9);
    expect(open.ready).toBe(false);
    expect(open.updates).toEqual([]);
    const text = JSON.stringify(shownDifferences(open.differingRows));
    expect(text).toContain("Oude straat 5");
    expect(text).not.toContain("base64");
    expect(JSON.stringify(cutoverReport(open))).not.toMatch(/Oude straat|Bronstraat|base64/); // rapport en logboek zonder waarden
  });
  it("neemt alleen de gekozen velden over en laat de rest van Werkbonnen staan", async () => {
    const f = fixture(), { digests, open } = await review(f, NOTHING);
    const from: Record<string, string[]> = {
      [`tk_employee_profiles:${emp(1)}`]: ["street_address", "updated_at"],
      [`tk_employee_profiles:${emp(2)}`]: ["street_address"], // telefoon van Werkbonnen blijft
      [`tk_payroll_profiles:${emp(1)}`]: ["hourly_wage"],
      [`tk_payroll_runs:${uuid(7201)}`]: ["net"],
      [`tk_employment_contracts:${uuid(4101)}`]: ["job_title"],
    };
    const reviews = open.differing.map((d) => ({ key: `${d.table}:${d.key}`, digest: digests.differing[`${d.table}:${d.key}`]!, columns: from[`${d.table}:${d.key}`] ?? [] }));
    const { plan, expired } = await review(f, { ...NOTHING, reviews });
    expect(expired).toEqual([]);
    expect(plan.ready).toBe(true);
    expect(plan.updates).toHaveLength(5);
    expect(plan.final).toBe(false);
    expect(plan.reviewed.find((r) => r.key === emp(2))).toMatchObject({ fromSource: ["street_address"], kept: ["phone"] });
    const after = written(f, plan);
    expect(after["tk_employee_profiles"]?.find((r) => r["employee_id"] === emp(2))).toMatchObject({ phone: "0470 00 00 00", street_address: "Bronstraat 1" });
    // Daarna zijn de bronvelden gelijk; wat bewust anders bleef vraagt opnieuw een bevestiging.
    const next = await review({ exp: f.exp, target: after }, { ...NOTHING, reviews });
    expect(next.open.differing).toHaveLength(5);
    const keep = next.open.differing.map((d) => ({ key: `${d.table}:${d.key}`, digest: next.digests.differing[`${d.table}:${d.key}`]!, columns: [] }));
    const done = (await review({ exp: f.exp, target: after }, { ...NOTHING, reviews: keep })).plan;
    expect(done).toMatchObject({ updates: [], toInsert: 0, blockers: [] });
    expect(done.held).toHaveLength(4); // de 3 overlappende en de open registratie houden de overschakeling tegen
    expect(done.final).toBe(false);
  });
  it("een keuze geldt alleen voor exact wat de beheerder zag", async () => {
    const f = fixture(), { digests } = await review(f, NOTHING), key = `tk_employee_profiles:${emp(3)}`;
    const input = { ...NOTHING, reviews: [{ key, digest: digests.differing[key]!, columns: ["weekly_hours"] }] };
    f.target["tk_employee_profiles"]!.find((r) => r["employee_id"] === emp(3))!["weekly_hours"] = 30; // intussen hier gewijzigd
    const { plan, expired } = await review(f, input);
    expect(expired).toEqual([key]);
    expect(plan.updates).toEqual([]);
  });
  it("een betaald loon en de tekst van een ondertekend contract zijn nooit te overschrijven", () => {
    const f = fixture();
    for (const [key, column] of [[`tk_payroll_runs:${uuid(7202)}`, "status"], [`tk_employment_contracts:${uuid(4102)}`, "body"]] as const) {
      const plan = planCutover({ exp: f.exp, target: f.target, decisions: { keepTarget: [], users: {}, useSource: { [key]: [column] } } });
      expect(plan.updates).toEqual([]);
      expect(plan.blockers.join(" ")).toMatch(/al betaald|al ondertekend/);
    }
  });
  it("rijen die alleen in Werkbonnen staan: bevestiging gebonden aan de exacte rijen, niet aan het aantal", async () => {
    const f = fixture();
    const only = (n: number): Row => ({ id: uuid(5100 + n), employee_id: emp(1), starts_on: "2026-10-01", tenant_id: "t" });
    f.exp.tables["employee_absences"] = []; f.target["tk_employee_absences"] = [only(1)];
    const { digests, plan } = await review(f, NOTHING);
    expect(plan.targetOnly).toEqual([{ table: "tk_employee_absences", count: 1, accepted: false, keys: [uuid(5101)] }]);
    const input = { ...NOTHING, targetOnly: [`tk_employee_absences:1@${digests.targetOnly["tk_employee_absences"]}`] };
    expect((await review(f, input)).plan.targetOnly[0]?.accepted).toBe(true);
    f.target["tk_employee_absences"] = [only(2)]; // zelfde aantal, andere rij
    expect((await review(f, input)).plan.targetOnly[0]?.accepted).toBe(false);
  });
});

describe("aansluitende registratie naast een gekozen tijdcorrectie", () => {
  const T = (clock: string) => `2026-10-10T${clock}+00:00`;
  const row = (n: number, from: string, to: string): Row => ({ id: uuid(n), employee_id: emp(1), clock_in: T(from), clock_out: T(to), created_at: T("06:00:00") });
  const A = uuid(9101), B = uuid(9102), KEY = `tk_time_entries:${B}`;
  const setup = (a: Row, b: Row, here: Row) => {
    const f = cutoverFixture(0);
    f.exp.tables["time_entries"] = [a, b]; f.target["tk_time_entries"] = [{ ...b, ...here, tenant_id: "t" }];
    return { ...f, plan: (from: string[] | null) => planCutover({ exp: f.exp, target: f.target, decisions: { keepTarget: from ? [] : [KEY], users: {}, useSource: from ? { [KEY]: from } : {} } }) };
  };
  const adjacent = () => setup(row(9101, "07:00:00", "07:20:00"), row(9102, "07:20:00", "15:00:00"), { clock_in: T("07:19:29") });
  it("telt mee zodra de correctie gekozen is, en blijft achter wanneer Werkbonnen behouden blijft", () => {
    const f = adjacent(), plan = f.plan(["clock_in"]);
    expect(plan.inserts["tk_time_entries"]?.map((r) => r["id"])).toEqual([A]);
    expect(plan.clockReview).toMatchObject([{ id: A, verdict: "candidate", with: [] }]);
    expect(plan).toMatchObject({ held: [], blockers: [], ready: true, final: false });
    expect(plan.minutes.find((m) => m.employee === emp(1))).toMatchObject({ sourceMinutes: 480, targetAfterMinutes: 480, exact: true });
    expect(plan.updates).toEqual([{ table: "tk_time_entries", key: B, targetKey: B, set: { clock_in: T("07:20:00") } }]);
    expect(plan.differingRows[0]?.target).toEqual({ clock_in: T("07:19:29") });
    expect(f.target["tk_time_entries"]?.[0]?.["clock_in"]).toBe(T("07:19:29")); // de invoer zelf wijzigt nooit
    const kept = f.plan(null);
    expect(kept.held).toEqual([{ table: "tk_time_entries", key: A, reason: "overlap", with: B }]);
    expect(kept.toInsert).toBe(0);
  });
  it("blijft achter als ze ook na de correctie overlapt, al is het één seconde, of als de correctie haar zelf doet overlappen", () => {
    expect(setup(row(9101, "07:00:00", "07:20:01"), row(9102, "07:20:00", "15:00:00"), { clock_in: T("07:19:29") }).plan(["clock_in"]).held).toMatchObject([{ key: A, reason: "overlap", with: B }]);
    const widened = setup(row(9101, "07:00:00", "07:20:00"), row(9102, "07:10:00", "15:00:00"), { clock_in: T("07:20:00") }).plan(["clock_in"]);
    expect(widened.held).toMatchObject([{ key: A, reason: "overlap", with: B }]);
    expect(widened.inserts["tk_time_entries"]).toBeUndefined();
  });
  it("een verzoek kan niet naar een achterblijvende registratie verwijzen, en een onverklaarde bronrij blokkeert", () => {
    const f = adjacent(), R = uuid(9201), request = { id: R, employee_id: emp(1), clock_in: T("07:00:00"), clock_out: T("07:20:00"), status: "approved", reviewed_by: null, approved_entry_id: A };
    f.exp.tables["time_entry_requests"] = [request]; f.target["tk_time_entry_requests"] = [{ ...request, status: "pending", approved_entry_id: null, tenant_id: "t" }];
    const decide = (clock: boolean) => planCutover({ exp: f.exp, target: f.target, decisions: { keepTarget: clock ? [] : [KEY], users: {}, useSource: { [`tk_time_entry_requests:${R}`]: ["approved_entry_id", "status"], ...(clock ? { [KEY]: ["clock_in"] } : {}) } } });
    expect(decide(true)).toMatchObject({ blockers: [], waits: [{ table: "tk_time_entry_requests", key: R, parent: "tk_time_entries", parentKey: A }] });
    expect(decide(false).blockers.join()).toMatch(/approved_entry_id verwijst naar .* en die rij komt niet over/);
    f.exp.tables["time_entry_requests"] = [{ ...request, id: uuid(9202), approved_entry_id: uuid(9999) }]; f.target["tk_time_entry_requests"] = [];
    expect(f.plan(["clock_in"]).blockers.join()).toMatch(/tk_time_entry_requests: 1 rij\(en\) uit de oude tikklok hebben geen verklaring/);
  });
});
