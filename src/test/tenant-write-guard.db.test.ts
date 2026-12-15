import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0207_tenant_write_guard.sql?raw";

/**
 * De echte migratie op een minimale testdatabase: een functie met verhoogde rechten (zoals afletteren)
 * mag voor een aangemelde gebruiker nooit een factuur van een ander bedrijf wijzigen.
 */
const HOME = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002";
const HOME_INV = "00000000-0000-4000-8000-0000000000a1", OTHER_INV = "00000000-0000-4000-8000-0000000000a2";
const REC = "00000000-0000-4000-8000-0000000000c1", CUST = "00000000-0000-4000-8000-0000000000d1";
let db: PGlite;
const as = (tenant: string | null, sql: string) =>
  db.exec(`SELECT set_config('test.uid', '${tenant ? "00000000-0000-4000-8000-0000000000ff" : ""}', false), set_config('test.tenant', '${tenant ?? ""}', false); ${sql}`);

beforeAll(async () => {
  db = new PGlite();
  const tables = ["invoices", "fin_invoices", "purchase_invoices", "fin_bank_tx"];
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant', true), '')::uuid $$;
    CREATE FUNCTION public.home_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    ${tables.map((t) => `CREATE TABLE public.${t} (id uuid PRIMARY KEY, tenant_id uuid, paid_amount numeric DEFAULT 0);`).join("\n")}
    CREATE TABLE public.customer_communications (id uuid PRIMARY KEY, tenant_id uuid, storage_path text);
    INSERT INTO public.invoices VALUES ('${HOME_INV}', '${HOME}', 0), ('${OTHER_INV}', '${OTHER}', 0);
    INSERT INTO public.purchase_invoices VALUES ('${HOME_INV}', '${HOME}', 0);
    CREATE FUNCTION public.settle(_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ UPDATE public.invoices SET paid_amount = 100 WHERE id = _id $$;
    CREATE FUNCTION public.settle_purchase(_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ UPDATE public.purchase_invoices SET paid_amount = 100 WHERE id = _id $$;
  `);
  await db.exec(migration);
});

describe("afscherming per bedrijf bij wijzigingen met verhoogde rechten", () => {
  it("weigert dat een beheerder van een ander bedrijf een factuur wijzigt of verwijdert", async () => {
    await expect(as(OTHER, `SELECT public.settle('${HOME_INV}')`)).rejects.toThrow(/TENANT_MISMATCH/);
    await expect(as(OTHER, `SELECT public.settle_purchase('${HOME_INV}')`)).rejects.toThrow(/TENANT_MISMATCH/);
    await expect(as(OTHER, `DELETE FROM public.invoices WHERE id = '${HOME_INV}'`)).rejects.toThrow(/TENANT_MISMATCH/);
    await expect(as(HOME, `SELECT public.settle('${OTHER_INV}')`)).rejects.toThrow(/TENANT_MISMATCH/);
    const r = await db.query<{ paid_amount: string }>(`SELECT paid_amount FROM public.invoices ORDER BY id`);
    expect(r.rows.map((x) => Number(x.paid_amount))).toEqual([0, 0]);
  });
  it("laat het eigen bedrijf en achtergrondtaken zonder gebruiker gewoon werken", async () => {
    await as(HOME, `SELECT public.settle('${HOME_INV}')`);
    await as(OTHER, `SELECT public.settle('${OTHER_INV}')`);
    await as(null, `UPDATE public.invoices SET paid_amount = 50 WHERE id = '${OTHER_INV}'`);
    const r = await db.query<{ paid_amount: string }>(`SELECT paid_amount FROM public.invoices ORDER BY id`);
    expect(r.rows.map((x) => Number(x.paid_amount))).toEqual([100, 50]);
  });
  it("houdt het bestand van een opname in de map van het eigen bedrijf", async () => {
    await as(HOME, `INSERT INTO public.customer_communications VALUES ('${REC}', '${HOME}', '${CUST}/${REC}.mp3')`);
    await expect(as(HOME, `UPDATE public.customer_communications SET storage_path = 't/${OTHER}/${CUST}/${REC}.mp3' WHERE id = '${REC}'`)).rejects.toThrow(/TENANT_MISMATCH/);
    await expect(as(OTHER, `INSERT INTO public.customer_communications VALUES ('${CUST}', '${OTHER}', '${CUST}/${REC}.mp3')`)).rejects.toThrow(/TENANT_MISMATCH/);
    await as(OTHER, `INSERT INTO public.customer_communications VALUES ('${CUST}', '${OTHER}', 't/${OTHER}/${CUST}/${CUST}.mp3')`);
  });
});
