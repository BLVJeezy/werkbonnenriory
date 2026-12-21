import { describe, expect, it, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0230_policy_speed.sql?raw";

/**
 * De versnelling mag niets veranderen aan wie wat ziet of aanpast.
 * Dezelfde toegangsregels als in de app (vóór de migratie), met per login een volledige opname van
 * wat leesbaar, aanpasbaar, verwijderbaar en toevoegbaar is; na de migratie moet die opname identiek zijn.
 */
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const ADMIN_A = id(1), ADMIN_B = id(2), CREW_OPEN = id(3), CREW_RESTRICTED = id(4), CREW_SIGNED = id(5), MARKETING = id(6), STRANGER = id(7), EMPLOYEE = id(8);
const USERS = { ADMIN_A, ADMIN_B, CREW_OPEN, CREW_RESTRICTED, CREW_SIGNED, MARKETING, STRANGER, EMPLOYEE };
const T_OPEN = id(11), T_RESTRICTED = id(12), T_SIGNED = id(13), T_OTHER = id(14);
const CA = id(21), CB = id(22);
const TABLES = ["work_orders", "time_entries", "materials", "work_order_photos", "technicians", "fin_invoices", "fin_invoice_lines", "fin_bank_tx", "fin_journal_entries", "fin_journal_lines"] as const;
let db: PGlite;

const as = async <R,>(user: string, q: string): Promise<R[]> => {
  const out = await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${user}', false); SET ROLE authenticated; ${q}`);
  await db.exec("RESET ROLE");
  return (out[out.length - 1]?.rows ?? []) as R[];
};
/** Probeert iets en draait het altijd terug; geeft de geraakte id's of 'geweigerd'. */
const attempt = async (user: string, q: string): Promise<string[] | "geweigerd"> => {
  await db.exec(`RESET ROLE; SELECT set_config('test.uid', '${user}', false); BEGIN; SET LOCAL ROLE authenticated;`);
  try { const r = await db.query<{ id: string }>(q); return r.rows.map((x) => x.id).sort(); }
  catch { return "geweigerd"; }
  finally { await db.exec("ROLLBACK; RESET ROLE;"); }
};

const NEW = id(99);
const INSERTS: Record<string, string> = {
  "taak voor eigen ploeg": `INSERT INTO work_orders (id, technician_id, status) VALUES ('${NEW}', '${T_OPEN}', 'toegewezen') RETURNING id`,
  "tijd op open taak van open ploeg": `INSERT INTO time_entries (id, work_order_id) VALUES ('${NEW}', '${id(31)}') RETURNING id`,
  "tijd op afgetekende bon van open ploeg": `INSERT INTO time_entries (id, work_order_id) VALUES ('${NEW}', '${id(32)}') RETURNING id`,
  "tijd op open taak van afgeschermde ploeg": `INSERT INTO time_entries (id, work_order_id) VALUES ('${NEW}', '${id(33)}') RETURNING id`,
  "materiaal op open taak van open ploeg": `INSERT INTO materials (id, work_order_id) VALUES ('${NEW}', '${id(31)}') RETURNING id`,
  "materiaal op open taak van afgeschermde ploeg": `INSERT INTO materials (id, work_order_id) VALUES ('${NEW}', '${id(33)}') RETURNING id`,
  "foto op open taak van afgeschermde ploeg": `INSERT INTO work_order_photos (id, work_order_id) VALUES ('${NEW}', '${id(33)}') RETURNING id`,
  "ploeg toevoegen": `INSERT INTO technicians (id, show_prices, show_signed) VALUES ('${NEW}', true, false) RETURNING id`,
  "factuur als A in bedrijf A": `INSERT INTO fin_invoices (id, user_id, company_id) VALUES ('${NEW}', '${ADMIN_A}', '${CA}') RETURNING id`,
  "factuur als A in bedrijf B": `INSERT INTO fin_invoices (id, user_id, company_id) VALUES ('${NEW}', '${ADMIN_A}', '${CB}') RETURNING id`,
  "factuur als B in bedrijf B": `INSERT INTO fin_invoices (id, user_id, company_id) VALUES ('${NEW}', '${ADMIN_B}', '${CB}') RETURNING id`,
  "factuur zonder bedrijf": `INSERT INTO fin_invoices (id, user_id, company_id) VALUES ('${NEW}', '${ADMIN_A}', NULL) RETURNING id`,
  "bankregel als A in bedrijf A": `INSERT INTO fin_bank_tx (id, user_id, company_id) VALUES ('${NEW}', '${ADMIN_A}', '${CA}') RETURNING id`,
  "factuurlijn als A op factuur A": `INSERT INTO fin_invoice_lines (id, user_id, invoice_id) VALUES ('${NEW}', '${ADMIN_A}', '${id(61)}') RETURNING id`,
  "factuurlijn als A op factuur B": `INSERT INTO fin_invoice_lines (id, user_id, invoice_id) VALUES ('${NEW}', '${ADMIN_A}', '${id(62)}') RETURNING id`,
};

async function snapshot() {
  const out: Record<string, unknown> = {};
  for (const [name, user] of Object.entries(USERS)) {
    for (const t of TABLES) {
      out[`${name} leest ${t}`] = (await as<{ id: string }>(user, `SELECT id FROM ${t} ORDER BY id`)).map((r) => r.id);
      out[`${name} wijzigt ${t}`] = await attempt(user, `UPDATE ${t} SET id = id RETURNING id`);
      out[`${name} verwijdert ${t}`] = await attempt(user, `DELETE FROM ${t} RETURNING id`);
    }
    for (const [label, q] of Object.entries(INSERTS)) out[`${name} voegt toe: ${label}`] = await attempt(user, q);
  }
  return out;
}

let before: Record<string, unknown>;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TYPE public.app_role AS ENUM ('admin', 'technician', 'marketing', 'customer');
    CREATE TABLE public.user_roles (user_id uuid, role public.app_role);
    CREATE TABLE public.technicians (id uuid PRIMARY KEY, user_id uuid, show_prices boolean NOT NULL DEFAULT true, show_signed boolean NOT NULL DEFAULT false, external_planning boolean NOT NULL DEFAULT false);
    CREATE TABLE public.tk_employees (id uuid PRIMARY KEY, user_id uuid, active boolean NOT NULL DEFAULT true, current_technician_id uuid);
    CREATE TABLE public.tk_employee_crews (employee_id uuid, technician_id uuid);
    CREATE TABLE public.work_orders (id uuid PRIMARY KEY, technician_id uuid, status text NOT NULL DEFAULT 'toegewezen');
    CREATE TABLE public.time_entries (id uuid PRIMARY KEY, work_order_id uuid);
    CREATE TABLE public.materials (id uuid PRIMARY KEY, work_order_id uuid);
    CREATE TABLE public.work_order_photos (id uuid PRIMARY KEY, work_order_id uuid);
    CREATE TABLE public.companies (id uuid PRIMARY KEY, user_id uuid);
    CREATE TABLE public.fin_invoices (id uuid PRIMARY KEY, user_id uuid, company_id uuid);
    CREATE TABLE public.fin_invoice_lines (id uuid PRIMARY KEY, user_id uuid, invoice_id uuid);
    CREATE TABLE public.fin_bank_tx (id uuid PRIMARY KEY, user_id uuid, company_id uuid);
    CREATE TABLE public.fin_journal_entries (id uuid PRIMARY KEY, user_id uuid, company_id uuid);
    CREATE TABLE public.fin_journal_lines (id uuid PRIMARY KEY, user_id uuid, company_id uuid, entry_id uuid);

    CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = _user_id AND r.role = _role)
        AND (_role <> 'marketing' OR NOT EXISTS (SELECT 1 FROM public.tk_employees e WHERE e.user_id = _user_id AND NOT e.active)) $$;
    CREATE FUNCTION public.my_technician_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT COALESCE((SELECT t.id FROM public.technicians t WHERE t.user_id = auth.uid() LIMIT 1),
        (SELECT e.current_technician_id FROM public.tk_employees e
          JOIN public.tk_employee_crews ec ON ec.employee_id = e.id AND ec.technician_id = e.current_technician_id
          JOIN public.technicians t ON t.id = ec.technician_id
         WHERE e.user_id = auth.uid() AND e.active AND NOT t.external_planning LIMIT 1)) $$;
    CREATE FUNCTION public.my_crew_sees_signed() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT COALESCE((SELECT show_signed FROM public.technicians WHERE id = public.my_technician_id() LIMIT 1), false) $$;
    CREATE FUNCTION public.crew_hides_prices() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT NOT public.has_role(auth.uid(), 'admin')
         AND COALESCE((SELECT NOT t.show_prices FROM public.technicians t WHERE t.id = public.my_technician_id()), false) $$;
    CREATE FUNCTION public.crew_is_restricted() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$ SELECT public.crew_hides_prices() $$;
    CREATE FUNCTION public.crew_owns_work_order(_id uuid, _open boolean DEFAULT false) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT EXISTS (SELECT 1 FROM public.work_orders w WHERE w.id = _id AND w.technician_id = public.my_technician_id()
        AND (w.status <> 'afgetekend' OR (NOT _open AND public.my_crew_sees_signed()))) $$;
    CREATE FUNCTION public.owns_company(_company uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT public.has_role(auth.uid(),'admin') AND EXISTS(SELECT 1 FROM public.companies WHERE id=_company AND user_id=auth.uid()) $$;
    CREATE FUNCTION public.owns_fin_invoice(_inv uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
      SELECT EXISTS(SELECT 1 FROM public.fin_invoices WHERE id=_inv AND user_id=auth.uid() AND public.owns_company(company_id)) $$;

    GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated;
    REVOKE ALL ON public.user_roles, public.companies, public.tk_employees, public.tk_employee_crews FROM authenticated;
    GRANT SELECT ON public.tk_employees, public.tk_employee_crews TO authenticated;
    ALTER TABLE public.work_orders ENABLE ROW LEVEL SECURITY; ALTER TABLE public.time_entries ENABLE ROW LEVEL SECURITY; ALTER TABLE public.materials ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.work_order_photos ENABLE ROW LEVEL SECURITY; ALTER TABLE public.technicians ENABLE ROW LEVEL SECURITY; ALTER TABLE public.fin_invoices ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.fin_invoice_lines ENABLE ROW LEVEL SECURITY; ALTER TABLE public.fin_bank_tx ENABLE ROW LEVEL SECURITY; ALTER TABLE public.fin_journal_entries ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.fin_journal_lines ENABLE ROW LEVEL SECURITY;

    CREATE POLICY "admin all" ON public.work_orders TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
    CREATE POLICY "tech read" ON public.work_orders FOR SELECT TO authenticated USING (technician_id = my_technician_id() AND (status <> 'afgetekend' OR my_crew_sees_signed()) AND NOT crew_is_restricted());
    CREATE POLICY "tech update" ON public.work_orders FOR UPDATE TO authenticated USING (technician_id = my_technician_id() AND status <> 'afgetekend' AND NOT crew_is_restricted()) WITH CHECK (technician_id = my_technician_id());
  `);
  for (const t of ["time_entries", "materials", "work_order_photos"]) {
    const prices = t === "materials" ? " AND (NOT crew_hides_prices())" : "";
    await db.exec(`
      CREATE POLICY "admin all" ON public.${t} TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
      CREATE POLICY "restricted crew own" ON public.${t} TO authenticated USING (crew_is_restricted()${prices} AND crew_owns_work_order(work_order_id, true)) WITH CHECK (crew_is_restricted()${prices} AND crew_owns_work_order(work_order_id, true));
      CREATE POLICY "restricted crew read" ON public.${t} FOR SELECT TO authenticated USING (crew_is_restricted()${prices} AND crew_owns_work_order(work_order_id, false));
      CREATE POLICY "tech own" ON public.${t} TO authenticated
        USING (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = ${t}.work_order_id AND w.technician_id = my_technician_id() AND w.status <> 'afgetekend'))
        WITH CHECK (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = ${t}.work_order_id AND w.technician_id = my_technician_id() AND w.status <> 'afgetekend'));
      CREATE POLICY "tech read" ON public.${t} FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM work_orders w WHERE w.id = ${t}.work_order_id AND w.technician_id = my_technician_id()));
    `);
  }
  await db.exec(`
    CREATE POLICY "marketing photos read" ON public.work_order_photos FOR SELECT TO authenticated USING (has_role(auth.uid(), 'marketing'));
    CREATE POLICY "admin all" ON public.technicians TO authenticated USING (has_role(auth.uid(), 'admin')) WITH CHECK (has_role(auth.uid(), 'admin'));
    CREATE POLICY "employee read assigned technician" ON public.technicians FOR SELECT TO authenticated USING (id = my_technician_id());
    CREATE POLICY "tech own" ON public.technicians FOR SELECT TO authenticated USING (user_id = auth.uid());
    CREATE POLICY "employee read allowed technicians" ON public.technicians FOR SELECT TO authenticated
      USING (EXISTS (SELECT 1 FROM tk_employee_crews ec JOIN tk_employees e ON e.id = ec.employee_id WHERE ec.technician_id = technicians.id AND e.user_id = auth.uid() AND e.active = true));
    CREATE POLICY finance_owner ON public.fin_invoices TO authenticated USING (user_id = auth.uid() AND owns_company(company_id)) WITH CHECK (user_id = auth.uid() AND owns_company(company_id));
    CREATE POLICY finance_owner ON public.fin_bank_tx TO authenticated USING (user_id = auth.uid() AND owns_company(company_id)) WITH CHECK (user_id = auth.uid() AND owns_company(company_id));
    CREATE POLICY finance_lines_owner ON public.fin_invoice_lines TO authenticated USING (user_id = auth.uid() AND owns_fin_invoice(invoice_id)) WITH CHECK (user_id = auth.uid() AND owns_fin_invoice(invoice_id));
    CREATE POLICY finance_journal_read ON public.fin_journal_entries FOR SELECT TO authenticated USING (user_id = auth.uid() AND owns_company(company_id));
    CREATE POLICY finance_journal_delete ON public.fin_journal_entries FOR DELETE TO authenticated USING (user_id = auth.uid() AND owns_company(company_id));
    CREATE POLICY finance_posted_read ON public.fin_journal_lines FOR SELECT TO authenticated USING (user_id = auth.uid() AND owns_company(company_id));

    INSERT INTO user_roles VALUES ('${ADMIN_A}','admin'), ('${ADMIN_B}','admin'), ('${CREW_OPEN}','technician'), ('${CREW_RESTRICTED}','technician'), ('${CREW_SIGNED}','technician'), ('${MARKETING}','marketing'), ('${EMPLOYEE}','technician');
    INSERT INTO technicians (id, user_id, show_prices, show_signed) VALUES ('${T_OPEN}','${CREW_OPEN}',true,false), ('${T_RESTRICTED}','${CREW_RESTRICTED}',false,true), ('${T_SIGNED}','${CREW_SIGNED}',true,true), ('${T_OTHER}',NULL,true,false);
    INSERT INTO tk_employees VALUES ('${id(15)}','${EMPLOYEE}',true,'${T_OTHER}');
    INSERT INTO tk_employee_crews VALUES ('${id(15)}','${T_OTHER}'), ('${id(15)}','${T_SIGNED}');
    INSERT INTO work_orders VALUES ('${id(31)}','${T_OPEN}','toegewezen'), ('${id(32)}','${T_OPEN}','afgetekend'), ('${id(33)}','${T_RESTRICTED}','toegewezen'), ('${id(34)}','${T_RESTRICTED}','afgetekend'),
      ('${id(35)}','${T_SIGNED}','toegewezen'), ('${id(36)}','${T_SIGNED}','afgetekend'), ('${id(37)}','${T_OTHER}','toegewezen'), ('${id(38)}',NULL,'nieuw');
    INSERT INTO time_entries SELECT ('00000000-0000-4000-8000-0000000001' || right(id::text, 2))::uuid, id FROM work_orders;
    INSERT INTO materials SELECT ('00000000-0000-4000-8000-0000000002' || right(id::text, 2))::uuid, id FROM work_orders;
    INSERT INTO work_order_photos SELECT ('00000000-0000-4000-8000-0000000003' || right(id::text, 2))::uuid, id FROM work_orders;
    INSERT INTO companies VALUES ('${CA}','${ADMIN_A}'), ('${CB}','${ADMIN_B}');
    INSERT INTO fin_invoices VALUES ('${id(61)}','${ADMIN_A}','${CA}'), ('${id(62)}','${ADMIN_B}','${CB}'), ('${id(63)}','${ADMIN_A}','${CB}'), ('${id(64)}','${ADMIN_A}',NULL), ('${id(65)}','${MARKETING}','${CA}');
    INSERT INTO fin_invoice_lines VALUES ('${id(71)}','${ADMIN_A}','${id(61)}'), ('${id(72)}','${ADMIN_B}','${id(62)}'), ('${id(73)}','${ADMIN_A}','${id(62)}'), ('${id(74)}','${ADMIN_A}','${id(63)}'), ('${id(75)}','${ADMIN_A}',NULL);
    INSERT INTO fin_bank_tx VALUES ('${id(81)}','${ADMIN_A}','${CA}'), ('${id(82)}','${ADMIN_B}','${CB}'), ('${id(83)}','${ADMIN_A}','${CB}'), ('${id(84)}','${ADMIN_A}',NULL);
    INSERT INTO fin_journal_entries VALUES ('${id(85)}','${ADMIN_A}','${CA}'), ('${id(86)}','${ADMIN_B}','${CB}'), ('${id(87)}','${ADMIN_B}','${CA}');
    INSERT INTO fin_journal_lines VALUES ('${id(91)}','${ADMIN_A}','${CA}','${id(85)}'), ('${id(92)}','${ADMIN_B}','${CB}','${id(86)}'), ('${id(93)}','${ADMIN_A}','${CB}','${id(86)}');
  `);
  before = await snapshot();
  await db.exec(migration);
}, 120_000);

describe("snellere toegangsregels", () => {
  it("de opname vóór de migratie bevat de bekende regels (anders bewijst de vergelijking niets)", () => {
    expect(before["ADMIN_A leest work_orders"]).toHaveLength(8);
    expect(before["CREW_OPEN leest work_orders"]).toEqual([id(31)]);
    expect(before["CREW_SIGNED leest work_orders"]).toEqual([id(35), id(36)]);
    expect(before["CREW_RESTRICTED leest work_orders"]).toEqual([]);
    expect(before["CREW_RESTRICTED leest time_entries"]).toHaveLength(2);
    expect(before["CREW_RESTRICTED leest materials"]).toEqual([]);
    expect(before["STRANGER leest work_orders"]).toEqual([]);
    expect(before["MARKETING leest work_order_photos"]).toHaveLength(8);
    expect(before["ADMIN_A leest fin_invoices"]).toEqual([id(61)]);
    expect(before["ADMIN_B leest fin_invoices"]).toEqual([id(62)]);
    expect(before["ADMIN_A leest fin_invoice_lines"]).toEqual([id(71)]);
    expect(before["ADMIN_A voegt toe: factuur als A in bedrijf B"]).toBe("geweigerd");
    expect(before["ADMIN_A voegt toe: factuur zonder bedrijf"]).toBe("geweigerd");
    expect(before["ADMIN_A voegt toe: factuur als A in bedrijf A"]).toEqual([NEW]);
    expect(before["CREW_OPEN voegt toe: tijd op afgetekende bon van open ploeg"]).toBe("geweigerd");
    expect(before["CREW_OPEN voegt toe: tijd op open taak van open ploeg"]).toEqual([NEW]);
    expect(before["EMPLOYEE leest technicians"]).toEqual([T_SIGNED, T_OTHER].sort());
  });

  it("na de migratie ziet en wijzigt elke login exact hetzelfde als ervoor", async () => {
    expect(await snapshot()).toEqual(before);
  }, 120_000);

  it("de lijst met eigen bedrijven is niet oproepbaar zonder login", async () => {
    const r = await db.query<{ anon: boolean; auth: boolean }>(
      "SELECT has_function_privilege('anon', 'public.my_company_ids()', 'EXECUTE') AS anon, has_function_privilege('authenticated', 'public.my_company_ids()', 'EXECUTE') AS auth");
    expect(r.rows[0]).toEqual({ anon: false, auth: true });
  });

  it("de beheerdersvraag wordt één keer per aanvraag gesteld, niet per rij", async () => {
    const plan = (await as<Record<string, string>>(ADMIN_A, "EXPLAIN SELECT * FROM time_entries")).map((r) => Object.values(r)[0]).join("\n");
    expect(plan).toContain("InitPlan");
  });
});
