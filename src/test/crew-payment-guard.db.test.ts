import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0289_terminal_reference_and_crew_payment_guard.sql?raw";

/**
 * De echte migratie op een minimale testdatabase: wie mag een betaling op de werkbon noteren, met welk bedrag,
 * en wie mag de optionele terminalbon invullen. Alleen verzonnen gegevens.
 */
const T = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const PLAIN = id(1), NOCONTACT = id(2), NOPAY = id(3), NOPRICE = id(4), EMP = id(5), EMP_NOPAY = id(6), ADMIN = id(9), OUTSIDER = id(8);
const W_PLAIN = id(11), W_NOCONTACT = id(12), W_NOPAY = id(13), W_NOPRICE = id(14), W_PAID = id(15), W_EMP = id(16);
const AT = "2026-12-24T08:00:00Z";
const T2 = "00000000-0000-4000-8000-000000000002", W_FOREIGN = id(17);
let db: PGlite;
const run = (user: string, q: string) => db.exec(`RESET ROLE; SELECT set_config('test.uid', '${user}', false); SET ROLE authenticated; ${q}`).finally(() => db.exec("RESET ROLE"));
const raw = async <R,>(q: string) => { await db.exec("RESET ROLE"); return (await db.query<R>(q)).rows; };
const paid = async (w: string) => (await raw<{ s: string }>(`SELECT coalesce(paid_amount::text,'-')||' '||coalesce(paid_method,'-')||' '||coalesce(paid_terminal_ref,'-')||' '||status AS s FROM public.work_orders WHERE id='${w}'`))[0]?.s;
const pay = (w: string, amount: string, method = "Bancontact", extra = "") => `UPDATE public.work_orders SET paid_amount=${amount}, paid_method='${method}', paid_at='${AT}', status='afgetekend'${extra} WHERE id='${w}'`;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.technicians (id uuid PRIMARY KEY, user_id uuid, show_prices boolean NOT NULL, show_contact boolean NOT NULL, can_payment boolean NOT NULL, tenant_id uuid);
    CREATE TABLE public.tk_employees (id uuid PRIMARY KEY, user_id uuid, active boolean NOT NULL DEFAULT true, current_technician_id uuid, tenant_id uuid);
    CREATE TABLE public.invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_order_id uuid);
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u = '${ADMIN}' AND r = 'admin' $$;
    CREATE FUNCTION public.my_technician_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$
      SELECT coalesce((SELECT id FROM public.technicians WHERE user_id = auth.uid()), (SELECT current_technician_id FROM public.tk_employees WHERE user_id = auth.uid() AND active)) $$;
    CREATE FUNCTION public.tk_my_employee_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT id FROM public.tk_employees WHERE user_id = auth.uid() AND active $$;
    CREATE FUNCTION public.my_crew_sees_signed() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${T}'::uuid $$;
    CREATE FUNCTION public.crew_hides_prices() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT coalesce((SELECT NOT show_prices FROM public.technicians WHERE user_id = auth.uid()), false) $$;
    CREATE FUNCTION public.crew_is_restricted() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT coalesce((SELECT NOT show_prices OR NOT show_contact FROM public.technicians WHERE user_id = auth.uid()), false) $$;
    CREATE TABLE public.work_orders (id uuid PRIMARY KEY, tenant_id uuid, technician_id uuid, status text NOT NULL DEFAULT 'toegewezen', not_needed boolean NOT NULL DEFAULT false,
      customer_name text, paid_amount numeric, paid_method text, paid_at timestamptz, paid_terminal_ref text, distance_km numeric, work_notes text,
      warranty boolean NOT NULL DEFAULT false, no_intervention boolean NOT NULL DEFAULT false, no_answer_at timestamptz, signature text, signed_name text, signed_at timestamptz, scheduled_date date);
    ALTER TABLE public.work_orders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY "admin all" ON public.work_orders TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
    CREATE POLICY "tech read" ON public.work_orders FOR SELECT TO authenticated USING (technician_id = my_technician_id() AND NOT crew_is_restricted());
    CREATE POLICY "tech update" ON public.work_orders FOR UPDATE TO authenticated USING (technician_id = my_technician_id() AND status <> 'afgetekend' AND NOT crew_is_restricted()) WITH CHECK (technician_id = my_technician_id());
    CREATE FUNCTION public.tk_guard_employee_work_order() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
    CREATE TRIGGER a0_employee_execution_only BEFORE INSERT OR DELETE OR UPDATE ON public.work_orders FOR EACH ROW EXECUTE FUNCTION public.tk_guard_employee_work_order();
    INSERT INTO public.technicians VALUES ('${PLAIN}', '${PLAIN}', true, true, true, '${T}'), ('${NOCONTACT}', '${NOCONTACT}', true, false, true, '${T}'),
      ('${NOPAY}', '${NOPAY}', true, true, false, '${T}'), ('${NOPRICE}', '${NOPRICE}', false, true, true, '${T}');
    INSERT INTO public.tk_employees VALUES ('${EMP}', '${EMP}', true, '${PLAIN}', '${T}'), ('${EMP_NOPAY}', '${EMP_NOPAY}', true, '${NOPAY}', '${T}');
    INSERT INTO public.work_orders (id, tenant_id, technician_id, customer_name) VALUES ('${W_PLAIN}', '${T}', '${PLAIN}', 'A'), ('${W_NOCONTACT}', '${T}', '${NOCONTACT}', 'B'),
      ('${W_NOPAY}', '${T}', '${NOPAY}', 'C'), ('${W_NOPRICE}', '${T}', '${NOPRICE}', 'D'), ('${W_EMP}', '${T}', '${PLAIN}', 'E');
    INSERT INTO public.work_orders (id, tenant_id, technician_id, customer_name, status, paid_amount, paid_method, paid_at) VALUES ('${W_PAID}', '${T}', '${PLAIN}', 'F', 'bezig', 100, 'cash', '${AT}');
  `);
  await db.exec(migration);
  await db.exec(`GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;`);
});

describe("betaling op de werkbon noteren", () => {
  it("weigert ongeldige bedragen, betaalwijzen en terminalbonnen, en zet niets gelijk", async () => {
    await expect(run(PLAIN, pay(W_PLAIN, "0"))).rejects.toThrow(/groter dan nul/);
    await expect(run(PLAIN, pay(W_PLAIN, "-5"))).rejects.toThrow(/groter dan nul/);
    await expect(run(PLAIN, pay(W_PLAIN, "371.461"))).rejects.toThrow(/op de cent/);
    await expect(run(PLAIN, pay(W_PLAIN, "371.46", "gratis"))).rejects.toThrow(/betaalwijze/);
    await expect(run(PLAIN, pay(W_PLAIN, "371.46", "cash", ", paid_terminal_ref='X'"))).rejects.toThrow(/Bancontact/);
    await expect(run(PLAIN, pay(W_PLAIN, "371.46", "Bancontact", `, paid_terminal_ref='${"x".repeat(61)}'`))).rejects.toThrow(/60 tekens/);
    await expect(run(PLAIN, `UPDATE public.work_orders SET paid_amount=371.46 WHERE id='${W_PLAIN}'`)).rejects.toThrow(/groter dan nul|betaalwijze/);
    expect(await paid(W_PLAIN)).toBe("- - - toegewezen");
  });
  it("bewaart exact het bevestigde bedrag van een gewone ploeg, ook lager dan het totaal", async () => {
    await run(PLAIN, pay(W_PLAIN, "371.46", "Bancontact", ", paid_terminal_ref='BON-1'"));
    expect(await paid(W_PLAIN)).toBe("371.46 Bancontact BON-1 afgetekend");
    await run(PLAIN, `UPDATE public.work_orders SET paid_amount=371.66 WHERE id='${W_PLAIN}'`);
    expect(await paid(W_PLAIN)).toBe("371.46 Bancontact BON-1 afgetekend");
  });
  it("laat een ploeg een al genoteerde betaling niet aanpassen; de beheerder wel", async () => {
    await expect(run(PLAIN, `UPDATE public.work_orders SET paid_amount=1 WHERE id='${W_PAID}'`)).rejects.toThrow(/al afgerekend/);
    await run(ADMIN, `UPDATE public.work_orders SET paid_amount=99.5, paid_terminal_ref='ADM' WHERE id='${W_PAID}'`);
    expect(await paid(W_PAID)).toBe("99.5 cash ADM bezig");
    await run(ADMIN, `UPDATE public.work_orders SET paid_amount=NULL, paid_method=NULL, paid_at=NULL, paid_terminal_ref=NULL WHERE id='${W_PAID}'`);
    expect(await paid(W_PAID)).toBe("- - - bezig");
  });
  it("weigert ploegen zonder afrekenrecht of zonder prijzen, en bonnen van een andere ploeg", async () => {
    await expect(run(NOPAY, pay(W_NOPAY, "371.66", "cash"))).rejects.toThrow(/mag niet afrekenen/);
    await expect(run(NOPAY, `UPDATE public.work_orders SET paid_terminal_ref='X' WHERE id='${W_NOPAY}'`)).rejects.toThrow(/mag niet afrekenen/);
    await run(NOPAY, `UPDATE public.work_orders SET work_notes='klaar', status='afgetekend' WHERE id='${W_NOPAY}'`);
    expect(await paid(W_NOPAY)).toBe("- - - afgetekend");
    await expect(run(NOPRICE, `SELECT public.crew_execute_work_order('${W_NOPRICE}', '{"paid_amount":371.66,"paid_method":"cash","paid_at":"${AT}"}')`)).rejects.toThrow(/uitvoeringsvelden/);
    await expect(run(NOPRICE, `SELECT public.crew_execute_work_order('${W_NOPRICE}', '{"paid_terminal_ref":"X"}')`)).rejects.toThrow(/uitvoeringsvelden/);
    await run(PLAIN, pay(W_NOPAY, "5", "cash"));
    await run(OUTSIDER, pay(W_EMP, "5", "cash"));
    expect(await paid(W_NOPAY)).toBe("- - - afgetekend");
    expect(await paid(W_EMP)).toBe("- - - toegewezen");
  });
  it("laat een ploeg met verborgen klantgegevens afrekenen met terminalbon, alleen via haar eigen weg", async () => {
    await run(NOCONTACT, `UPDATE public.work_orders SET work_notes='x' WHERE id='${W_NOCONTACT}'`);
    expect((await raw<{ work_notes: string | null }>(`SELECT work_notes FROM public.work_orders WHERE id='${W_NOCONTACT}'`))[0]?.work_notes).toBeNull();
    await expect(run(NOCONTACT, `SELECT public.crew_execute_work_order('${W_NOCONTACT}', '{"customer_name":"x"}')`)).rejects.toThrow(/uitvoeringsvelden/);
    await expect(run(NOCONTACT, `SELECT public.crew_execute_work_order('${W_EMP}', '{"work_notes":"x"}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
    await expect(run(NOCONTACT, `SELECT public.crew_execute_work_order('${W_NOCONTACT}', '{"paid_amount":0,"paid_method":"Bancontact","paid_at":"${AT}"}')`)).rejects.toThrow(/groter dan nul/);
    await run(NOCONTACT, `SELECT public.crew_execute_work_order('${W_NOCONTACT}', '{"paid_amount":371.46,"paid_method":"Bancontact","paid_at":"${AT}","paid_terminal_ref":"BON-2","status":"afgetekend"}')`);
    expect(await paid(W_NOCONTACT)).toBe("371.46 Bancontact BON-2 afgetekend");
    await expect(run(NOCONTACT, `SELECT public.crew_execute_work_order('${W_NOCONTACT}', '{"paid_amount":371.66}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
  });
  it("laat een persoonlijke medewerkerlogin een deelbetaling noteren op de taak van de eigen ploeg, en niets anders", async () => {
    await db.exec(`DROP TRIGGER a0_employee_execution_only ON public.work_orders;
      CREATE TRIGGER a0_employee_execution_only BEFORE INSERT OR DELETE OR UPDATE ON public.work_orders FOR EACH ROW EXECUTE FUNCTION public.tk_guard_employee_work_order();`);
    await expect(run(EMP, `SELECT public.tk_my_execute_work_order('${W_EMP}', '{"scheduled_date":"2030-01-01"}')`)).rejects.toThrow(/uitvoeringsvelden/);
    await expect(run(EMP, `SELECT public.tk_my_execute_work_order('${W_NOCONTACT}', '{"work_notes":"x"}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
    await expect(run(EMP, `UPDATE public.work_orders SET customer_name='x' WHERE id='${W_EMP}'`)).rejects.toThrow(/alleen de uitvoering/);
    await raw(`UPDATE public.work_orders SET status='toegewezen' WHERE id='${W_NOPAY}'`);
    await expect(run(EMP_NOPAY, `UPDATE public.work_orders SET paid_terminal_ref='X' WHERE id='${W_NOPAY}'`)).rejects.toThrow(/mag niet afrekenen/);
    // Een taak van een ander bedrijf blijft dicht, ook als ze (foutief) aan dezelfde ploeg hangt.
    await raw(`INSERT INTO public.work_orders (id, tenant_id, technician_id, customer_name) VALUES ('${W_FOREIGN}', '${T2}', '${PLAIN}', 'Z')`);
    await expect(run(EMP, `SELECT public.tk_my_execute_work_order('${W_FOREIGN}', '{"paid_amount":200,"paid_method":"cash","paid_at":"${AT}"}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
    expect(await paid(W_FOREIGN)).toBe("- - - toegewezen");
    await raw(`UPDATE public.work_orders SET technician_id='${NOCONTACT}' WHERE id='${W_FOREIGN}'`);
    await expect(run(NOCONTACT, `SELECT public.crew_execute_work_order('${W_FOREIGN}', '{"work_notes":"x"}')`)).rejects.toThrow(/Geen uitvoerbare taak/);
    expect((await raw<{ n: string | null }>(`SELECT work_notes n FROM public.work_orders WHERE id='${W_FOREIGN}'`))[0]?.n).toBeNull();
    await run(EMP, `SELECT public.tk_my_execute_work_order('${W_EMP}', '{"paid_amount":200,"paid_method":"Bancontact","paid_at":"${AT}","paid_terminal_ref":"BON-3","status":"afgetekend"}')`);
    expect(await paid(W_EMP)).toBe("200 Bancontact BON-3 afgetekend");
  });
});
