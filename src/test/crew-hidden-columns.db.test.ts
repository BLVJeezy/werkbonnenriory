import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import step1 from "../../drizzle/migrations/0209_crew_hidden_columns_step1.sql?raw";
import lock from "../../drizzle/migrations/0215_crew_hidden_columns_lock.sql?raw";

/**
 * De echte migratie op een minimale testdatabase met dezelfde toegangsregels als de app.
 * Elke ploeg is één login; 'SET ROLE authenticated' is een rechtstreekse aanvraag uit de app.
 */
const T = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const FULL = id(1), NOPRICE = id(2), NOCONTACT = id(3), ADMIN = id(9);
const W_FULL = id(11), W_NOPRICE = id(12), W_NOCONTACT = id(13), W_SIGNED = id(14);
const ACT = id(21), PROD = id(31), MAT = id(41);
let db: PGlite;
const sql = (user: string, q: string) => `RESET ROLE; SELECT set_config('test.uid', '${user}', false); SET ROLE authenticated; ${q}`;
const rows = async <R,>(user: string, q: string) => { await db.exec(sql(user, "")); const r = await db.query<R>(q); await db.exec("RESET ROLE"); return r.rows; };
const run = (user: string, q: string) => db.exec(sql(user, q));
/** Zonder toegangsregels, om te controleren wat er echt in de database staat. */
const raw = async <R,>(q: string) => { await db.exec("RESET ROLE"); return (await db.query<R>(q)).rows; };

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA storage; GRANT USAGE ON SCHEMA auth, storage TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.technicians (id uuid PRIMARY KEY, show_prices boolean, show_contact boolean, tenant_id uuid);
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u = '${ADMIN}' AND r = 'admin' $$;
    CREATE FUNCTION public.has_any_app_role() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid() IS NOT NULL $$;
    CREATE FUNCTION public.my_technician_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT id FROM public.technicians WHERE id = auth.uid() $$;
    CREATE FUNCTION public.my_crew_sees_signed() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${T}'::uuid $$;
    CREATE FUNCTION public.crew_product_allowed(p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE FUNCTION public.storage_rel_name(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT p $$;
    CREATE TABLE public.work_orders (id uuid PRIMARY KEY, tenant_id uuid, technician_id uuid, customer_id uuid, status text NOT NULL DEFAULT 'toegewezen',
      customer_name text, phone text, email text, billing_email text, vat_number text, paid_amount numeric, paid_method text, paid_at timestamptz,
      distance_km numeric, work_notes text, warranty boolean NOT NULL DEFAULT false, no_intervention boolean NOT NULL DEFAULT false, no_answer_at timestamptz,
      signature text, signed_name text, signed_at timestamptz, scheduled_date date);
    CREATE TABLE public.activities (id uuid PRIMARY KEY, tenant_id uuid, name text, hourly_rate numeric, no_intervention_fee numeric NOT NULL DEFAULT 80);
    CREATE TABLE public.products (id uuid PRIMARY KEY, tenant_id uuid, name text, unit text, price numeric NOT NULL DEFAULT 0);
    CREATE TABLE public.materials (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, work_order_id uuid, product_id uuid, name text, quantity numeric, unit text,
      unit_price numeric NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE public.time_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid);
    CREATE TABLE public.work_order_photos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid);
    CREATE TABLE public.work_order_sms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid);
    CREATE TABLE public.customer_ground_plans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid, work_order_id uuid, customer_id uuid, rendered_path text, background_path text);
    CREATE TABLE storage.objects (bucket_id text, name text);
    ALTER TABLE public.work_orders ENABLE ROW LEVEL SECURITY; ALTER TABLE public.activities ENABLE ROW LEVEL SECURITY; ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY; ALTER TABLE public.time_entries ENABLE ROW LEVEL SECURITY; ALTER TABLE public.work_order_photos ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.work_order_sms ENABLE ROW LEVEL SECURITY; ALTER TABLE public.customer_ground_plans ENABLE ROW LEVEL SECURITY; ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "admin all" ON public.work_orders TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
    CREATE POLICY "tech read" ON public.work_orders FOR SELECT TO authenticated USING (technician_id = my_technician_id());
    CREATE POLICY "tech update" ON public.work_orders FOR UPDATE TO authenticated USING (technician_id = my_technician_id() AND status <> 'afgetekend') WITH CHECK (technician_id = my_technician_id());
    CREATE POLICY "activities read" ON public.activities FOR SELECT TO authenticated USING (has_any_app_role());
    CREATE POLICY "products read" ON public.products FOR SELECT TO authenticated USING (has_role(auth.uid(), 'admin') OR crew_product_allowed(id));
    CREATE POLICY "tech own" ON public.materials TO authenticated
      USING (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = materials.work_order_id AND w.technician_id = my_technician_id() AND w.status <> 'afgetekend'))
      WITH CHECK (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = materials.work_order_id AND w.technician_id = my_technician_id() AND w.status <> 'afgetekend'));
    CREATE POLICY "tech own" ON public.time_entries TO authenticated
      USING (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = time_entries.work_order_id AND w.technician_id = my_technician_id() AND w.status <> 'afgetekend'))
      WITH CHECK (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = time_entries.work_order_id AND w.technician_id = my_technician_id() AND w.status <> 'afgetekend'));
    INSERT INTO public.technicians VALUES ('${FULL}', true, true, '${T}'), ('${NOPRICE}', false, true, '${T}'), ('${NOCONTACT}', true, false, '${T}');
    INSERT INTO public.work_orders (id, tenant_id, technician_id, status, customer_name, phone, email, billing_email, vat_number, paid_amount) VALUES
      ('${W_FULL}', '${T}', '${FULL}', 'toegewezen', 'A', '011', 'a@x.be', 'f@x.be', 'BE1', 10),
      ('${W_NOPRICE}', '${T}', '${NOPRICE}', 'toegewezen', 'B', '012', 'b@x.be', 'g@x.be', 'BE2', 20),
      ('${W_NOCONTACT}', '${T}', '${NOCONTACT}', 'toegewezen', 'C', '013', 'c@x.be', 'h@x.be', 'BE3', 30),
      ('${W_SIGNED}', '${T}', '${NOPRICE}', 'afgetekend', 'D', '014', 'd@x.be', NULL, NULL, 99);
    INSERT INTO public.activities VALUES ('${ACT}', '${T}', 'Ontstoppen', 95, 80);
    INSERT INTO public.products VALUES ('${PROD}', '${T}', 'Bocht', 'st', 12.5);
    INSERT INTO public.materials (id, tenant_id, work_order_id, product_id, name, quantity, unit, unit_price) VALUES ('${MAT}', '${T}', '${W_NOPRICE}', '${PROD}', 'Bocht', 2, 'st', 12.5);
  `);
  await db.exec(step1);
  await db.exec(lock);
  await db.exec(`GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;`);
});

describe("een ploeg zonder prijzen", () => {
  it("leest taken, tarieven, producten en materialen niet meer rechtstreeks", async () => {
    expect(await rows(NOPRICE, `SELECT id FROM public.work_orders`)).toEqual([]);
    expect(await rows(NOPRICE, `SELECT id FROM public.activities`)).toEqual([]);
    expect(await rows(NOPRICE, `SELECT id FROM public.products`)).toEqual([]);
    expect(await rows(NOPRICE, `SELECT id FROM public.materials`)).toEqual([]);
  });
  it("krijgt haar taken zonder bedragen, met de klantgegevens die ze wel mag zien", async () => {
    const list = await rows<{ id: string; paid_amount: string | null; phone: string | null }>(NOPRICE, `SELECT id, paid_amount, phone FROM public.crew_work_orders() ORDER BY customer_name`);
    expect(list).toEqual([{ id: W_NOPRICE, paid_amount: null, phone: "012" }, { id: W_SIGNED, paid_amount: null, phone: "014" }]);
    expect(await rows(NOPRICE, `SELECT name, hourly_rate, no_intervention_fee::int AS fee FROM public.crew_activities()`)).toEqual([{ name: "Ontstoppen", hourly_rate: null, fee: 0 }]);
    expect(await rows(NOPRICE, `SELECT name, price::int AS price FROM public.crew_products()`)).toEqual([{ name: "Bocht", price: 0 }]);
    expect(await rows(NOPRICE, `SELECT name, unit_price::int AS p FROM public.crew_materials('${W_NOPRICE}')`)).toEqual([{ name: "Bocht", p: 0 }]);
    expect(await rows(NOPRICE, `SELECT name FROM public.crew_materials('${W_FULL}')`)).toEqual([]);
  });
  it("voert haar taak uit, registreert tijd en materiaal, maar raakt geen bedragen of andere velden aan", async () => {
    await run(NOPRICE, `SELECT public.crew_execute_work_order('${W_NOPRICE}', '{"work_notes":"klaar","status":"bezig"}')`);
    await run(NOPRICE, `INSERT INTO public.time_entries (work_order_id) VALUES ('${W_NOPRICE}')`);
    await run(NOPRICE, `SELECT public.crew_add_material('${W_NOPRICE}', '${PROD}', 3)`);
    await expect(run(NOPRICE, `SELECT public.crew_execute_work_order('${W_NOPRICE}', '{"paid_amount":1}')`)).rejects.toThrow(/uitvoeringsvelden/);
    await expect(run(NOPRICE, `SELECT public.crew_execute_work_order('${W_NOPRICE}', '{"scheduled_date":"2030-01-01"}')`)).rejects.toThrow(/uitvoeringsvelden/);
    await expect(run(NOPRICE, `SELECT public.crew_execute_work_order('${W_FULL}', '{"work_notes":"x"}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
    await expect(run(NOPRICE, `SELECT public.crew_execute_work_order('${W_SIGNED}', '{"work_notes":"x"}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
    await expect(run(NOPRICE, `INSERT INTO public.time_entries (work_order_id) VALUES ('${W_FULL}')`)).rejects.toThrow(/row-level security/);
    await expect(run(NOPRICE, `SELECT public.crew_add_material('${W_FULL}', '${PROD}', 1)`)).rejects.toThrow(/Geen uitvoerbare taak/);
    const wo = await raw(`SELECT work_notes, status, paid_amount::int AS paid_amount FROM public.work_orders WHERE id = '${W_NOPRICE}'`);
    expect(wo[0]).toEqual({ work_notes: "klaar", status: "bezig", paid_amount: 20 });
    // De prijs van het toegevoegde materiaal komt uit het product, niet van de ploeg.
    const mats = await raw(`SELECT quantity::int AS quantity, unit_price::float AS unit_price FROM public.materials WHERE work_order_id = '${W_NOPRICE}' ORDER BY quantity`);
    expect(mats).toEqual([{ quantity: 2, unit_price: 12.5 }, { quantity: 3, unit_price: 12.5 }]);
    await run(NOPRICE, `SELECT public.crew_remove_material('${MAT}')`);
    expect(await raw(`SELECT 1 FROM public.materials WHERE id = '${MAT}'`)).toEqual([]);
  });
});

describe("een ploeg zonder klantgegevens", () => {
  it("krijgt haar taak zonder telefoon, e-mail en btw-nummer, maar met het bedrag", async () => {
    expect(await rows(NOCONTACT, `SELECT id FROM public.work_orders`)).toEqual([]);
    const list = await rows(NOCONTACT, `SELECT customer_name, phone, email, billing_email, vat_number, paid_amount::int AS paid FROM public.crew_work_orders()`);
    expect(list).toEqual([{ customer_name: "C", phone: null, email: null, billing_email: null, vat_number: null, paid: 30 }]);
    expect(await rows(NOCONTACT, `SELECT hourly_rate::int AS rate FROM public.activities`)).toEqual([{ rate: 95 }]);
  });
});

describe("wie alles mag zien", () => {
  it("leest en wijzigt zoals voorheen", async () => {
    expect(await rows(FULL, `SELECT id, paid_amount::int AS paid, phone FROM public.work_orders`)).toEqual([{ id: W_FULL, paid: 10, phone: "011" }]);
    expect(await rows(FULL, `SELECT hourly_rate::int AS rate FROM public.activities`)).toEqual([{ rate: 95 }]);
    expect(await rows(FULL, `SELECT price::float AS price FROM public.products`)).toEqual([{ price: 12.5 }]);
    await run(FULL, `UPDATE public.work_orders SET work_notes = 'ok' WHERE id = '${W_FULL}'; INSERT INTO public.time_entries (work_order_id) VALUES ('${W_FULL}')`);
    await expect(run(FULL, `SELECT public.crew_execute_work_order('${W_FULL}', '{"work_notes":"x"}')`)).rejects.toThrow(/afgeschermde/);
    expect((await rows(ADMIN, `SELECT id FROM public.work_orders`)).length).toBe(4);
    expect(await rows(ADMIN, `SELECT hourly_rate::int AS rate FROM public.activities`)).toEqual([{ rate: 95 }]);
  });
});
