/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0285_time_corrections_and_forgotten_clock.sql?raw";
import writer from "../../drizzle/migrations/0270_tikklok_cutover_bound_proof_and_review.sql?raw";
import { hourRequestSchema } from "@/lib/tikklok/dossier";
import { submitHourRequest } from "@/lib/tikklok/dossier.server";
import { reviewTimeRequest, saveTimeChange } from "@/lib/tikklok/clock-edit.server";
import { timeChangeSchema } from "@/lib/tikklok/clock-edit";
import tables from "./fixtures/tikklok-tables.sql?raw";

// De echte databankregels op een losse testdatabank met twee bedrijven. Alle personen en uren zijn verzonnen.
const HOME = "00000000-0000-4000-8000-000000000101", OTHER = "00000000-0000-4000-8000-000000000102";
const ADMIN = "00000000-0000-4000-8000-0000000000a0", OTHER_ADMIN = "00000000-0000-4000-8000-0000000000a1", TECH = "00000000-0000-4000-8000-0000000000a2";
const E1 = "01000000-0000-4000-8000-000000000001", FOREIGN = "01000000-0000-4000-8000-000000000008", CONTRACTOR = "01000000-0000-4000-8000-000000000003", GONE = "01000000-0000-4000-8000-000000000004";
const uid = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
type Row = Record<string, any>;
let pg: PGlite;
const q = async <T = Row>(sql: string, args: unknown[] = []) => (await pg.query<T>(sql, args)).rows;
/** De verbinding van de server: dezelfde functies, als de serverrol. */
const db = {
  rpc: async (fn: string, args: Row) => {
    const keys = Object.keys(args);
    await pg.exec("SET ROLE service_role");
    try { return { data: (await q(`SELECT public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(",")}) AS r`, Object.values(args)))[0]!["r"], error: null }; }
    catch (e) { return { data: null, error: { message: e instanceof Error ? e.message : String(e) } }; } finally { await pg.exec("RESET ROLE"); }
  },
};
const entries = async (employee = E1) => q("SELECT id, to_char(clock_in AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI') i, to_char(clock_out AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI') o FROM public.tk_time_entries WHERE employee_id=$1 ORDER BY clock_in", [employee]);
const logs = async () => q("SELECT action, reason, actor, before_row, after_row, request_id, effects FROM public.tk_time_entry_changes ORDER BY created_at, id");
const put = async (n: number, from: string, to: string | null, employee = E1, tenant = HOME) => { await q("INSERT INTO public.tk_time_entries(id,employee_id,clock_in,clock_out,tenant_id) VALUES ($1,$2,$3,$4,$5)", [uid(n), employee, from, to, tenant]); };
const shown = async (n: number) => { const r = (await q("SELECT clock_in::text i, clock_out::text o FROM public.tk_time_entries WHERE id=$1", [uid(n)]))[0]!; return { id: uid(n), clockIn: r["i"], clockOut: r["o"] }; };
const save = (change: object, reason = "Vergeten te tikken", { actor = ADMIN, confirmed = false } = {}) => saveTimeChange(db, actor, timeChangeSchema.parse({ employeeId: E1, ...change }), reason, confirmed);
const add = (day: string, start: string, end: string, over = {}) => ({ action: "add", day, start, end, ...over });
const ask = (n: number, day: string, start: string, end: string, over: Row = {}, employee = E1) => submitHourRequest({ db, employee: { id: employee } } as any, hourRequestSchema.parse({ id: uid(n), day, start, end, note: "vergeten", ...over }));
const review = (n: number, approve = true, over: { actor?: string; confirmed?: boolean; note?: string } = {}) => reviewTimeRequest(db, over.actor ?? ADMIN, { id: uid(n), approve, note: over.note ?? "", confirmed: over.confirmed ?? false });

beforeAll(async () => {
  pg = new PGlite();
  const from = writer.indexOf("CREATE FUNCTION public.tk_single_clock_writer()"), until = writer.indexOf("EXECUTE FUNCTION public.tk_single_clock_writer();") + 50;
  await pg.exec(`SET timezone='UTC'; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE TYPE public.app_role AS ENUM ('admin','technician');
    CREATE TABLE public.tenants(id uuid PRIMARY KEY, status text DEFAULT 'open'); INSERT INTO public.tenants VALUES ('${HOME}'),('${OTHER}');
    CREATE TABLE public.user_roles(user_id uuid, role public.app_role, tenant_id uuid);
    INSERT INTO public.user_roles VALUES ('${ADMIN}','admin','${HOME}'),('${OTHER_ADMIN}','admin','${OTHER}'),('${TECH}','technician','${HOME}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.user_roles x WHERE x.user_id=u AND x.role=r) $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.home_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.tenant_id := coalesce(NEW.tenant_id, public.current_tenant_id()); RETURN NEW; END $$;
    ${tables}
    CREATE TABLE IF NOT EXISTS public.tk_clock_settings(tenant_id uuid PRIMARY KEY, clock_writer text);
    CREATE TABLE IF NOT EXISTS public.tk_monthly_report_jobs(employee_id uuid, report_month date, status text, tenant_id uuid);
    ALTER TABLE public.tk_time_entry_requests DROP CONSTRAINT IF EXISTS tk_time_entry_requests_employee_id_fkey, DROP CONSTRAINT IF EXISTS tk_time_entry_requests_approved_entry_id_fkey; ALTER TABLE public.tk_time_entry_requests ADD FOREIGN KEY (employee_id) REFERENCES public.tk_employees(id) ON DELETE CASCADE, ADD FOREIGN KEY (approved_entry_id) REFERENCES public.tk_time_entries(id) ON DELETE SET NULL;
    ALTER TABLE public.tk_time_entries DROP CONSTRAINT IF EXISTS tk_time_entries_employee_id_fkey; ALTER TABLE public.tk_time_entries ADD FOREIGN KEY (employee_id) REFERENCES public.tk_employees(id) ON DELETE CASCADE;
    ${writer.slice(from, until)} ${migration}`);
}, 60_000);
beforeEach(async () => {
  await pg.exec(`RESET ROLE; ALTER TABLE public.tk_time_entry_changes DISABLE TRIGGER USER; TRUNCATE public.tk_time_entry_changes; ALTER TABLE public.tk_time_entry_changes ENABLE TRIGGER USER;
    DELETE FROM public.tk_clock_settings; INSERT INTO public.tk_clock_settings(tenant_id,clock_writer) VALUES ('${HOME}','integrated');
    TRUNCATE public.tk_time_entry_request_targets, public.tk_time_entry_requests, public.tk_time_entries, public.tk_payroll_runs, public.tk_overtime_adjustments, public.tk_monthly_report_jobs, public.tk_employee_profiles, public.tk_employees CASCADE;
    INSERT INTO public.tk_employees(id,name,pin,active,user_id,tenant_id) VALUES ('${E1}','Test Een','x',true,'${TECH}','${HOME}'),('${FOREIGN}','Ander bedrijf','x',true,NULL,'${OTHER}'),('${CONTRACTOR}','Test Aannemer','x',true,NULL,'${HOME}'),('${GONE}','Test Weg','x',false,NULL,'${HOME}');
    INSERT INTO public.tk_employee_profiles(employee_id,is_contractor,employment_start_date,tenant_id) VALUES ('${E1}',false,'2026-01-01','${HOME}'),('${CONTRACTOR}',true,NULL,'${HOME}');`);
});
afterAll(async () => { await pg.close(); });

describe("de beheerder verbetert uren", () => {
  it("voegt een vergeten registratie toe voor een werknemer en een onderaannemer, met reden, wie en wat in het logboek", async () => {
    await save(add("2026-06-02", "08:00", "16:30"));
    await save({ ...add("2026-06-02", "22:00", "02:00"), employeeId: CONTRACTOR });
    expect(await entries()).toMatchObject([{ i: "2026-06-02 06:00", o: "2026-06-02 14:30" }]);
    expect(await entries(CONTRACTOR)).toMatchObject([{ i: "2026-06-02 20:00", o: "2026-06-03 00:00" }]);
    expect(await logs()).toMatchObject([{ action: "add", actor: ADMIN, reason: "Vergeten te tikken", before_row: null, after_row: { employee_id: E1, tenant_id: HOME } }, { action: "add" }]);
  });
  it("wijzigt precies één registratie, houdt de seconden van het onveranderde uur en bewaart de toestand ervoor en erna", async () => {
    await put(1, "2026-06-02T06:00:23.456789Z", "2026-06-02T14:30:00Z");
    await put(2, "2026-06-03T06:00:00Z", "2026-06-03T14:30:00Z");
    await save({ action: "change", entry: await shown(1), day: "2026-06-02", start: "08:00", end: "17:00" }, "Langer gewerkt");
    expect((await shown(1)).clockIn).toContain("06:00:23.456789");
    expect((await entries()).map((e) => e["o"])).toEqual(["2026-06-02 15:00", "2026-06-03 14:30"]);
    const [log] = await logs();
    expect(log).toMatchObject({ action: "change", reason: "Langer gewerkt" });
    expect([Date.parse(log!["before_row"].clock_out), Date.parse(log!["after_row"].clock_out)]).toEqual([Date.parse("2026-06-02T14:30:00Z"), Date.parse("2026-06-02T15:00:00Z")]);
    await save({ action: "delete", entry: await shown(2) }, "Dubbel geregistreerd");
    expect(await entries()).toHaveLength(1);
    expect((await logs())[1]).toMatchObject({ action: "delete", after_row: null, before_row: { id: uid(2) } });
  });
  it("vraagt altijd een reden en weigert onmogelijke, toekomstige of te lange tijd", async () => {
    await expect(save(add("2026-06-02", "08:00", "16:00"), "  ")).rejects.toThrow("reden");
    await expect(save(add("2099-06-02", "08:00", "16:00"))).rejects.toThrow("toekomst");
    await expect(save(add("2026-06-02", "08:00", "08:00"))).rejects.toThrow("gelijk");
    await expect(save(add("2026-06-02", "08:00", "09:00", { nextDay: true }))).rejects.toThrow("24 uur");
    await expect(save(add("2026-03-29", "02:30", "08:00"))).rejects.toThrow("zomertijd");
    expect([await entries(), await logs()]).toEqual([[], []]);
  });
  it("gokt niet bij het dubbele uur van de wintertijd", async () => {
    await expect(save(add("2026-10-25", "02:30", "06:00"))).rejects.toThrow("twee keer");
    await save(add("2026-10-25", "02:30", "06:00", { startFold: "winter" }));
    expect(await entries()).toMatchObject([{ i: "2026-10-25 01:30", o: "2026-10-25 05:00" }]);
  });
  it("weigert een nieuwe of grotere overlapping, maar laat een bestaande kleiner maken", async () => {
    await put(1, "2026-06-02T06:00:00Z", "2026-06-02T12:00:00Z");
    await expect(save(add("2026-06-02", "13:00", "18:00"))).rejects.toThrow("overlapt");
    await expect(save(add("2026-06-02", "08:00", "14:00"))).rejects.toThrow("overlapt"); // twee keer klikken
    await save(add("2026-06-02", "14:00", "18:00")); // sluit exact aan
    await put(2, "2026-06-02T10:00:00Z", "2026-06-02T13:00:00Z");
    await expect(save({ action: "change", entry: await shown(1), day: "2026-06-02", start: "08:00", end: "14:30" })).rejects.toThrow("overlapt");
    await save({ action: "change", entry: await shown(1), day: "2026-06-02", start: "08:00", end: "13:00" });
    expect((await entries())[0]).toMatchObject({ o: "2026-06-02 11:00" });
  });
  it("weigert een ander bedrijf, een verkeerde medewerker, een gewone login en een intussen gewijzigde registratie", async () => {
    await put(1, "2026-06-02T06:00:00Z", "2026-06-02T12:00:00Z"); await put(8, "2026-06-02T06:00:00Z", "2026-06-02T12:00:00Z", FOREIGN, OTHER);
    const change = async (n: number) => ({ action: "change", entry: await shown(n), day: "2026-06-02", start: "08:00", end: "13:00" });
    for (const actor of [OTHER_ADMIN, TECH]) await expect(save(await change(1), "x reden", { actor })).rejects.toThrow("niet gevonden");
    await expect(save({ ...(await change(8)), employeeId: FOREIGN })).rejects.toThrow("niet gevonden");
    await expect(save(await change(8))).rejects.toThrow("niet gevonden"); // rij van een ander, eigen medewerker
    await expect(save({ ...(await change(1)), employeeId: CONTRACTOR })).rejects.toThrow("niet gevonden");
    await expect(save({ ...add("2026-06-04", "08:00", "09:00"), employeeId: FOREIGN })).rejects.toThrow("niet gevonden");
    const old = await change(1);
    await q("UPDATE public.tk_time_entries SET clock_out='2026-06-02T12:30:00Z' WHERE id=$1", [uid(1)]);
    await expect(save(old)).rejects.toThrow("intussen gewijzigd");
    expect(await logs()).toEqual([]);
  });
  it("raakt betaald loon en afboekingen nooit en vraagt eerst een bevestiging", async () => {
    await q("INSERT INTO public.tk_payroll_runs(employee_id,period_month,status,paid_at,gross,tenant_id) VALUES ($1,'2026-06-01','final',now(),1000,$2),($1,'2026-07-01','draft',NULL,900,$2)", [E1, HOME]);
    await q("INSERT INTO public.tk_overtime_adjustments(employee_id,source_week,adjustment_type,minutes,tenant_id) VALUES ($1,'2026-08-03','paid',60,$2)", [E1, HOME]);
    const before = [await q("SELECT * FROM public.tk_payroll_runs ORDER BY period_month"), await q("SELECT * FROM public.tk_overtime_adjustments")];
    await expect(save(add("2026-06-02", "08:00", "16:00"))).rejects.toThrow("juni 2026 is al betaald");
    await expect(save(add("2026-08-05", "08:00", "16:00"))).rejects.toThrow("uitbetaald of teruggenomen");
    // Nachtwerk op de maandgrens raakt ook de betaalde maand.
    await expect(save(add("2026-05-31", "22:00", "02:00"))).rejects.toThrow("al betaald");
    expect(await entries()).toEqual([]);
    await save(add("2026-07-02", "08:00", "16:00")); // alleen een bewaarde, nog niet betaalde berekening
    await save(add("2026-06-02", "08:00", "16:00"), "Nagekeken met de medewerker", { confirmed: true });
    expect((await logs())[1]).toMatchObject({ effects: { paidMonths: ["2026-06"] } });
    expect([await q("SELECT * FROM public.tk_payroll_runs ORDER BY period_month"), await q("SELECT * FROM public.tk_overtime_adjustments")]).toEqual(before);
  });
  it("laat de oude tikklok de enige schrijver zolang die de klok is; alleen een open registratie kan dicht", async () => {
    await put(1, "2026-06-02T06:00:00Z", "2026-06-02T12:00:00Z"); await put(2, "2026-06-03T06:00:00Z", null);
    await pg.exec("UPDATE public.tk_clock_settings SET clock_writer='standalone'");
    await expect(save(add("2026-06-04", "08:00", "16:00"))).rejects.toThrow("oude tikklok");
    await expect(save({ action: "delete", entry: await shown(1) })).rejects.toThrow("oude tikklok");
    await expect(save({ action: "change", entry: await shown(2), day: "2026-06-03", start: "07:00", end: "16:00" })).rejects.toThrow("oude tikklok");
    await save({ action: "change", entry: await shown(2), day: "2026-06-03", start: "08:00", end: "16:00" });
    expect((await entries())[1]).toMatchObject({ o: "2026-06-03 14:00" });
  });
});

describe("vergeten te tikken aanvragen", () => {
  it("wijzigt geen uren tot de beheerder goedkeurt; twee keer versturen maakt niets dubbel", async () => {
    expect(await ask(20, "2026-06-02", "08:00", "16:00")).toEqual({ stored: true, overlaps: false });
    expect(await ask(20, "2026-06-02", "08:00", "16:00")).toEqual({ stored: false, overlaps: false });
    expect(await ask(21, "2026-06-02", "08:00", "16:00")).toEqual({ stored: false, overlaps: false });
    await expect(ask(22, "2026-06-02", "15:00", "17:00")).rejects.toThrow("loopt al een aanvraag");
    await expect(ask(23, "2099-06-02", "15:00", "17:00")).rejects.toThrow("toekomst");
    await expect(ask(24, "2025-12-31", "15:00", "17:00")).rejects.toThrow("startdatum");
    await expect(ask(25, "2026-06-02", "08:00", "16:00", {}, GONE)).rejects.toThrow("Geen actieve");
    expect([await entries(), await logs()]).toEqual([[], []]);
    expect(await review(20)).toEqual({ ok: true });
    expect(await entries()).toMatchObject([{ i: "2026-06-02 06:00", o: "2026-06-02 14:00" }]);
    expect(await logs()).toMatchObject([{ action: "add", request_id: uid(20), actor: ADMIN }]);
    await expect(review(20)).rejects.toThrow("al beoordeeld");
    await expect(ask(26, "2026-06-02", "09:00", "10:00")).rejects.toThrow("al volledig geregistreerd");
  });
  it("vult alleen het ontbrekende einduur van de eigen open registratie in, ook voor een onderaannemer", async () => {
    await put(1, "2026-06-02T06:00:10Z", null, CONTRACTOR);
    await expect(ask(30, "2026-06-02", "08:00", "16:00", { entryId: uid(1) })).rejects.toThrow("al uitgetikt"); // van iemand anders
    expect(await ask(31, "2026-06-02", "08:00", "16:00", { entryId: uid(1) }, CONTRACTOR)).toEqual({ stored: true, overlaps: false });
    expect(await entries(CONTRACTOR)).toMatchObject([{ o: null }]);
    await review(31);
    expect(await entries(CONTRACTOR)).toMatchObject([{ id: uid(1), i: "2026-06-02 06:00", o: "2026-06-02 14:00" }]);
    expect(await logs()).toMatchObject([{ action: "change", before_row: { clock_out: null } }]);
  });
  it("verzint niets wanneer de open registratie intussen dicht of verwijderd is", async () => {
    await put(1, "2026-06-02T06:00:00Z", null); await ask(30, "2026-06-02", "08:00", "16:00", { entryId: uid(1) });
    await q("UPDATE public.tk_time_entries SET clock_out='2026-06-02T13:00:00Z' WHERE id=$1", [uid(1)]);
    await expect(review(30)).rejects.toThrow("intussen uitgetikt");
    await q("DELETE FROM public.tk_time_entries");
    await expect(review(30)).rejects.toThrow("intussen uitgetikt");
    expect(await review(30, false, { note: "Was al in orde" })).toEqual({ ok: true });
    expect([await entries(), await logs()]).toEqual([[], []]);
    expect(await q("SELECT status, review_note, approved_entry_id FROM public.tk_time_entry_requests")).toEqual([{ status: "rejected", review_note: "Was al in orde", approved_entry_id: null }]);
  });
  it("keurt geen overlapping goed en laat een ander bedrijf niets beoordelen", async () => {
    await put(1, "2026-06-02T12:00:00Z", "2026-06-02T15:00:00Z");
    expect(await ask(20, "2026-06-02", "08:00", "16:00")).toEqual({ stored: true, overlaps: true });
    await expect(review(20)).rejects.toThrow("overlapt");
    for (const actor of [OTHER_ADMIN, TECH]) await expect(review(20, false, { actor })).rejects.toThrow("niet gevonden");
    expect((await q("SELECT status FROM public.tk_time_entry_requests"))[0]).toEqual({ status: "pending" });
  });
  it("vraagt ook bij goedkeuren een bevestiging wanneer het loon al betaald is", async () => {
    await q("INSERT INTO public.tk_payroll_runs(employee_id,period_month,status,paid_at,tenant_id) VALUES ($1,'2026-06-01','final',now(),$2)", [E1, HOME]);
    await ask(20, "2026-06-02", "08:00", "16:00");
    expect(await review(20)).toMatchObject({ ok: false, confirm: [expect.stringContaining("al betaald")] });
    expect(await entries()).toEqual([]);
    expect(await review(20, true, { confirmed: true })).toEqual({ ok: true });
    expect(await entries()).toHaveLength(1);
  });
});

describe("logboek en rechten", () => {
  it("is onuitwisbaar, blijft na het verwijderen van de medewerker en is alleen leesbaar voor de eigen beheerder", async () => {
    await save(add("2026-06-02", "08:00", "16:00"));
    await put(1, "2026-06-05T06:00:00Z", null); await ask(30, "2026-06-05", "08:00", "16:00", { entryId: uid(1) });
    for (const sql of ["UPDATE public.tk_time_entry_changes SET reason='anders'", "DELETE FROM public.tk_time_entry_changes", "TRUNCATE public.tk_time_entry_changes"]) await expect(pg.exec(sql)).rejects.toThrow("TKE_HISTORY");
    const as = async (user: string, tenant: string, sql: string) => {
      await pg.exec(`SELECT set_config('test.uid','${user}',false), set_config('test.tenant','${tenant}',false); SET ROLE authenticated`);
      try { return await q(sql); } finally { await pg.exec("RESET ROLE"); }
    };
    const read = "SELECT id FROM public.tk_time_entry_changes";
    expect([(await as(ADMIN, HOME, read)).length, (await as(OTHER_ADMIN, OTHER, read)).length, (await as(TECH, HOME, read)).length]).toEqual([1, 0, 0]);
    for (const fn of ["tk_admin_time_entry(NULL,'add',NULL,NULL,NULL,NULL,'abc',NULL,NULL,true)", "tk_review_time_entry_request(NULL,NULL,'approve','',true)", "tk_submit_time_entry_request(NULL,NULL,NULL,NULL,'',NULL)", "tk_time_entry_check(NULL,'add',NULL,NULL,NULL,NULL,NULL,NULL)"])
      await expect(as(ADMIN, HOME, `SELECT public.${fn}`)).rejects.toThrow("permission denied");
    await pg.exec("SET ROLE service_role");
    await expect(pg.exec("INSERT INTO public.tk_time_entry_changes(employee_id,entry_id,action,reason,actor,after_row) VALUES (gen_random_uuid(),gen_random_uuid(),'add','abc',gen_random_uuid(),'{}')")).rejects.toThrow("permission denied");
    await pg.exec("RESET ROLE");
    await q("DELETE FROM public.tk_employee_profiles WHERE employee_id=$1", [E1]); await q("DELETE FROM public.tk_employees WHERE id=$1", [E1]);
    expect(await logs()).toHaveLength(1);
  });
});
