import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0283_sick_notes_and_leave_flow.sql?raw";
import zonderBriefje from "../../drizzle/migrations/0284_sick_report_without_note.sql?raw";
import { lateNoteDate } from "@/lib/tikklok/leave";
import tables from "./fixtures/tikklok-tables.sql?raw";

// De echte databankregels op een losse testdatabank met twee bedrijven. Alle personen en briefjes zijn verzonnen.
const HOME = "00000000-0000-4000-8000-000000000101", OTHER = "00000000-0000-4000-8000-000000000102";
const ADMIN = "00000000-0000-4000-8000-0000000000a0", OTHER_ADMIN = "00000000-0000-4000-8000-0000000000a1", TECH = "00000000-0000-4000-8000-0000000000a2";
const E1 = "01000000-0000-4000-8000-000000000001", FOREIGN = "01000000-0000-4000-8000-000000000008", CONTRACTOR = "01000000-0000-4000-8000-000000000003", GONE = "01000000-0000-4000-8000-000000000004", BOSS = "01000000-0000-4000-8000-000000000005";
const uid = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Row = Record<string, unknown>;
let pg: PGlite;
const q = async <T = Row>(sql: string, args: unknown[] = []) => (await pg.query<T>(sql, args)).rows;
const as = async (user: string, tenant: string, sql: string) => {
  await pg.exec(`SELECT set_config('test.uid','${user}',false), set_config('test.tenant','${tenant}',false); SET ROLE authenticated`);
  try { return await q(sql); } finally { await pg.exec("RESET ROLE"); }
};
const file = (n: number) => ({ path: `${E1}/ziektebriefje/${n}.pdf`, name: `briefje-${n}.pdf`, mime: "application/pdf", size: 100, sha256: String(n).repeat(64).slice(0, 64) });
const submit = async (id: number, type: string, start: string, end: string, over: { employee?: string; hours?: number; available?: number; doc?: unknown } = {}) =>
  (await q<{ r: Row }>("SELECT public.tk_submit_leave_request($1,$2,$3,$4,$5,$6,NULL,$7,$8) AS r", [uid(id), over.employee ?? E1, type, start, end, over.hours ?? null, over.available ?? null, over.doc ? JSON.stringify(over.doc) : null]))[0]!.r;
const sick = (id: number, start: string, end: string, doc = id, employee = E1) => submit(id, "sick", start, end, { doc: file(doc), employee });
const review = async (id: number, action = "approve", confirmed = false, admin = ADMIN) => (await q<{ r: Row }>("SELECT public.tk_review_leave_request($1,$2,NULL,$3,$4) AS r", [uid(id), action, admin, confirmed]))[0]!.r;
const absences = async () => (await q<{ t: string; a: string; b: string }>("SELECT absence_type t, starts_on::text a, ends_on::text b FROM public.tk_employee_absences ORDER BY starts_on, created_at")).map((r) => [r.t, r.a, r.b]);
const count = async (table: string) => Number((await q<{ n: string }>(`SELECT count(*)::text n FROM public.${table}`))[0]!.n);

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`SET timezone='UTC'; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TYPE public.app_role AS ENUM ('admin','technician');
    CREATE TABLE public.tenants(id uuid PRIMARY KEY); INSERT INTO public.tenants VALUES ('${HOME}'),('${OTHER}');
    CREATE TABLE public.user_roles(user_id uuid, role public.app_role, tenant_id uuid);
    INSERT INTO public.user_roles VALUES ('${ADMIN}','admin','${HOME}'),('${OTHER_ADMIN}','admin','${OTHER}'),('${TECH}','technician','${HOME}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles x WHERE x.user_id=u AND x.role=r) $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.home_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.tenant_id := coalesce(NEW.tenant_id, public.current_tenant_id()); RETURN NEW; END $$;
    ${tables} CREATE TABLE public.tk_employee_document_shares(document_id uuid PRIMARY KEY REFERENCES public.tk_employee_documents(id) ON DELETE CASCADE, shared_by uuid, shared_at timestamptz DEFAULT now(), tenant_id uuid); ${migration} ${zonderBriefje}`);
}, 60_000);
beforeEach(async () => {
  await pg.exec(`TRUNCATE public.tk_leave_request_documents, public.tk_employee_documents, public.tk_leave_requests, public.tk_employee_absences, public.tk_time_entries, public.tk_payroll_runs, public.tk_employee_profiles, public.tk_employees CASCADE;
    INSERT INTO public.tk_employees(id,name,pin,active,user_id,tenant_id) VALUES ('${E1}','Test Een','x',true,'${TECH}','${HOME}'),('${FOREIGN}','Ander bedrijf','x',true,NULL,'${OTHER}'),('${CONTRACTOR}','Test Aannemer','x',true,NULL,'${HOME}'),('${GONE}','Test Weg','x',false,NULL,'${HOME}'),('${BOSS}','Test Beheerder','x',true,'${ADMIN}','${HOME}');
    INSERT INTO public.tk_employee_profiles(employee_id,is_contractor,employment_start_date,tenant_id) VALUES ('${E1}',false,'2026-01-01','${HOME}'),('${CONTRACTOR}',true,NULL,'${HOME}');`);
});
afterAll(async () => { await pg.close(); });

describe("ziektebriefje indienen", () => {
  it("bewaart document en periode samen; twee keer hetzelfde versturen maakt niets dubbel", async () => {
    expect(await sick(1, "2027-01-04", "2027-01-06")).toMatchObject({ status: "pending", stored: true });
    expect(await sick(1, "2027-01-04", "2027-01-06")).toMatchObject({ stored: false }); // zelfde formulier opnieuw
    expect(await sick(2, "2027-01-04", "2027-01-06", 1)).toMatchObject({ id: uid(1), stored: false }); // zelfde bestand, nieuw formulier
    expect([await count("tk_leave_requests"), await count("tk_employee_documents")]).toEqual([1, 1]);
    // Een tweede foto voor dezelfde periode hoort bij dezelfde aanvraag; het eerste bewijs blijft.
    expect(await sick(3, "2027-01-04", "2027-01-06")).toMatchObject({ id: uid(1), stored: true });
    expect([await count("tk_leave_requests"), await count("tk_employee_documents"), await count("tk_leave_request_documents")]).toEqual([1, 2, 2]);
    expect(await absences()).toEqual([]);
  });
  it("weigert foute datums, een onderaannemer en een inactieve medewerker zonder iets te bewaren", async () => {
    await expect(sick(1, "2027-01-06", "2027-01-04")).rejects.toThrow("TKL_DATES");
    await expect(sick(1, "2025-12-31", "2026-01-02")).rejects.toThrow("TKL_BEFORE_START");
    await expect(sick(1, "2027-01-04", "2027-01-04", 1, CONTRACTOR)).rejects.toThrow("TKL_CONTRACTOR");
    await expect(sick(1, "2027-01-04", "2027-01-04", 1, GONE)).rejects.toThrow("TKL_NOT_ACTIVE");
    await expect(submit(1, "vacation", "2027-01-04", "2027-01-04", { doc: file(1) })).rejects.toThrow("TKL_TYPE");
    expect([await count("tk_leave_requests"), await count("tk_employee_documents")]).toEqual([0, 0]);
  });
});

describe("ziek melden zonder briefje", () => {
  const report = (id: number, start: string, end: string, employee = E1) => submit(id, "sick", start, end, { employee });
  const requests = () => q("SELECT id, starts_on::text a, ends_on::text b, status FROM public.tk_leave_requests ORDER BY created_at, id");
  it("wacht op de beheerder; het briefje, een vervanging en een verlenging horen bij dezelfde melding", async () => {
    expect(await report(1, "2027-01-01", "2027-01-04")).toMatchObject({ id: uid(1), status: "pending", stored: true, extended: false });
    expect(await absences()).toEqual([]);
    expect(await report(1, "2027-01-01", "2027-01-04")).toMatchObject({ stored: false });
    expect(await report(2, "2027-01-02", "2027-01-03")).toMatchObject({ id: uid(1), stored: false }); // op een ander toestel
    expect(await sick(3, "2027-01-01", "2027-01-04")).toMatchObject({ id: uid(1), stored: true, extended: false });
    expect(await sick(4, "2027-01-01", "2027-01-06", 3)).toMatchObject({ id: uid(1), stored: false, extended: true, from: "2027-01-01", to: "2027-01-06" }); // zelfde bestand, langere periode
    expect(await sick(5, "2027-01-07", "2027-01-08")).toMatchObject({ id: uid(1), stored: true, extended: true }); // aansluitend
    expect(await report(1, "2027-01-01", "2027-01-04")).toMatchObject({ id: uid(1), stored: false }); // oud formulier opnieuw
    expect(await requests()).toEqual([{ id: uid(1), a: "2027-01-01", b: "2027-01-08", status: "pending" }]);
    expect([await count("tk_employee_documents"), await count("tk_employee_document_shares")]).toEqual([2, 2]);
    await review(1);
    expect(await absences()).toEqual([["sick", "2027-01-01", "2027-01-08"]]);
  });
  it("registreert ook zonder briefje, laat een beoordeelde periode ongemoeid en boekt bij langer ziek alleen de extra dagen", async () => {
    await report(1, "2027-01-04", "2027-01-05"); await review(1);
    expect((await q("SELECT notes FROM public.tk_employee_absences"))[0]).toEqual({ notes: "Ziekmelding door de medewerker, zonder briefje" });
    expect(await report(2, "2027-01-04", "2027-01-08")).toMatchObject({ id: uid(2), status: "pending", stored: true });
    await review(2);
    expect(await absences()).toEqual([["sick", "2027-01-04", "2027-01-05"], ["sick", "2027-01-06", "2027-01-08"]]);
    expect((await requests())[0]).toMatchObject({ a: "2027-01-04", b: "2027-01-05", status: "approved" });
  });
  it("maakt geen tweede melding voor ziekte die de beheerder al registreerde, en na een afwijzing wel een nieuwe", async () => {
    await pg.exec(`INSERT INTO public.tk_employee_absences(employee_id,absence_type,starts_on,ends_on,status,tenant_id) VALUES ('${E1}','sick','2027-01-04','2027-01-06','approved','${HOME}')`);
    expect(await report(1, "2027-01-04", "2027-01-06")).toMatchObject({ id: null, status: "approved", stored: false });
    expect(await count("tk_leave_requests")).toBe(0);
    await report(2, "2027-02-01", "2027-02-02"); await review(2, "reject");
    await expect(report(2, "2027-02-01", "2027-02-02")).rejects.toThrow("TKL_CONFLICT");
    expect(await report(3, "2027-02-01", "2027-02-02")).toMatchObject({ id: uid(3), stored: true });
  });
  it("attest van 2 februari na loonbetaling op 1 februari: één keer bewaard bij de goedgekeurde melding van 6 januari, loon en ziektedag ongewijzigd", async () => {
    const at = (sql: string) => pg.exec(`ALTER TABLE public.tk_leave_request_documents DISABLE TRIGGER USER; ${sql}; ALTER TABLE public.tk_leave_request_documents ENABLE TRIGGER USER`);
    const links = () => q<{ file_sha256: string; created_at: string }>("SELECT file_sha256, to_json(created_at)#>>'{}' AS created_at FROM public.tk_leave_request_documents");
    await report(1, "2027-01-06", "2027-01-06"); await review(1);
    await at(`UPDATE public.tk_leave_requests SET created_at='2027-01-06T08:00Z', reviewed_at='2027-01-07T08:00Z';
      INSERT INTO public.tk_payroll_runs(employee_id,period_month,status,gross,paid_at,tenant_id) VALUES ('${E1}','2027-01-01','employee',1000,'2027-02-01T12:00Z','${HOME}')`);
    const before = [await q("SELECT * FROM public.tk_payroll_runs"), await q("SELECT * FROM public.tk_leave_requests"), await absences()];
    expect(await sick(2, "2027-01-06", "2027-01-06")).toMatchObject({ id: uid(1), status: "approved", stored: true });
    await at("UPDATE public.tk_leave_request_documents SET created_at='2027-02-02T08:00Z'");
    expect(lateNoteDate(await links(), await links(), "2027-02-01T12:00:00+00:00")).toBe("2027-02-02");
    expect(await sick(3, "2027-01-06", "2027-01-06", 2)).toMatchObject({ id: uid(1), stored: false });
    expect([(await links()).length, await count("tk_employee_documents"), await count("tk_leave_requests")]).toEqual([1, 1, 1]);
    expect([await q("SELECT * FROM public.tk_payroll_runs"), await q("SELECT * FROM public.tk_leave_requests"), await absences()]).toEqual(before);
    expect(await as(TECH, HOME, "SELECT * FROM public.tk_leave_request_documents")).toEqual([]);
    expect(await as(OTHER_ADMIN, OTHER, "SELECT * FROM public.tk_leave_request_documents")).toEqual([]);
    expect(await as(ADMIN, HOME, "SELECT * FROM public.tk_leave_request_documents")).toHaveLength(1);
  });
  it("meldt gewerkte uren en betaald loon, en wijzigt het betaalde loon niet", async () => {
    await pg.exec(`INSERT INTO public.tk_time_entries(employee_id,clock_in,clock_out,tenant_id) VALUES ('${E1}','2026-12-31T07:00Z','2026-12-31T09:00Z','${HOME}');
      INSERT INTO public.tk_payroll_runs(employee_id,period_month,status,gross,paid_at,tenant_id) VALUES ('${E1}','2026-12-01','employee',1000,now(),'${HOME}');`);
    const before = await q("SELECT * FROM public.tk_payroll_runs");
    expect((await report(1, "2026-12-31", "2027-01-04"))["conflicts"]).toMatchObject({ workedDays: ["2026-12-31"], paidMonths: ["2026-12"] });
    expect(await review(1)).toMatchObject({ ok: false });
    await review(1, "approve", true);
    expect(await q("SELECT * FROM public.tk_payroll_runs")).toEqual(before);
  });
  it("blijft gesloten voor een onderaannemer, een inactieve medewerker en een rechtstreekse oproep", async () => {
    await expect(report(1, "2027-01-04", "2027-01-04", CONTRACTOR)).rejects.toThrow("TKL_CONTRACTOR");
    await expect(report(1, "2027-01-04", "2027-01-04", GONE)).rejects.toThrow("TKL_NOT_ACTIVE");
    await expect(as(TECH, HOME, `SELECT public.tk_submit_leave_request('${uid(9)}','${E1}','sick','2027-01-04','2027-01-04',NULL,NULL)`)).rejects.toThrow(/permission denied/);
  });
});

describe("beoordelen", () => {
  it("een verlenging boekt alleen de nieuwe ziektedagen, ook rond al geregistreerde dagen", async () => {
    await sick(1, "2027-01-04", "2027-01-06"); await review(1);
    await sick(2, "2027-01-02", "2027-01-08"); await review(2);
    expect(await absences()).toEqual([["sick", "2027-01-02", "2027-01-03"], ["sick", "2027-01-04", "2027-01-06"], ["sick", "2027-01-07", "2027-01-08"]]);
    // Een nieuw briefje binnen een al beoordeelde periode hoort bij dat dossier en vraagt geen nieuwe beoordeling.
    expect(await sick(3, "2027-01-05", "2027-01-06")).toMatchObject({ id: uid(1), status: "approved", stored: true, extended: false });
    expect([await count("tk_employee_absences"), await count("tk_leave_requests")]).toEqual([3, 2]);
    expect((await q("SELECT 1 FROM public.tk_leave_requests WHERE status='approved' AND absence_id IS NULL"))).toEqual([]);
    await expect(review(2)).rejects.toThrow("TKL_DONE");
  });
  it("waarschuwt eerst bij gewerkte uren en betaald loon, en laat het betaalde loon en de registratie ongemoeid", async () => {
    // 23:30–00:30 Belgische wintertijd raakt beide kalenderdagen; een registratie die om middernacht stopt niet de volgende.
    await pg.exec(`INSERT INTO public.tk_time_entries(employee_id,clock_in,clock_out,tenant_id) VALUES ('${E1}','2026-12-30T22:30:00Z','2026-12-30T23:30:00Z','${HOME}'),('${E1}','2027-01-01T20:00:00Z','2027-01-01T23:00:00Z','${HOME}');
      INSERT INTO public.tk_payroll_runs(employee_id,period_month,status,gross,paid_at,tenant_id) VALUES ('${E1}','2026-12-01','employee',1000,now(),'${HOME}');`);
    const before = [await q("SELECT * FROM public.tk_payroll_runs"), await q("SELECT * FROM public.tk_time_entries ORDER BY clock_in")];
    await sick(1, "2026-12-30", "2027-01-02");
    expect(await review(1)).toEqual({ ok: false, conflicts: { workedDays: ["2026-12-30", "2026-12-31", "2027-01-01"], paidMonths: ["2026-12"], absences: [] } });
    expect(await absences()).toEqual([]);
    expect(await review(1, "approve", true)).toEqual({ ok: true });
    expect(await absences()).toEqual([["sick", "2026-12-30", "2027-01-02"]]);
    expect([await q("SELECT * FROM public.tk_payroll_runs"), await q("SELECT * FROM public.tk_time_entries ORDER BY clock_in")]).toEqual(before);
  });
  it("volgt ook bij de zomeruurwissel de Belgische kalenderdag", async () => {
    // 28 maart 2027: 23:30 tot 00:30 zomertijd = 21:30Z–22:30Z.
    await pg.exec(`INSERT INTO public.tk_time_entries(employee_id,clock_in,clock_out,tenant_id) VALUES ('${E1}','2027-03-28T21:30:00Z','2027-03-28T22:30:00Z','${HOME}')`);
    expect((await q<{ r: Row }>("SELECT public.tk_leave_conflicts($1,'sick','2027-03-27','2027-03-30') r", [E1]))[0]!.r["workedDays"]).toEqual(["2027-03-28", "2027-03-29"]);
  });
  it("laat niemand zijn eigen aanvraag of die van een ander bedrijf beoordelen", async () => {
    await submit(1, "vacation", "2027-02-01", "2027-02-02", { employee: BOSS });
    await expect(review(1)).rejects.toThrow("TKL_SELF");
    await submit(2, "vacation", "2027-02-01", "2027-02-02");
    await expect(review(2, "approve", false, OTHER_ADMIN)).rejects.toThrow("TKL_NOT_FOUND");
    await expect(review(2, "approve", false, TECH)).rejects.toThrow("TKL_NOT_FOUND");
    await review(2, "reject");
    expect(await absences()).toEqual([]);
  });
});

describe("verlof", () => {
  it("weigert een overlappende aanvraag en meer recuperatie dan er samen openstaat", async () => {
    await submit(1, "vacation", "2027-02-01", "2027-02-03");
    await expect(submit(2, "unpaid", "2027-02-03", "2027-02-04")).rejects.toThrow("TKL_OVERLAP");
    await submit(3, "overtime_recovery", "2027-02-10", "2027-02-10", { hours: 3, available: 300 });
    await expect(submit(4, "overtime_recovery", "2027-02-11", "2027-02-11", { hours: 2.5, available: 300 })).rejects.toThrow("TKL_BALANCE");
    await submit(5, "overtime_recovery", "2027-02-11", "2027-02-11", { hours: 2, available: 300 });
    await review(1);
    await expect(submit(6, "vacation", "2027-02-02", "2027-02-02")).rejects.toThrow("TKL_OVERLAP");
  });
});

describe("afscherming", () => {
  it("toont koppelingen alleen aan de beheerder van het eigen bedrijf en laat niemand rechtstreeks schrijven of beoordelen", async () => {
    await sick(1, "2027-01-04", "2027-01-06");
    const all = "SELECT document_id FROM public.tk_leave_request_documents";
    expect(await as(ADMIN, HOME, all)).toHaveLength(1);
    expect(await as(OTHER_ADMIN, OTHER, all)).toHaveLength(0);
    expect(await as(TECH, HOME, all)).toHaveLength(0);
    await expect(as(ADMIN, HOME, "DELETE FROM public.tk_leave_request_documents")).rejects.toThrow(/permission denied/);
    await expect(as(TECH, HOME, `SELECT public.tk_review_leave_request('${uid(1)}','approve',NULL,'${ADMIN}',true)`)).rejects.toThrow(/permission denied/);
    await expect(as(TECH, HOME, `SELECT public.tk_submit_leave_request('${uid(9)}','${FOREIGN}','vacation','2027-01-04','2027-01-04',NULL,NULL)`)).rejects.toThrow(/permission denied/);
  });
  it("weigert een briefje van iemand anders te koppelen en het bewijs los te verwijderen", async () => {
    await sick(1, "2027-01-04", "2027-01-06"); await sick(2, "2027-01-04", "2027-01-04", 2, FOREIGN);
    const doc = (await q<{ document_id: string }>(`SELECT document_id FROM public.tk_leave_request_documents WHERE employee_id='${FOREIGN}'`))[0]!.document_id;
    await expect(pg.exec(`INSERT INTO public.tk_leave_request_documents VALUES ('${uid(1)}','${doc}','${E1}',repeat('a',64),now(),'${HOME}')`)).rejects.toThrow(/geweigerd/);
    await expect(pg.exec(`DELETE FROM public.tk_employee_documents WHERE id='${doc}'`)).rejects.toThrow(/foreign key/);
    await expect(pg.exec(`DELETE FROM public.tk_leave_requests WHERE id='${uid(1)}'`)).rejects.toThrow(/foreign key/);
  });
});
