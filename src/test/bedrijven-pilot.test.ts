import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import migration from "../../drizzle/pending/bedrijven_pilot.sql?raw";
import { bz, bzBackend, createBzDb, createTestTransport, type BzDb } from "./bedrijven-db";
import * as api from "../lib/bedrijven/api";
import { PilotError } from "../lib/bedrijven/transport";
import { canOpen, pagesFor, parseRate, weekDays, workOrderLabel } from "../lib/bedrijven/rules";

// Alles hier is verzonnen: twee voorbeeldbedrijven in een database in het geheugen. Geen bestaande gegevens, logins of verbindingen.
let p: BzDb;
let A: string;
let B: string;
const ids: Record<string, string> = {};

const denied = async (job: Promise<unknown>, pattern: RegExp = /permission denied|Geen toegang|niet aan u toegewezen|hoort niet bij|eigen/) => {
  await expect(job).rejects.toThrow(pattern);
};
const one = async <T,>(rows: Promise<T[]>) => (await rows)[0]!;
const call = (user: string, sql: string) => one(p.as<{ v: string }>(user, `SELECT ${sql} AS v`)).then((r) => r.v);
const count = async (user: string, table: string, where = "true") => Number((await one(p.as<{ n: string }>(user, `SELECT count(*) AS n FROM public.${table} WHERE ${where}`))).n);
const TABLES = ["companies", "company_members", "company_customers", "company_activities", "company_work_orders", "company_audit"];

beforeAll(async () => {
  p = await createBzDb();
  A = p.companyA;
  B = p.companyB;
  ids["custA"] = await call(bz.ownerA, `public.company_save_customer('${A}', NULL, 'Klant Alfa', 'Voorbeeldstraat', '1', '1000', 'Teststad', '0400 00 00 01', '', '')`);
  ids["custB"] = await call(bz.ownerB, `public.company_save_customer('${B}', NULL, 'Klant Beta', 'Proeflaan', '2', '2000', 'Testdorp', '', '', '')`);
  ids["actA"] = await call(bz.ownerA, `public.company_save_activity('${A}', NULL, 'Herstelling', 65.5, true)`);
  ids["actB"] = await call(bz.ownerB, `public.company_save_activity('${B}', NULL, 'Herstelling', 40, true)`);
  ids["woA1"] = await call(bz.plannerA, `public.company_create_work_order('${A}', '${ids["custA"]}', '${ids["actA"]}', 'Dakgoot herstellen', '2031-03-04', '${bz.techA1}')`);
  ids["woA2"] = await call(bz.ownerA, `public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'Nazicht', '2031-03-05', '${bz.techA2}')`);
  ids["woB1"] = await call(bz.ownerB, `public.company_create_work_order('${B}', '${ids["custB"]}', '${ids["actB"]}', 'Haag snoeien', '2031-03-04', '${bz.techB}')`);
}, 60_000);
afterAll(async () => { await p.close(); });

describe("het databasebestand weigert de bestaande werkbonnendatabase", () => {
  it("stopt meteen wanneer de bestaande tabellen aanwezig zijn en maakt dan niets aan", async () => {
    const legacy = new PGlite();
    await legacy.exec(bzBackend + "CREATE TABLE public.work_orders (id uuid PRIMARY KEY);");
    await expect(legacy.exec(migration)).rejects.toThrow(/bestaande werkbonnendatabase/);
    const rows = (await legacy.query<{ n: string }>("SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'compan%'")).rows;
    expect(Number(rows[0]!.n)).toBe(0);
    await legacy.close();
  });
});

describe("bezoekers zonder login krijgen niets", () => {
  it("geen enkele tabel is leesbaar of schrijfbaar", async () => {
    for (const table of [...TABLES, "company_counters"]) {
      await denied(p.anon(`SELECT * FROM public.${table}`), /permission denied/);
    }
    await denied(p.anon(`INSERT INTO public.companies (name) VALUES ('Indringer')`), /permission denied/);
  });
  it("geen enkele functie is uitvoerbaar", async () => {
    await denied(p.anon(`SELECT public.my_company_ids()`), /permission denied/);
    await denied(p.anon(`SELECT * FROM public.company_my_jobs('${A}')`), /permission denied/);
    await denied(p.anon(`SELECT public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'x', NULL, NULL)`), /permission denied/);
    await denied(p.anon(`SELECT public.platform_create_company('Indringer', NULL, '${bz.stranger}', 'x')`), /permission denied/);
  });
  it("geen functie van dit bestand staat open voor bezoekers en elke functie heeft een vast zoekpad", async () => {
    const rows = await p.root<{ name: string; anon: boolean; pub: boolean; path: string | null }>(`
      SELECT p.proname AS name, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub,
             (SELECT c FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS path
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public'`);
    expect(rows.length).toBeGreaterThanOrEqual(16);
    for (const row of rows) {
      expect([row.name, row.anon, row.pub]).toEqual([row.name, false, false]);
      expect(row.path).toMatch(/^search_path=/);
    }
  });
});

describe("een login zonder lidmaatschap ziet en kan niets", () => {
  it("alle lijsten zijn leeg en elke bewerking wordt geweigerd", async () => {
    for (const table of TABLES) expect(await count(bz.stranger, table)).toBe(0);
    await denied(p.as(bz.stranger, `SELECT * FROM public.company_my_jobs('${A}')`), /Geen toegang/);
    await denied(p.as(bz.stranger, `SELECT public.company_save_customer('${A}', NULL, 'x', '', '', '', '', '', '', '')`), /Geen toegang/);
    await denied(p.as(bz.stranger, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'complete', NULL)`), /Geen toegang/);
  });
  it("een onbekend bedrijf geeft dezelfde melding als een bestaand bedrijf zonder toegang", async () => {
    await denied(p.as(bz.ownerA, `SELECT public.company_save_customer('00000000-0000-4000-8000-000000000000', NULL, 'x', '', '', '', '', '', '', '')`), /^.*Geen toegang$/);
    await denied(p.as(bz.ownerA, `SELECT public.company_save_customer('${B}', NULL, 'x', '', '', '', '', '', '', '')`), /^.*Geen toegang$/);
  });
});

describe("twee bedrijven blijven volledig gescheiden", () => {
  it("elke zaakvoerder leest alleen het eigen bedrijf, ook met het nummer van het andere bedrijf in de vraag", async () => {
    for (const table of ["company_members", "company_customers", "company_activities", "company_work_orders", "company_audit"]) {
      expect(await count(bz.ownerA, table, `company_id = '${B}'`)).toBe(0);
      expect(await count(bz.ownerB, table, `company_id = '${A}'`)).toBe(0);
      expect(await count(bz.ownerA, table)).toBeGreaterThan(0);
    }
    expect(await p.as(bz.ownerA, "SELECT name FROM public.companies")).toEqual([{ name: "Dakwerken Voorbeeld" }]);
    expect(await p.as(bz.ownerB, "SELECT name FROM public.companies")).toEqual([{ name: "Tuinaanleg Voorbeeld" }]);
    expect(await p.as(bz.ownerA, "SELECT name FROM public.company_customers")).toEqual([{ name: "Klant Alfa" }]);
  });

  it("niemand schrijft rechtstreeks in een tabel, ook de zaakvoerder niet", async () => {
    await denied(p.as(bz.ownerA, `INSERT INTO public.company_customers (company_id, name) VALUES ('${A}', 'Rechtstreeks')`), /permission denied/);
    await denied(p.as(bz.ownerA, `UPDATE public.company_work_orders SET description = 'x' WHERE company_id = '${A}'`), /permission denied/);
    await denied(p.as(bz.ownerA, `DELETE FROM public.company_customers WHERE company_id = '${A}'`), /permission denied/);
    await denied(p.as(bz.ownerA, `UPDATE public.companies SET name = 'x'`), /permission denied/);
    await denied(p.as(bz.techA1, `UPDATE public.company_members SET role = 'owner' WHERE user_id = '${bz.techA1}'`), /permission denied/);
    await denied(p.as(bz.techA1, `INSERT INTO public.company_members (company_id, user_id, role, display_name) VALUES ('${B}', '${bz.techA1}', 'owner', 'x')`), /permission denied/);
    await denied(p.as(bz.ownerA, `SELECT * FROM public.company_counters`), /permission denied/);
    await denied(p.as(bz.ownerA, `INSERT INTO public.company_audit (company_id, action) VALUES ('${A}', 'vals')`), /permission denied/);
  });

  it("een werkbon kan niet naar klant, activiteit of teamlid van een ander bedrijf verwijzen", async () => {
    await denied(p.as(bz.plannerA, `SELECT public.company_create_work_order('${A}', '${ids["custB"]}', NULL, 'x', NULL, NULL)`), /klant van het eigen bedrijf/);
    await denied(p.as(bz.plannerA, `SELECT public.company_create_work_order('${A}', '${ids["custA"]}', '${ids["actB"]}', 'x', NULL, NULL)`), /activiteit van het eigen bedrijf/);
    await denied(p.as(bz.plannerA, `SELECT public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'x', NULL, '${bz.techB}')`), /eigen team/);
    await denied(p.as(bz.plannerA, `SELECT public.company_plan_work_order('${A}', '${ids["woA1"]}', '2031-03-06', '${bz.techB}', NULL)`), /eigen team/);
    // Het nummer van het eigen bedrijf met de werkbon of klant van het andere bedrijf, en omgekeerd.
    await denied(p.as(bz.plannerA, `SELECT public.company_plan_work_order('${A}', '${ids["woB1"]}', '2031-03-06', NULL, NULL)`), /hoort niet bij dit bedrijf/);
    await denied(p.as(bz.plannerA, `SELECT public.company_plan_work_order('${B}', '${ids["woB1"]}', '2031-03-06', NULL, NULL)`), /Geen toegang/);
    await denied(p.as(bz.ownerA, `SELECT public.company_save_customer('${A}', '${ids["custB"]}', 'Gekaapt', '', '', '', '', '', '', '')`), /hoort niet bij dit bedrijf/);
    await denied(p.as(bz.ownerA, `SELECT public.company_save_activity('${A}', '${ids["actB"]}', 'Gekaapt', 1, true)`), /hoort niet bij dit bedrijf/);
    await denied(p.as(bz.ownerA, `SELECT public.company_set_member('${A}', '${bz.techB}', 'technician', 'Gekaapt', true)`), /hoort niet bij dit bedrijf/);
    expect(await p.root(`SELECT name FROM public.company_customers WHERE id = '${ids["custB"]}'`)).toEqual([{ name: "Klant Beta" }]);
  });

  it("zelfs de databasebeheerder kan geen verwijzing over bedrijven heen opslaan (samengestelde sleutels)", async () => {
    const base = `INSERT INTO public.company_work_orders (company_id, number, customer_id, activity_id, assigned_user_id, created_by) VALUES`;
    await expect(p.root(`${base} ('${A}', 900, '${ids["custB"]}', NULL, NULL, '${bz.ownerA}')`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`${base} ('${A}', 901, '${ids["custA"]}', '${ids["actB"]}', NULL, '${bz.ownerA}')`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`${base} ('${A}', 902, '${ids["custA"]}', NULL, '${bz.techB}', '${bz.ownerA}')`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`${base} ('${A}', 903, '${ids["custA"]}', NULL, NULL, '${bz.ownerB}')`)).rejects.toThrow(/foreign key/);
    await expect(p.root(`UPDATE public.company_work_orders SET company_id = '${B}', number = 950 WHERE id = '${ids["woA1"]}'`)).rejects.toThrow(/foreign key/);
  });

  it("elk bedrijf heeft een eigen doorlopende nummering", async () => {
    const numbers = async (company: string) => (await p.root<{ number: number }>(`SELECT number FROM public.company_work_orders WHERE company_id = '${company}' ORDER BY number`)).map((r) => r.number);
    expect(await numbers(A)).toEqual([1, 2]);
    expect(await numbers(B)).toEqual([1]);
    await call(bz.ownerB, `public.company_create_work_order('${B}', '${ids["custB"]}', NULL, 'Tweede', NULL, NULL)`);
    await call(bz.ownerA, `public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'Derde', NULL, NULL)`);
    expect(await numbers(A)).toEqual([1, 2, 3]);
    expect(await numbers(B)).toEqual([1, 2]);
    // Een geweigerde aanmaak verbruikt geen nummer.
    await denied(p.as(bz.plannerA, `SELECT public.company_create_work_order('${A}', '${ids["custB"]}', NULL, 'x', NULL, NULL)`));
    await call(bz.plannerA, `public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'Vierde', NULL, NULL)`);
    expect(await numbers(A)).toEqual([1, 2, 3, 4]);
    await expect(p.root(`UPDATE public.company_work_orders SET number = 1 WHERE company_id = '${A}' AND number = 2`)).rejects.toThrow(/unique|duplicate/);
  });

  it("dezelfde activiteitsnaam mag bij twee bedrijven, niet twee keer binnen één bedrijf", async () => {
    expect((await p.root(`SELECT 1 FROM public.company_activities WHERE lower(name) = 'herstelling'`)).length).toBe(2);
    await denied(p.as(bz.ownerA, `SELECT public.company_save_activity('${A}', NULL, ' herstelling ', 10, true)`), /bestaat al een activiteit/);
    await expect(p.root(`INSERT INTO public.company_activities (company_id, name) VALUES ('${A}', 'HERSTELLING')`)).rejects.toThrow(/unique|duplicate/);
  });

  it("wie bij twee bedrijven hoort, heeft per bedrijf alleen de rol van dat bedrijf", async () => {
    expect(await count(bz.both, "companies")).toBe(2);
    expect(await count(bz.both, "company_customers", `company_id = '${A}'`)).toBe(1);
    expect(await count(bz.both, "company_customers", `company_id = '${B}'`)).toBe(0);
    await denied(p.as(bz.both, `SELECT public.company_create_work_order('${B}', '${ids["custB"]}', NULL, 'x', NULL, NULL)`), /Geen toegang/);
    await denied(p.as(bz.both, `SELECT public.company_set_member('${B}', '${bz.both}', 'owner', 'Dubbel', true)`), /Geen toegang/);
    expect(await count(bz.both, "company_members", `company_id = '${B}'`)).toBe(1);
  });
});

describe("rollen zijn niet te vervalsen", () => {
  it("planner en uitvoerder kunnen geen rollen, tarieven of bedrijfsgegevens wijzigen", async () => {
    for (const user of [bz.plannerA, bz.techA1]) {
      await denied(p.as(user, `SELECT public.company_set_member('${A}', '${user}', 'owner', 'Ik', true)`), /Geen toegang/);
      await denied(p.as(user, `SELECT public.company_save_activity('${A}', NULL, 'Eigen tarief', 1, true)`), /Geen toegang/);
      await denied(p.as(user, `SELECT public.company_update_profile('${A}', 'Gekaapt', NULL, 'XX')`), /Geen toegang/);
    }
    await denied(p.as(bz.ownerB, `SELECT public.company_set_member('${A}', '${bz.ownerB}', 'owner', 'Ik', true)`), /Geen toegang/);
    expect(await p.root(`SELECT role FROM public.company_members WHERE company_id = '${A}' AND user_id IN ('${bz.plannerA}', '${bz.techA1}') ORDER BY role`)).toEqual([{ role: "planner" }, { role: "technician" }]);
  });

  it("niemand kan zichzelf of een ander als nieuw lid of nieuw bedrijf toevoegen", async () => {
    for (const user of [bz.stranger, bz.ownerA, bz.techA1]) {
      await denied(p.as(user, `SELECT public.platform_add_member('${A}', '${bz.stranger}', 'owner', 'x')`), /permission denied/);
      await denied(p.as(user, `SELECT public.platform_create_company('Eigen bv', NULL, '${user}', 'x')`), /permission denied/);
      await denied(p.as(user, `SELECT public.company_require('${A}', ARRAY['owner'])`), /permission denied/);
      await denied(p.as(user, `SELECT public.company_log('${A}', 'vals', NULL)`), /permission denied/);
    }
    // Een zaakvoerder kan een bestaand lid wijzigen, maar geen onbekende login binnenhalen.
    await denied(p.as(bz.ownerA, `SELECT public.company_set_member('${A}', '${bz.stranger}', 'technician', 'Nieuw', true)`), /hoort niet bij dit bedrijf/);
  });

  it("de platformbeheerder koppelt alleen bestaande logins en overschrijft nooit een bestaande koppeling", async () => {
    await expect(p.platform(`SELECT public.platform_add_member('${A}', '10000000-0000-4000-8000-00000000ffff', 'owner', 'Spook')`)).rejects.toThrow(/login bestaat niet/);
    await expect(p.platform(`SELECT public.platform_add_member('${A}', '${bz.techA1}', 'owner', 'Opwaardering')`)).rejects.toThrow(/al aan dit bedrijf gekoppeld/);
    await expect(p.platform(`SELECT public.platform_add_member('${A}', '${bz.stranger}', 'baas', 'x')`)).rejects.toThrow(/check constraint/);
    expect(await count(bz.stranger, "companies")).toBe(0);
  });

  it("er blijft altijd minstens één actieve zaakvoerder", async () => {
    await denied(p.as(bz.ownerB, `SELECT public.company_set_member('${B}', '${bz.ownerB}', 'planner', 'Zaakvoerder B', true)`), /minstens één actieve zaakvoerder/);
    await denied(p.as(bz.ownerB, `SELECT public.company_set_member('${B}', '${bz.ownerB}', 'owner', 'Zaakvoerder B', false)`), /minstens één actieve zaakvoerder/);
    expect(await p.root(`SELECT role, active FROM public.company_members WHERE company_id = '${B}' AND user_id = '${bz.ownerB}'`)).toEqual([{ role: "owner", active: true }]);
    // Bedrijf A heeft twee zaakvoerders: één mag terugtreden, de laatste niet.
    await p.as(bz.both, `SELECT public.company_set_member('${A}', '${bz.both}', 'planner', 'Dubbel', true)`);
    await denied(p.as(bz.ownerA, `SELECT public.company_set_member('${A}', '${bz.ownerA}', 'technician', 'Zaakvoerder A', true)`), /minstens één actieve zaakvoerder/);
    await denied(p.as(bz.both, `SELECT public.company_set_member('${A}', '${bz.both}', 'owner', 'Dubbel', true)`), /Geen toegang/);
    await p.as(bz.ownerA, `SELECT public.company_set_member('${A}', '${bz.both}', 'owner', 'Dubbel', true)`);
  });
});

describe("uitvoerders: alleen het eigen toegewezen werk", () => {
  it("een uitvoerder leest alleen de eigen werkbonnen, geen klantenbestand, tarieven of team", async () => {
    expect(await p.as(bz.techA1, "SELECT number FROM public.company_work_orders")).toEqual([{ number: 1 }]);
    expect(await count(bz.techA1, "company_customers")).toBe(0);
    expect(await count(bz.techA1, "company_activities")).toBe(0);
    expect(await count(bz.techA1, "company_audit")).toBe(0);
    expect(await p.as(bz.techA1, "SELECT display_name FROM public.company_members")).toEqual([{ display_name: "Uitvoerder A1" }]);
    const jobs = await p.as<{ number: number; customer_name: string; activity_name: string }>(bz.techA1, `SELECT * FROM public.company_my_jobs('${A}')`);
    expect(jobs.map((j) => [j.number, j.customer_name, j.activity_name])).toEqual([[1, "Klant Alfa", "Herstelling"]]);
    expect(Object.keys(jobs[0]!)).not.toContain("hourly_rate");
    await denied(p.as(bz.techA1, `SELECT * FROM public.company_my_jobs('${B}')`), /Geen toegang/);
  });

  it("een uitvoerder kan niet aanmaken, plannen of klanten bewaren", async () => {
    await denied(p.as(bz.techA1, `SELECT public.company_create_work_order('${A}', '${ids["custA"]}', NULL, 'x', NULL, '${bz.techA1}')`), /Geen toegang/);
    await denied(p.as(bz.techA1, `SELECT public.company_plan_work_order('${A}', '${ids["woA2"]}', '2031-03-04', '${bz.techA1}', NULL)`), /Geen toegang/);
    await denied(p.as(bz.techA1, `SELECT public.company_save_customer('${A}', NULL, 'x', '', '', '', '', '', '', '')`), /Geen toegang/);
  });

  it("alleen de toegewezen persoon kan starten, noteren en afwerken — niet de collega, planner, zaakvoerder of iemand van een ander bedrijf", async () => {
    for (const user of [bz.techA2, bz.plannerA, bz.ownerA]) {
      await denied(p.as(user, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'complete', 'vals')`), /niet aan u toegewezen/);
    }
    await denied(p.as(bz.techB, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'complete', 'vals')`), /Geen toegang/);
    await denied(p.as(bz.techB, `SELECT public.company_job_action('${B}', '${ids["woA1"]}', 'complete', 'vals')`), /niet aan u toegewezen/);
    await denied(p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'verwijderen', NULL)`), /Onbekende actie/);

    const before = await one(p.root<Record<string, unknown>>(`SELECT number, customer_id, activity_id, assigned_user_id, description, scheduled_date::text AS d, created_by FROM public.company_work_orders WHERE id = '${ids["woA1"]}'`));
    await p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'start', NULL)`);
    await p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'note', '  Goot gereinigd  ')`);
    expect(await p.root(`SELECT status, work_notes FROM public.company_work_orders WHERE id = '${ids["woA1"]}'`)).toEqual([{ status: "bezig", work_notes: "Goot gereinigd" }]);
    await p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'complete', 'Klaar')`);
    const after = await one(p.root<Record<string, unknown>>(`SELECT number, customer_id, activity_id, assigned_user_id, description, scheduled_date::text AS d, created_by, status, work_notes, completed_by, completed_at IS NOT NULL AS done FROM public.company_work_orders WHERE id = '${ids["woA1"]}'`));
    // Alleen de uitvoeringsvelden zijn veranderd; klant, dag, toewijzing, nummer en omschrijving niet.
    expect(after).toMatchObject({ ...before, status: "afgewerkt", work_notes: "Klaar", completed_by: bz.techA1, done: true });
  });

  it("een afgewerkte werkbon ligt vast voor uitvoerder én planner", async () => {
    await denied(p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'note', 'achteraf')`), /al afgewerkt/);
    await denied(p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA1"]}', 'complete', NULL)`), /al afgewerkt/);
    await denied(p.as(bz.plannerA, `SELECT public.company_plan_work_order('${A}', '${ids["woA1"]}', '2031-04-01', '${bz.techA2}', 'anders')`), /niet meer verplaatst/);
  });

  it("na een nieuwe toewijzing verliest de vorige uitvoerder de werkbon meteen", async () => {
    await p.as(bz.plannerA, `SELECT public.company_plan_work_order('${A}', '${ids["woA2"]}', '2031-03-06', '${bz.techA1}', NULL)`);
    expect(await count(bz.techA2, "company_work_orders")).toBe(0);
    await denied(p.as(bz.techA2, `SELECT public.company_job_action('${A}', '${ids["woA2"]}', 'start', NULL)`), /niet aan u toegewezen/);
    expect(await p.root(`SELECT description, scheduled_date::text AS d FROM public.company_work_orders WHERE id = '${ids["woA2"]}'`)).toEqual([{ description: "Nazicht", d: "2031-03-06" }]);
  });

  it("het logboek is alleen voor de zaakvoerder van het eigen bedrijf", async () => {
    expect(await count(bz.ownerA, "company_audit")).toBeGreaterThan(5);
    expect(await count(bz.plannerA, "company_audit")).toBe(0);
    expect(await count(bz.ownerB, "company_audit", `company_id = '${A}'`)).toBe(0);
  });
});

describe("dezelfde grenzen via de schermlaag (lezen per tabel, benoemde functies)", () => {
  it("zonder login is er geen lidmaatschap en wordt elke vraag geweigerd", async () => {
    const t = createTestTransport(p);
    expect(await api.myMemberships(t)).toEqual([]);
    await expect(api.listCustomers(t, A)).rejects.toBeInstanceOf(PilotError);
    await expect(api.myJobs(t, A)).rejects.toThrow("Geen toegang");
    await expect(t.auth.signIn("zaakvoerder@dakwerken-voorbeeld.test", "fout")).rejects.toBeInstanceOf(PilotError);
    expect(await t.auth.userId()).toBeNull();
  });

  it("lidmaatschappen komen uit de database: één, twee of geen bedrijven", async () => {
    const t = createTestTransport(p);
    t.loginAs(bz.ownerA);
    expect((await api.myMemberships(t)).map((m) => [m.company.name, m.role])).toEqual([["Dakwerken Voorbeeld", "owner"]]);
    t.loginAs(bz.both);
    expect((await api.myMemberships(t)).map((m) => [m.company.name, m.role])).toEqual([["Dakwerken Voorbeeld", "owner"], ["Tuinaanleg Voorbeeld", "technician"]]);
    t.loginAs(bz.stranger);
    expect(await api.myMemberships(t)).toEqual([]);
  });

  it("een ander of verzonnen bedrijfsnummer in het adres levert niets op", async () => {
    const t = createTestTransport(p);
    t.loginAs(bz.ownerA);
    expect(await api.listCustomers(t, B)).toEqual([]);
    expect(await api.listMembers(t, B)).toEqual([]);
    expect(await api.listPlanning(t, B, "2031-03-03", "2031-03-09")).toEqual({ planned: [], unplanned: [] });
    await expect(api.myJobs(t, B)).rejects.toThrow("Geen toegang");
    await expect(api.createWorkOrder(t, B, { customerId: ids["custB"]!, activityId: null, description: "x", scheduledDate: null, assigneeId: null })).rejects.toThrow("Geen toegang");
    await expect(api.listCustomers(t, `${A}' OR true --`)).rejects.toThrow("Geen toegang");
    await expect(api.updateCompany(t, "alles", { name: "x", orgNumber: "", prefix: "X" })).rejects.toThrow("Geen toegang");
  });

  it("planning, eigen werk en instellingen werken voor de juiste rol", async () => {
    const t = createTestTransport(p);
    t.loginAs(bz.plannerA);
    const week = weekDays("2031-03-05");
    const planning = await api.listPlanning(t, A, week[0]!, week[6]!);
    expect(planning.planned.map((w) => [w.number, w.scheduled_date, w.status])).toEqual([[1, "2031-03-04", "afgewerkt"], [2, "2031-03-06", "gepland"]]);
    expect(planning.unplanned.map((w) => w.number)).toEqual([3, 4]);
    await expect(api.listActivities(t, A)).resolves.toEqual([expect.objectContaining({ name: "Herstelling", hourly_rate: 65.5 })]);
    await expect(api.saveActivity(t, A, { name: "Nieuw", hourly_rate: 10, active: true })).rejects.toThrow("Geen toegang");

    t.loginAs(bz.techA1);
    const jobs = await api.myJobs(t, A);
    expect(jobs.map((j) => [j.number, j.status, j.scheduled_date])).toEqual([[1, "afgewerkt", "2031-03-04"], [2, "gepland", "2031-03-06"]]);
    await api.jobAction(t, A, ids["woA2"]!, "start", null);
    expect((await api.myJobs(t, A)).find((j) => j.number === 2)?.status).toBe("bezig");

    t.loginAs(bz.ownerA);
    await api.updateCompany(t, A, { name: " Dakwerken Voorbeeld ", orgNumber: "BE 0000.000.097", prefix: "dv" });
    expect((await api.myMemberships(t))[0]?.company.work_order_prefix).toBe("DV");
    await expect(api.updateCompany(t, A, { name: "Dakwerken Voorbeeld", orgNumber: "", prefix: "te-lang-voorvoegsel" })).rejects.toThrow(/voorvoegsel/);
    expect(await p.root(`SELECT work_order_prefix FROM public.companies WHERE id = '${B}'`)).toEqual([{ work_order_prefix: "WB" }]);
  });
});

describe("een uitgeschakeld lid of bedrijf verliest alles meteen", () => {
  it("een niet-actief lid ziet niets meer en kan niets meer uitvoeren, ook geen eerder toegewezen werk", async () => {
    await p.as(bz.ownerA, `SELECT public.company_set_member('${A}', '${bz.techA1}', 'technician', 'Uitvoerder A1', false)`);
    for (const table of TABLES) expect(await count(bz.techA1, table)).toBe(0);
    await denied(p.as(bz.techA1, `SELECT * FROM public.company_my_jobs('${A}')`), /Geen toegang/);
    await denied(p.as(bz.techA1, `SELECT public.company_job_action('${A}', '${ids["woA2"]}', 'complete', NULL)`), /Geen toegang/);
    await denied(p.as(bz.plannerA, `SELECT public.company_plan_work_order('${A}', '${ids["woA2"]}', '2031-03-07', '${bz.techA1}', NULL)`), /actief lid van het eigen team/);
  });

  it("een uitgeschakeld bedrijf is voor al zijn leden dicht, het andere bedrijf merkt niets", async () => {
    await p.root(`UPDATE public.companies SET active = false WHERE id = '${B}'`);
    for (const table of TABLES) expect(await count(bz.ownerB, table)).toBe(0);
    await denied(p.as(bz.ownerB, `SELECT public.company_save_customer('${B}', NULL, 'x', '', '', '', '', '', '', '')`), /Geen toegang/);
    expect(await count(bz.ownerA, "company_customers")).toBe(1);
    expect(await count(bz.both, "companies")).toBe(1);
  });
});

describe("weergaveregels", () => {
  it("elke rol krijgt alleen de eigen onderdelen te zien", () => {
    expect(pagesFor("technician")).toEqual(["mijn-werk"]);
    expect(canOpen("planner", "team")).toBe(false);
    expect(canOpen("planner", "activiteiten")).toBe(false);
    expect(canOpen("owner", "instellingen")).toBe(true);
  });
  it("nummers, weken en tarieven", () => {
    expect(workOrderLabel("DV", 7)).toBe("DV-0007");
    expect(weekDays("2031-03-09")).toEqual(["2031-03-03", "2031-03-04", "2031-03-05", "2031-03-06", "2031-03-07", "2031-03-08", "2031-03-09"]);
    expect(weekDays("2031-03-03")[0]).toBe("2031-03-03");
    expect([parseRate("65,50"), parseRate("65"), parseRate("-1"), parseRate("abc"), parseRate("1,234")]).toEqual([65.5, 65, null, null, null]);
  });
});
