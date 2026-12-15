import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0208_role_and_tenant_guards.sql?raw";

/**
 * De echte migratie op een minimale testdatabase. 'SET ROLE authenticated' is een rechtstreekse aanvraag uit de app;
 * zonder die rol is het servercode of een databasefunctie met eigen controle.
 */
const HOME = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002";
const USER = "00000000-0000-4000-8000-0000000000ff", NEW = "00000000-0000-4000-8000-0000000000ee";
let db: PGlite;
const as = (role: string, sql: string, opt: { client?: boolean; global?: boolean } = {}) =>
  db.exec(`RESET ROLE; SELECT set_config('test.uid', '${role ? USER : ""}', false), set_config('test.role', '${role}', false), set_config('test.global', '${opt.global ? "1" : ""}', false);
    ${opt.client === false ? "" : "SET ROLE authenticated;"} ${sql}`);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT current_setting('test.role', true) = r $$;
    CREATE FUNCTION public.is_global_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u IS NOT NULL AND current_setting('test.global', true) = '1' $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE FUNCTION public.home_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE TABLE public.user_roles (user_id uuid);
    CREATE TABLE public.platform_admins (user_id uuid, company_login boolean);
    CREATE TABLE public.settings (tenant_id uuid, next_invoice_number int, invoice_prefix text);
    CREATE TABLE public.work_orders (id int PRIMARY KEY, tenant_id uuid, scheduled_date date, sort_order int DEFAULT 0, not_needed boolean DEFAULT false, work_notes text);
    CREATE TABLE public.customers (id int PRIMARY KEY, tenant_id uuid, name text, default_vat_rate numeric);
    CREATE TABLE public.companies (id int PRIMARY KEY, tenant_id uuid, simpla_bound boolean DEFAULT false);
    CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, number text, work_order_id int, issue_date date, due_date date, customer jsonb, lines jsonb,
      vat_rate numeric, net numeric, vat numeric, total numeric, paid_amount numeric, kind text, credit_for uuid, contract_reference text);
    CREATE TABLE public.fin_invoices (id uuid); CREATE TABLE public.fin_bank_tx (id uuid); CREATE TABLE public.ponto_reconciliations (id uuid); CREATE TABLE public.quotes (id uuid);
    INSERT INTO public.settings VALUES ('${HOME}', 7, 'F');
    INSERT INTO public.work_orders VALUES (1, '${HOME}', '2026-01-01', 1, false, ''), (2, '${HOME}', '2026-01-01', 1, true, ''), (3, '${OTHER}', NULL, 1, false, '');
    INSERT INTO public.customers VALUES (1, '${HOME}', 'a', NULL);
    INSERT INTO public.companies VALUES (1, '${HOME}', false), (2, '${OTHER}', false);
    INSERT INTO public.invoices (id, tenant_id) VALUES ('${NEW}', '${OTHER}');
  `);
  // De proeftabel gebruikt gewone nummers voor taken; alleen het type van die ene parameter verschilt van de echte functie.
  await db.exec(migration.replace("create_numbered_invoice(p_work_order_id uuid", "create_numbered_invoice(p_work_order_id int"));
  await db.exec(`
    GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
    CREATE FUNCTION public.plan(_id int) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ UPDATE public.work_orders SET scheduled_date = '2026-03-03' WHERE id = _id $$;
  `);
});

const invoice = (wo: string, creditFor: string) =>
  `SELECT public.create_numbered_invoice(${wo}, '2026-01-01', '2026-01-31', '{}', '[]', 21, 0, 0, 0, 0, 'factuur', ${creditFor}, NULL)`;

describe("wat alleen de beheerder mag wijzigen", () => {
  it("laat een ploeg geen taak verplaatsen, herordenen, wegzetten of terugzetten", async () => {
    await expect(as("technician", `UPDATE public.work_orders SET scheduled_date = '2026-02-02' WHERE id = 1`)).rejects.toThrow(/Alleen de beheerder/);
    await expect(as("technician", `UPDATE public.work_orders SET sort_order = 9 WHERE id = 1`)).rejects.toThrow(/Alleen de beheerder/);
    await expect(as("technician", `UPDATE public.work_orders SET not_needed = false WHERE id = 2`)).rejects.toThrow(/Alleen de beheerder/);
    await expect(as("technician", `UPDATE public.work_orders SET not_needed = true WHERE id = 1`)).rejects.toThrow(/Alleen de beheerder/);
  });
  it("laat de uitvoering door de ploeg, de beheerder, het planbord en servertaken ongemoeid", async () => {
    await as("technician", `UPDATE public.work_orders SET work_notes = 'klaar', scheduled_date = '2026-01-01' WHERE id = 1`);
    await as("admin", `UPDATE public.work_orders SET scheduled_date = '2026-02-02', not_needed = false WHERE id = 2`);
    await as("technician", `SELECT public.plan(1)`);
    await as("", `UPDATE public.work_orders SET sort_order = 5 WHERE id = 1`, { client: false });
    const r = await db.query<{ work_notes: string; sort_order: number }>(`SELECT work_notes, sort_order FROM public.work_orders WHERE id = 1`);
    expect(r.rows[0]).toEqual({ work_notes: "klaar", sort_order: 5 });
  });
  it("laat marketing klanten toevoegen en aanpassen, maar niet het btw-tarief kiezen", async () => {
    await expect(as("marketing", `UPDATE public.customers SET default_vat_rate = 6 WHERE id = 1`)).rejects.toThrow(/btw-tarief/);
    await expect(as("marketing", `INSERT INTO public.customers VALUES (2, '${HOME}', 'b', 6)`)).rejects.toThrow(/btw-tarief/);
    await as("marketing", `INSERT INTO public.customers VALUES (3, '${HOME}', 'c', NULL); UPDATE public.customers SET name = 'z' WHERE id = 1`);
    await as("admin", `UPDATE public.customers SET default_vat_rate = 6 WHERE id = 1`);
    await as("marketing", `UPDATE public.customers SET name = 'y', default_vat_rate = 6 WHERE id = 1`);
  });
});

describe("grenzen tussen bedrijven en het beheerportaal", () => {
  it("zet de Simpla-koppeling alleen bij het eerste bedrijf aan", async () => {
    await expect(as("admin", `UPDATE public.companies SET simpla_bound = true WHERE id = 2`)).rejects.toThrow(/Simpla/);
    await as("admin", `UPDATE public.companies SET simpla_bound = true WHERE id = 1`);
  });
  it("laat alleen een globale beheerder een globale beheerder toevoegen", async () => {
    await expect(as("admin", `SELECT public.platform_add_admin('${NEW}')`)).rejects.toThrow(/globale beheerder/);
    await as("admin", `SELECT public.platform_add_admin('${NEW}')`, { global: true });
    const r = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.platform_admins`);
    expect(r.rows[0]?.n).toBe(1);
  });
  it("maakt geen factuur of creditnota op een taak of factuur van een ander bedrijf", async () => {
    await expect(as("admin", invoice("3", "NULL"))).rejects.toThrow(/Werkbon niet gevonden/);
    await expect(as("admin", invoice("1", `'${NEW}'`))).rejects.toThrow(/Factuur niet gevonden/);
    await as("admin", invoice("1", "NULL"));
    const r = await db.query<{ number: string; next: number }>(`SELECT i.number, s.next_invoice_number AS next FROM public.invoices i, public.settings s WHERE i.work_order_id = 1`);
    expect(r.rows[0]).toEqual({ number: "F7", next: 8 });
  });
});
