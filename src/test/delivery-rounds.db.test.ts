import { beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import migration from "../../drizzle/migrations/0213_delivery_rounds.sql?raw";
import readFix from "../../drizzle/migrations/0214_delivery_rounds_employee_read.sql?raw";
import copyMigration from "../../drizzle/migrations/0216_delivery_round_copy.sql?raw";
import adminRecipient from "../../drizzle/migrations/0218_delivery_admin_recipient.sql?raw";
import contactPerson from "../../drizzle/migrations/0222_delivery_stop_contact_person.sql?raw";

/** De echte migratie: de beheerder stelt een rondbrenglijst samen, alleen de toegewezen medewerker vinkt af. */
const HOME = "00000000-0000-4000-8000-000000000001", OTHER = "00000000-0000-4000-8000-000000000002";
const ADMIN = "00000000-0000-4000-8000-0000000000a0", ANN = "00000000-0000-4000-8000-0000000000a1", BOB = "00000000-0000-4000-8000-0000000000b1";
const E_ANN = "00000000-0000-4000-8000-0000000000e1", E_BOB = "00000000-0000-4000-8000-0000000000e2";
const C1 = "00000000-0000-4000-8000-0000000000c1", C2 = "00000000-0000-4000-8000-0000000000c2", C_OTHER = "00000000-0000-4000-8000-0000000000c9";
let db: PGlite;
let round = "";
/** Een rechtstreekse aanvraag uit de app als deze gebruiker. */
const as = (uid: string, role: "admin" | "technician") =>
  `RESET ROLE; SELECT set_config('test.uid', '${uid}', false), set_config('test.role', '${role}', false); SET ROLE authenticated;`;
/** Eén leesvraag; een voorafgaande rolwissel (as(...) of RESET ROLE) loopt apart, want een leesvraag is één opdracht. */
const rows = async <T,>(sql: string) => {
  const cut = sql.lastIndexOf("SELECT ");
  await db.exec(sql.slice(0, cut) || "RESET ROLE;");
  return (await db.query<T>(sql.slice(cut))).rows;
};
const stopOf = async (customer: string) => (await rows<{ id: string; status: string; note: string | null }>(
  `RESET ROLE; SELECT id, status, note FROM public.delivery_stops WHERE customer_id = '${customer}'`))[0]!;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid, r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u IS NOT NULL AND current_setting('test.role', true) = r $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT coalesce(nullif(current_setting('test.tenant',true),'')::uuid,'${HOME}'::uuid) $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${HOME}'::uuid $$;
    CREATE TABLE public.tenants (id uuid PRIMARY KEY);
    CREATE TABLE public.tk_employees (id uuid PRIMARY KEY, tenant_id uuid, name text, active boolean DEFAULT true, user_id uuid);
    CREATE TABLE public.customers (id uuid PRIMARY KEY, tenant_id uuid, name text, street text, house_number text, postal_code text, city text, phone text);
    CREATE FUNCTION public.tk_my_employee_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT id FROM public.tk_employees WHERE user_id = auth.uid() AND active LIMIT 1 $$;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id IS NULL THEN NEW.tenant_id := public.default_tenant_id(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    DECLARE v uuid; v_ref uuid; BEGIN
      v_ref := nullif(to_jsonb(NEW) ->> TG_ARGV[1], '')::uuid;
      IF v_ref IS NOT NULL THEN EXECUTE format('SELECT tenant_id FROM public.%I WHERE id = $1', TG_ARGV[0]) INTO v USING v_ref; END IF;
      IF v IS NOT NULL THEN
        IF NEW.tenant_id IS NOT NULL AND NEW.tenant_id <> v THEN RAISE EXCEPTION 'Verwijzing naar gegevens van een ander bedrijf geweigerd' USING ERRCODE = '42501'; END IF;
        NEW.tenant_id := v;
      END IF;
      RETURN NEW; END $$;
    INSERT INTO public.tenants VALUES ('${HOME}'), ('${OTHER}');
    INSERT INTO public.tk_employees VALUES ('${E_ANN}', '${HOME}', 'Ann', true, '${ANN}'), ('${E_BOB}', '${HOME}', 'Bob', true, '${BOB}');
    INSERT INTO public.customers VALUES ('${C1}', '${HOME}', 'Klant Een', 'Dorpsstraat', '1', '3740', 'Bilzen', '0470'),
      ('${C2}', '${HOME}', 'Klant Twee', 'Kerkstraat', '2', '3740', 'Bilzen', '0471'), ('${C_OTHER}', '${OTHER}', 'Vreemde Klant', 'Elders', '9', '9000', 'Gent', '0472');
  `);
  // Zoals in de echte database: een aangemelde gebruiker mag tk_my_employee_id() niet zelf uitvoeren, en leest van tk_employees alleen de eigen rij.
  await db.exec(`REVOKE EXECUTE ON FUNCTION public.tk_my_employee_id() FROM PUBLIC; GRANT SELECT ON public.tk_employees TO authenticated;
    ALTER TABLE public.tk_employees ENABLE ROW LEVEL SECURITY; CREATE POLICY own ON public.tk_employees FOR SELECT TO authenticated USING (user_id = auth.uid());`);
  await db.exec(migration);
  await db.exec(readFix);
  await db.exec(`ALTER TABLE public.tenants ADD COLUMN name text DEFAULT 'Bedrijf';
    CREATE FUNCTION public.is_global_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u = '${ADMIN}'::uuid AND current_setting('test.global', true) = 'yes' $$;`);
  await db.exec(copyMigration);
  await db.exec(`CREATE TABLE auth.users(id uuid PRIMARY KEY,email text);
    CREATE TABLE public.user_roles(user_id uuid,tenant_id uuid,role text);
    CREATE TABLE public.platform_admins(user_id uuid,company_login boolean);
    INSERT INTO auth.users VALUES ('${ADMIN}','beheerder@home.test'),('${BOB}','beheerder@other.test');
    INSERT INTO user_roles VALUES ('${ADMIN}','${HOME}','admin'),('${BOB}','${OTHER}','admin');`);
  await db.exec(adminRecipient);
});

describe("rondbrenglijsten", () => {
  it("laat alleen de beheerder een lijst samenstellen en neemt geen klanten van een ander bedrijf mee", async () => {
    await expect(db.exec(`${as(ANN, "technician")} SELECT public.delivery_round_save(NULL, 'Geschenken', '${E_ANN}', ARRAY['${C1}']::uuid[])`)).rejects.toThrow(/Alleen de beheerder/);
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_round_save(NULL, 'Geschenken', '${E_ANN}', ARRAY['${C1}', '${C2}', '${C_OTHER}']::uuid[])`);
    const stops = await rows<{ customer_name: string; status: string; round_id: string }>(`RESET ROLE; SELECT customer_name, status, round_id FROM public.delivery_stops ORDER BY customer_name`);
    expect(stops.map((s) => [s.customer_name, s.status])).toEqual([["Klant Een", "open"], ["Klant Twee", "open"]]);
    round = stops[0]!.round_id;
  });
  it("zet een klant nooit twee keer op dezelfde lijst", async () => {
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_round_save('${round}', NULL, NULL, ARRAY['${C1}']::uuid[])`);
    expect(await rows(`RESET ROLE; SELECT 1 FROM public.delivery_stops`)).toHaveLength(2);
  });
  it("toont de lijst alleen aan de toegewezen medewerker, met naam en adres maar zonder klantenfiche", async () => {
    expect(await rows(`${as(ANN, "technician")} SELECT 1 FROM public.delivery_stops`)).toHaveLength(2);
    expect(await rows(`${as(BOB, "technician")} SELECT 1 FROM public.delivery_stops`)).toHaveLength(0);
    expect(await rows(`${as(BOB, "technician")} SELECT 1 FROM public.delivery_rounds`)).toHaveLength(0);
    const cols = await rows<{ column_name: string }>(`RESET ROLE; SELECT column_name FROM information_schema.columns WHERE table_name = 'delivery_stops'`);
    expect(cols.map((c) => c.column_name)).not.toContain("phone");
  });
  it("laat de medewerker afvinken op de eigen lijst, en een collega niet", async () => {
    const s = await stopOf(C1);
    await expect(db.exec(`${as(BOB, "technician")} SELECT public.delivery_stop_report('${s.id}', 'geleverd', '')`)).rejects.toThrow(/niet op jouw lijst/);
    await db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_report('${s.id}', 'geleverd', '')`);
    expect((await stopOf(C1)).status).toBe("geleverd");
  });
  it("vraagt een opmerking wanneer de aflevering niet gelukt is en bewaart die", async () => {
    const s = await stopOf(C2);
    await expect(db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_report('${s.id}', 'mislukt', '   ')`)).rejects.toThrow(/Geef een opmerking/);
    expect((await stopOf(C2)).status).toBe("open");
    await db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_report('${s.id}', 'mislukt', ' Niemand thuis ')`);
    expect(await stopOf(C2)).toMatchObject({ status: "mislukt", note: "Niemand thuis" });
  });
  it("laat terugzetten naar nog te doen en wist dan de opmerking", async () => {
    const s = await stopOf(C2);
    await db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_report('${s.id}', 'open', '')`);
    expect(await stopOf(C2)).toMatchObject({ status: "open", note: null });
  });
  it("laat een medewerker niets rechtstreeks wijzigen, toevoegen of verwijderen", async () => {
    const s = await stopOf(C2);
    await expect(db.exec(`${as(ANN, "technician")} UPDATE public.delivery_stops SET status = 'geleverd' WHERE id = '${s.id}'`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`${as(ANN, "technician")} INSERT INTO public.delivery_rounds (name) VALUES ('x')`)).rejects.toThrow(/permission denied/);
    await db.exec(`${as(ANN, "technician")} DELETE FROM public.delivery_stops WHERE id = '${s.id}'; DELETE FROM public.delivery_rounds`);
    expect(await rows(`RESET ROLE; SELECT 1 FROM public.delivery_stops`)).toHaveLength(2);
    expect(await rows(`RESET ROLE; SELECT 1 FROM public.delivery_rounds`)).toHaveLength(1);
  });
  it("laat de beheerder de lijst aan een andere medewerker geven", async () => {
    await db.exec(`${as(ADMIN, "admin")} UPDATE public.delivery_rounds SET employee_id = '${E_BOB}' WHERE id = '${round}'`);
    expect(await rows(`${as(BOB, "technician")} SELECT 1 FROM public.delivery_stops`)).toHaveLength(2);
    expect(await rows(`${as(ANN, "technician")} SELECT 1 FROM public.delivery_stops`)).toHaveLength(0);
  });
  it("weigert kopiëren door bedrijfsbeheerders en medewerkers", async () => {
    await db.exec(`SELECT set_config('test.global','no',false)`);
    await expect(db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_round_copy('${round}', '${OTHER}', '${E_BOB}', 'Kopie')`)).rejects.toThrow(/globale beheerder/);
    expect(await rows(`${as(ANN, "technician")} SELECT public.delivery_copy_targets() AS targets`)).toEqual([{ targets: [] }]);
  });
  it("weigert een medewerker van het verkeerde bedrijf zonder een kopie aan te maken", async () => {
    await db.exec(`RESET ROLE; SELECT set_config('test.global','yes',false)`);
    await expect(db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_round_copy('${round}', '${OTHER}', '${E_BOB}', 'Kopie')`)).rejects.toThrow(/ontvangende bedrijf/);
    expect(await rows(`RESET ROLE; SELECT 1 FROM delivery_rounds WHERE tenant_id='${OTHER}'`)).toHaveLength(0);
  });
  it("kopieert adressen zonder klantkoppeling, afvinkingen of opmerkingen en bewaart de bron", async () => {
    const targetEmployee = "00000000-0000-4000-8000-0000000000e9";
    await db.exec(`RESET ROLE; INSERT INTO tk_employees VALUES ('${targetEmployee}','${OTHER}','Andere medewerker',true,NULL)`);
    const result = await rows<{ id: string }>(`${as(ADMIN, "admin")} SELECT public.delivery_round_copy('${round}','${OTHER}','${targetEmployee}','Kopie') AS id`);
    const copied = await rows(`RESET ROLE; SELECT customer_name,street,house_number,status,note,done_at,done_by,customer_id,tenant_id FROM delivery_stops WHERE round_id='${result[0]!.id}' ORDER BY customer_name`);
    expect(copied).toEqual([
      { customer_name: "Klant Een", street: "Dorpsstraat", house_number: "1", status: "open", note: null, done_at: null, done_by: null, customer_id: null, tenant_id: OTHER },
      { customer_name: "Klant Twee", street: "Kerkstraat", house_number: "2", status: "open", note: null, done_at: null, done_by: null, customer_id: null, tenant_id: OTHER },
    ]);
    expect((await stopOf(C1)).status).toBe("geleverd");
    expect(await rows(`${as(BOB, "technician")} SELECT 1 FROM delivery_stops`)).toHaveLength(2);
  });
  it("weigert een bronlijst buiten het huidige bedrijf en het huidige bedrijf als bestemming", async () => {
    const targetRound = (await rows<{ id: string }>(`RESET ROLE; SELECT id FROM delivery_rounds WHERE tenant_id='${OTHER}'`))[0]!.id;
    await expect(db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_round_copy('${targetRound}','${HOME}','${E_ANN}','Kopie')`)).rejects.toThrow(/Bronlijst niet gevonden/);
    await expect(db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_round_copy('${round}','${HOME}','${E_ANN}','Kopie')`)).rejects.toThrow(/ander bedrijf/);
  });
  it("biedt de eigen bedrijfsbeheerder aan zonder een medewerkersfiche aan te maken", async () => {
    const before = await rows(`RESET ROLE; SELECT id FROM tk_employees`);
    const result = await rows<{ people: { id: string; kind: string }[] }>(`${as(ADMIN, "admin")} SELECT delivery_assignees() AS people`);
    expect(result[0]!.people).toContainEqual({ id: ADMIN, name: "Beheerder · beheerder@home.test", kind: "admin" });
    expect(result[0]!.people.some(p => p.id === BOB)).toBe(false);
    expect(await rows(`RESET ROLE; SELECT id FROM tk_employees`)).toEqual(before);
  });
  it("maakt een lijst voor de bedrijfsbeheerder en laat hertoewijzen zonder dubbele ontvanger", async () => {
    const result = await rows<{ id: string }>(`${as(ADMIN, "admin")} SELECT delivery_round_save(NULL,'Beheerderlijst','${ADMIN}',ARRAY['${C1}']::uuid[]) AS id`);
    const id = result[0]!.id;
    expect(await rows(`RESET ROLE; SELECT employee_id,admin_user_id FROM delivery_rounds WHERE id='${id}'`)).toEqual([{ employee_id:null,admin_user_id:ADMIN }]);
    await db.exec(`${as(ADMIN,"admin")} UPDATE delivery_rounds SET employee_id='${E_ANN}',admin_user_id=NULL WHERE id='${id}'; UPDATE delivery_rounds SET employee_id=NULL,admin_user_id='${ADMIN}' WHERE id='${id}'`);
    await expect(db.exec(`${as(ADMIN,"admin")} UPDATE delivery_rounds SET admin_user_id='${BOB}' WHERE id='${id}'`)).rejects.toThrow(/beheerder van dit bedrijf/);
    await expect(db.exec(`${as(ADMIN,"admin")} UPDATE delivery_rounds SET employee_id='${E_ANN}' WHERE id='${id}'`)).rejects.toThrow(/delivery_one_recipient/);
  });
  it("kopieert naar de beheerder van het ontvangende bedrijf en laat die afvinken", async () => {
    await db.exec(`RESET ROLE; SELECT set_config('test.global','yes',false)`);
    const options = await rows<{ targets: { id: string; employees: { id:string; kind:string }[] }[] }>(`${as(ADMIN,"admin")} SELECT delivery_copy_targets() AS targets`);
    expect(options[0]!.targets.find(t => t.id===OTHER)!.employees.some(p => p.id===BOB && p.kind==='admin')).toBe(true);
    const result = await rows<{ id: string }>(`${as(ADMIN,"admin")} SELECT delivery_round_copy('${round}','${OTHER}','${BOB}','Beheerderkopie') AS id`);
    const id = result[0]!.id;
    expect(await rows(`RESET ROLE; SELECT employee_id,admin_user_id FROM delivery_rounds WHERE id='${id}'`)).toEqual([{ employee_id:null,admin_user_id:BOB }]);
    const stop = (await rows<{id:string}>(`RESET ROLE; SELECT id FROM delivery_stops WHERE round_id='${id}' ORDER BY id`))[0]!.id;
    await db.exec(`RESET ROLE; SELECT set_config('test.tenant','${OTHER}',false)`);
    expect(await rows(`${as(BOB,"admin")} SELECT id FROM delivery_rounds WHERE id='${id}'`)).toHaveLength(1);
    await expect(db.exec(`${as(BOB,"admin")} SELECT delivery_stop_report('${stop}','mislukt','')`)).rejects.toThrow(/Geef een opmerking/);
    await db.exec(`${as(BOB,"admin")} SELECT delivery_stop_report('${stop}','geleverd','')`);
    expect(await rows(`RESET ROLE; SELECT status,done_by FROM delivery_stops WHERE id='${stop}'`)).toEqual([{status:'geleverd',done_by:BOB}]);
    await db.exec(`RESET ROLE; SELECT set_config('test.tenant','',false)`);
    expect(await rows(`${as(ADMIN,"admin")} SELECT id FROM delivery_rounds WHERE id='${id}'`)).toHaveLength(0);
  });
  it("weigert een beheerder van het verkeerde bedrijf en sluit tijdelijke globale beheerders uit", async () => {
    await expect(db.exec(`${as(ADMIN,"admin")} SELECT delivery_round_copy('${round}','${OTHER}','${ADMIN}','Verkeerd')`)).rejects.toThrow(/ontvangende bedrijf/);
    await db.exec(`RESET ROLE; INSERT INTO platform_admins VALUES ('${ADMIN}',false)`);
    const result = await rows<{ people: { id:string }[] }>(`${as(ADMIN,"admin")} SELECT delivery_assignees() AS people`);
    expect(result[0]!.people.some(p => p.id===ADMIN)).toBe(false);
    await db.exec(`RESET ROLE; DELETE FROM platform_admins WHERE user_id='${ADMIN}'`);
  });

});

/** Contactpersoon per klantregel: een eigen, verse database zodat de volgorde van de tests hierboven niet meespeelt. */
describe("contactpersoon op een rondbrenglijst", () => {
  const TARGET_EMP = "00000000-0000-4000-8000-0000000000e9";
  let list = "", first = "", second = "";
  const contactOf = async (id: string) => (await rows<{ contact_person: string | null }>(`RESET ROLE; SELECT contact_person FROM public.delivery_stops WHERE id = '${id}'`))[0]!.contact_person;
  beforeAll(async () => {
    await db.exec(contactPerson);
    await db.exec(`RESET ROLE; SELECT set_config('test.tenant','',false), set_config('test.global','no',false);
      INSERT INTO tk_employees VALUES ('${TARGET_EMP}','${OTHER}','Fictieve collega',true,NULL) ON CONFLICT DO NOTHING;`);
    list = (await rows<{ id: string }>(`${as(ADMIN, "admin")} SELECT public.delivery_round_save(NULL, 'Contactlijst', '${E_ANN}', ARRAY['${C1}', '${C2}']::uuid[]) AS id`))[0]!.id;
    const ids = await rows<{ id: string; customer_id: string }>(`RESET ROLE; SELECT id, customer_id FROM public.delivery_stops WHERE round_id = '${list}'`);
    first = ids.find((s) => s.customer_id === C1)!.id;
    second = ids.find((s) => s.customer_id === C2)!.id;
  });
  it("begint zonder contactpersoon op bestaande en nieuwe regels", async () => {
    expect(await rows(`RESET ROLE; SELECT 1 FROM public.delivery_stops WHERE contact_person IS NOT NULL`)).toHaveLength(0);
  });
  it("laat de beheerder een naam bewaren, bijgesneden, en laat de andere klant ongemoeid", async () => {
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${first}', '  Fien Fictief  ')`);
    expect(await contactOf(first)).toBe("Fien Fictief");
    expect(await contactOf(second)).toBeNull();
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${first}', 'Noor Verzonnen')`);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
  });
  it("toont de naam aan de toegewezen rondbrenger en niet aan een collega", async () => {
    expect(await rows(`${as(ANN, "technician")} SELECT contact_person FROM public.delivery_stops WHERE id = '${first}'`)).toEqual([{ contact_person: "Noor Verzonnen" }]);
    expect(await rows(`${as(BOB, "technician")} SELECT contact_person FROM public.delivery_stops WHERE id = '${first}'`)).toHaveLength(0);
  });
  it("weigert de rondbrenger, een niet-toegewezen collega en een rechtstreekse wijziging", async () => {
    await expect(db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_contact('${first}', 'Iemand anders')`)).rejects.toThrow(/Alleen de beheerder/);
    await expect(db.exec(`${as(BOB, "technician")} SELECT public.delivery_stop_contact('${first}', 'Iemand anders')`)).rejects.toThrow(/Alleen de beheerder/);
    await expect(db.exec(`${as(ANN, "technician")} UPDATE public.delivery_stops SET contact_person = 'Iemand anders' WHERE id = '${first}'`)).rejects.toThrow(/permission denied/);
    await expect(db.exec(`${as(ADMIN, "admin")} UPDATE public.delivery_stops SET contact_person = 'Iemand anders' WHERE id = '${first}'`)).rejects.toThrow(/permission denied/);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
  });
  it("weigert de beheerder van een ander bedrijf en een niet-aangemelde aanvraag", async () => {
    await db.exec(`RESET ROLE; SELECT set_config('test.tenant','${OTHER}',false)`);
    await expect(db.exec(`${as(BOB, "admin")} SELECT public.delivery_stop_contact('${first}', 'Ander bedrijf')`)).rejects.toThrow(/niet op een lijst van dit bedrijf/);
    await db.exec(`RESET ROLE; SELECT set_config('test.tenant','',false)`);
    await expect(db.exec(`RESET ROLE; SELECT set_config('test.uid','',false); SET ROLE anon; SELECT public.delivery_stop_contact('${first}', 'Niemand')`)).rejects.toThrow(/permission denied/);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
  });
  it("weigert een te lange naam of een naam over meerdere regels", async () => {
    await expect(db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${first}', repeat('a', 121))`)).rejects.toThrow(/maximaal 120 tekens/);
    await expect(db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${first}', E'Fien\\nFictief')`)).rejects.toThrow(/maximaal 120 tekens/);
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${second}', repeat('a', 120))`);
    expect((await contactOf(second))!.length).toBe(120);
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${second}', NULL)`);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
  });
  it("laat afvinken en terugzetten de contactpersoon behouden", async () => {
    await db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_report('${first}', 'mislukt', 'Niemand thuis')`);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
    await db.exec(`${as(ANN, "technician")} SELECT public.delivery_stop_report('${first}', 'open', '')`);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
  });
  it("neemt de contactpersoon niet mee bij kopiëren naar een ander bedrijf", async () => {
    await db.exec(`RESET ROLE; SELECT set_config('test.global','yes',false)`);
    const copy = (await rows<{ id: string }>(`${as(ADMIN, "admin")} SELECT public.delivery_round_copy('${list}','${OTHER}','${TARGET_EMP}','Kopie contact') AS id`))[0]!.id;
    expect(await rows(`RESET ROLE; SELECT customer_name, contact_person FROM public.delivery_stops WHERE round_id = '${copy}' ORDER BY customer_name`))
      .toEqual([{ customer_name: "Klant Een", contact_person: null }, { customer_name: "Klant Twee", contact_person: null }]);
    expect(await contactOf(first)).toBe("Noor Verzonnen");
    await db.exec(`RESET ROLE; SELECT set_config('test.global','no',false)`);
  });
  it("wist de naam met een lege waarde", async () => {
    await db.exec(`${as(ADMIN, "admin")} SELECT public.delivery_stop_contact('${first}', '   ')`);
    expect(await contactOf(first)).toBeNull();
  });
});
