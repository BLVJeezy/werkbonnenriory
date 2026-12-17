import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0212_customer_for_every_task.sql?raw";

/** De echte migratie: elke taak met een klantnaam krijgt een klantenfiche, ook zonder aangemelde beheerder (mailinlezing). */
const T = "00000000-0000-4000-8000-000000000001", USER = "00000000-0000-4000-8000-0000000000ff";
let db: PGlite;
const as = (role: "" | "admin" | "technician", sql: string) =>
  db.exec(`SELECT set_config('test.uid', '${role ? USER : ""}', false), set_config('test.role', '${role}', false); ${sql}`);
const task = (name: string, street = "Dorpsstraat", nr = "1") =>
  `INSERT INTO public.work_orders (tenant_id, customer_name, street, house_number, postal_code, city, email) VALUES ('${T}', '${name}', '${street}', '${nr}', '3740', 'Bilzen', 'x@example.com')`;
const customers = async (name: string) =>
  (await db.query<{ id: string }>(`SELECT id FROM public.customers WHERE name = '${name}'`)).rows;
const linked = async (name: string) =>
  (await db.query<{ customer_id: string | null }>(`SELECT customer_id FROM public.work_orders WHERE customer_name = '${name}' ORDER BY n`)).rows.map((r) => r.customer_id);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u IS NOT NULL AND current_setting('test.role', true) = r $$;
    CREATE FUNCTION public.customer_identity(n text, s text, h text, p text, c text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(coalesce(n,'') || '|' || coalesce(s,'') || coalesce(h,'') || '|' || coalesce(p,'')) $$;
    CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, name text, street text, house_number text, postal_code text, city text,
      phone text, email text, billing_email text, vat_number text, syndicus text,
      identity_key text GENERATED ALWAYS AS (public.customer_identity(name, street, house_number, postal_code, city)) STORED, UNIQUE (tenant_id, identity_key));
    CREATE TABLE public.customer_projects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, customer_id uuid, name text, street text, house_number text, postal_code text, city text, status text, import_key text, UNIQUE (tenant_id, import_key));
    CREATE TABLE public.work_orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), n serial, tenant_id uuid, customer_id uuid, customer_name text, street text, house_number text, postal_code text, city text,
      phone text, email text, billing_email text, vat_number text, syndicus text, project_id uuid, project_name text,
      use_site_address boolean DEFAULT false, site_street text, site_house_number text, site_postal_code text, site_city text);
  `);
  await db.exec(migration);
  await db.exec(`CREATE TRIGGER work_order_customer_link BEFORE INSERT OR UPDATE OF customer_name, street, house_number, postal_code, city, customer_id, project_name, project_id ON public.work_orders FOR EACH ROW EXECUTE FUNCTION public.resolve_task_customer()`);
});

describe("klantenfiche bij elke taak", () => {
  it("maakt een fiche voor een taak uit de automatische mailinlezing (geen aangemelde gebruiker)", async () => {
    await as("", task("Mehmet Duygun"));
    const rows = await customers("Mehmet Duygun");
    expect(rows).toHaveLength(1);
    expect(await linked("Mehmet Duygun")).toEqual([rows[0]!.id]);
  });
  it("koppelt een tweede aanvraag van dezelfde klant aan de bestaande fiche, zonder dubbele", async () => {
    await as("", task("Mehmet Duygun"));
    const rows = await customers("Mehmet Duygun");
    expect(rows).toHaveLength(1);
    expect(await linked("Mehmet Duygun")).toEqual([rows[0]!.id, rows[0]!.id]);
  });
  it("blijft werken voor een taak die de beheerder zelf aanmaakt", async () => {
    await as("admin", task("Kelsey Thys"));
    expect(await customers("Kelsey Thys")).toHaveLength(1);
    expect((await linked("Kelsey Thys"))[0]).not.toBeNull();
  });
  it("geeft een bestaande taak zonder fiche er alsnog een bij het bijwerken", async () => {
    await db.exec(`ALTER TABLE public.work_orders DISABLE TRIGGER work_order_customer_link; ${task("Annie Judong")}; ALTER TABLE public.work_orders ENABLE TRIGGER work_order_customer_link;`);
    expect(await linked("Annie Judong")).toEqual([null]);
    await as("", `UPDATE public.work_orders SET customer_name = customer_name WHERE customer_id IS NULL`);
    expect(await customers("Annie Judong")).toHaveLength(1);
    expect((await linked("Annie Judong"))[0]).not.toBeNull();
  });
  it("laat een ploeg geen klanten aanmaken en slaat een aanvraag zonder naam over", async () => {
    await as("technician", task("Ploeg Klant"));
    expect(await customers("Ploeg Klant")).toHaveLength(0);
    await as("", task("Onbekend"));
    expect(await customers("Onbekend")).toHaveLength(0);
  });
});
