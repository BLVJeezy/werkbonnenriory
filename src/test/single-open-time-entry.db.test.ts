import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0211_single_open_time_entry.sql?raw";

/** De echte migratie: een taak kan maar één lopende tijdregistratie hebben. */
const A = "00000000-0000-4000-8000-0000000000a1", B = "00000000-0000-4000-8000-0000000000b1";
let db: PGlite;
const count = async (wo: string, open = false) =>
  Number((await db.query<{ n: string }>(`SELECT count(*) AS n FROM public.time_entries WHERE work_order_id = '${wo}' ${open ? "AND ended_at IS NULL" : ""}`)).rows[0]!.n);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE public.time_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid NOT NULL, started_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz);
  `);
  await db.exec(migration);
});

describe("één lopende tijdregistratie per taak", () => {
  it("slaat een tweede en derde start over terwijl de klok al loopt, zonder foutmelding", async () => {
    await db.exec(`INSERT INTO public.time_entries (work_order_id) VALUES ('${A}')`);
    await db.exec(`INSERT INTO public.time_entries (work_order_id) VALUES ('${A}')`);
    await db.exec(`INSERT INTO public.time_entries (work_order_id) VALUES ('${A}')`);
    expect(await count(A)).toBe(1);
  });
  it("laat na stoppen opnieuw starten en laat een andere taak ongemoeid", async () => {
    await db.exec(`INSERT INTO public.time_entries (work_order_id) VALUES ('${B}')`);
    expect(await count(B, true)).toBe(1);
    await db.exec(`UPDATE public.time_entries SET ended_at = now() WHERE work_order_id = '${A}' AND ended_at IS NULL`);
    await db.exec(`INSERT INTO public.time_entries (work_order_id) VALUES ('${A}')`);
    expect(await count(A)).toBe(2);
    expect(await count(A, true)).toBe(1);
  });
  it("laat de beheerder afgesloten tijd toevoegen terwijl de klok loopt", async () => {
    await db.exec(`INSERT INTO public.time_entries (work_order_id, started_at, ended_at) VALUES ('${A}', now() - interval '1 hour', now())`);
    expect(await count(A)).toBe(3);
    expect(await count(A, true)).toBe(1);
  });
  it("weigert in de database een afgesloten regel die opnieuw lopend wordt naast een lopende", async () => {
    await expect(db.exec(`UPDATE public.time_entries SET ended_at = NULL WHERE work_order_id = '${A}'`)).rejects.toThrow(/time_entries_one_open_per_work_order/);
  });
});
