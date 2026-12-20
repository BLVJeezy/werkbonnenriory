import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import migration from '../../drizzle/migrations/0219_company_document_mode_and_sales_orders.sql?raw';
import writeGuard from '../../drizzle/migrations/0207_tenant_write_guard.sql?raw';
import guard from '../../drizzle/migrations/0220_sales_orders_write_guard.sql?raw';
import invoiceMigration from '../../drizzle/migrations/0221_sales_order_invoice.sql?raw';
import roleGuards from '../../drizzle/migrations/0208_role_and_tenant_guards.sql?raw';
const T = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
const ADMIN = '00000000-0000-4000-8000-000000000009', CREW = '00000000-0000-4000-8000-000000000008';
const C = '00000000-0000-4000-8000-000000000011', OC = '00000000-0000-4000-8000-000000000012';
let db: PGlite; let orderId = '';
const login = async (uid = ADMIN, tenant = T) => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','${uid}',false),set_config('test.tenant','${tenant}',false); SET ROLE authenticated;`); };
const line = [{ description:'Geschenk', quantity:3, unit:'st', unitPrice:10, vatRate:21 }];
const save = async (id: string | null = null, customer = C, lines = line) => (await db.query<{ id: string }>(`SELECT public.save_sales_order($1::uuid,$2::uuid,$3::jsonb,'','concept') AS id`, [id, customer, JSON.stringify(lines)])).rows[0]!.id;
beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid AND r='admin' $$;
    CREATE FUNCTION public.is_global_admin(u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.current_tenant_id() $$;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY); INSERT INTO public.tenants VALUES('${T}'),('${OTHER}');
    CREATE TABLE public.customers(id uuid PRIMARY KEY,tenant_id uuid,name text,street text,house_number text,postal_code text,city text,vat_number text,billing_email text,email text);
    INSERT INTO public.customers VALUES('${C}','${T}','Klant','Straat','1','3740','Bilzen',null,null,'klant@test.be'),('${OC}','${OTHER}','Ander','Weg','2','9000','Gent',null,null,null);
    CREATE TABLE public.settings(tenant_id uuid,vat_exempt boolean DEFAULT false); INSERT INTO settings(tenant_id) VALUES('${T}'),('${OTHER}');
    ALTER TABLE public.customers ADD COLUMN payment_term_days integer;
    ALTER TABLE public.settings ADD COLUMN payment_days integer DEFAULT 14, ADD COLUMN next_invoice_number integer DEFAULT 1, ADD COLUMN invoice_prefix text DEFAULT 'F-';
    CREATE TABLE public.work_orders(id uuid,tenant_id uuid);
    CREATE TABLE public.invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,number text,work_order_id uuid,issue_date date,due_date date,customer jsonb,lines jsonb,vat_rate numeric,net numeric,vat numeric,total numeric,paid_amount numeric,kind text,credit_for uuid,contract_reference text,note text,status text DEFAULT 'concept',UNIQUE(tenant_id,number));
    GRANT SELECT ON public.invoices TO authenticated;
    CREATE TABLE public.tenant_counters(tenant_id uuid,name text,value bigint,PRIMARY KEY(tenant_id,name));
    CREATE FUNCTION public.next_tenant_number(t uuid,n text) RETURNS bigint LANGUAGE plpgsql AS $$ DECLARE v bigint; BEGIN INSERT INTO public.tenant_counters VALUES(t,n,1) ON CONFLICT(tenant_id,name) DO UPDATE SET value=tenant_counters.value+1 RETURNING value INTO v; RETURN v; END $$;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id IS NULL THEN NEW.tenant_id:=public.default_tenant_id(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE t uuid; parent uuid; BEGIN parent:=(to_jsonb(NEW)->>TG_ARGV[1])::uuid; IF parent IS NOT NULL THEN EXECUTE format('SELECT tenant_id FROM public.%I WHERE id=$1',TG_ARGV[0]) INTO t USING parent; IF NEW.tenant_id<>t THEN RAISE EXCEPTION 'Ander bedrijf'; END IF; END IF; IF TG_OP='UPDATE' AND NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN RAISE EXCEPTION 'Ander bedrijf'; END IF; RETURN NEW; END $$;`);
  await db.exec(migration);
  await db.exec(writeGuard.split('DROP TRIGGER')[0]!); await db.exec(guard);
  await db.exec(roleGuards.slice(roleGuards.indexOf('CREATE OR REPLACE FUNCTION public.create_numbered_invoice'), roleGuards.indexOf('-- Rechtstreekse wijzigingen')));
  await db.exec(invoiceMigration);
});

afterAll(async () => { await db.close(); });
describe('bestelbonnen per bedrijf', () => {
  it('houdt bestaande bedrijven op alleen werkbonnen en weigert dan nieuwe bestelbonnen', async () => { await login(); expect((await db.query<{ mode: string }>('SELECT public.my_document_mode() AS mode')).rows[0]!.mode).toBe('werkbon'); await expect(save()).rejects.toThrow(/staan uit/); });
  it('laat alleen globaal beheer de keuze instellen', async () => { await login(CREW); await expect(db.exec(`SELECT platform_set_document_mode('${T}','beide')`)).rejects.toThrow(/globale/); await login(); await db.exec(`SELECT platform_set_document_mode('${T}','beide')`); expect((await db.query<{ mode: string }>('SELECT my_document_mode() AS mode')).rows[0]!.mode).toBe('beide'); });
  it('bewaart producten met eigen nummer en berekent de bedragen zonder interventie', async () => { await login(); orderId = await save(); const row = (await db.query<{ number: string; net: string; vat: string; total: string; customer: { name: string } }>('SELECT * FROM sales_orders WHERE id=$1',[orderId])).rows[0]!; expect(row.number).toMatch(/^B-\d{4}-00001$/); expect(Number(row.net)).toBe(30); expect(Number(row.vat)).toBe(6.3); expect(Number(row.total)).toBe(36.3); expect(row.customer.name).toBe('Klant'); });
  it('weigert een klant van een ander bedrijf', async () => { await login(); await expect(save(null,OC)).rejects.toThrow(/Klant niet gevonden/); });
  it('laat een ploeg geen bestelbonnen lezen of maken', async () => { await login(CREW); expect((await db.query('SELECT * FROM sales_orders')).rows).toHaveLength(0); await expect(save()).rejects.toThrow(/beheerder/); });
  it('weigert rechtstreeks schrijven buiten de gecontroleerde bewaarfunctie', async () => { await login(); await expect(db.exec(`UPDATE sales_orders SET total=0 WHERE id='${orderId}'`)).rejects.toThrow(/permission denied/); });
  it('laat ook een beheerder geen andere bedrijfsbon lezen of wijzigen', async () => { await login(ADMIN,OTHER); await db.exec(`SELECT platform_set_document_mode('${OTHER}','bestelbon')`); expect((await db.query('SELECT * FROM sales_orders')).rows).toHaveLength(0); await expect(save(orderId,OC)).rejects.toThrow(/Bestelbon niet gevonden/); });
  it('weigert lege productlijnen en negatieve aantallen', async () => { await login(); await expect(save(null,C,[])).rejects.toThrow(/productlijnen/); await expect(save(null,C,[{ ...line[0]!,quantity:-1 }])).rejects.toThrow(/productlijn/); });
  it('behoudt de bestelbon bij een keuzeverandering en blokkeert verder bewaren', async () => { await login(); await db.exec(`SELECT platform_set_document_mode('${T}','werkbon')`); expect((await db.query('SELECT * FROM sales_orders WHERE id=$1',[orderId])).rows).toHaveLength(1); await expect(save(orderId)).rejects.toThrow(/staan uit/); await db.exec(`SELECT platform_set_document_mode('${T}','beide')`); });
  it('weigert btw voor een vrijgesteld bedrijf', async () => { await db.exec('RESET ROLE'); await db.exec(`UPDATE settings SET vat_exempt=true WHERE tenant_id='${T}'`); await login(); await expect(save()).rejects.toThrow(/zonder btw/); const id = await save(null,C,[{ ...line[0]!,vatRate:0 }]); expect(Number((await db.query<{ vat: string }>('SELECT vat FROM sales_orders WHERE id=$1',[id])).rows[0]!.vat)).toBe(0); });
});

describe('bestelbon handmatig factureren', () => {
  const convert = async (id: string) => (await db.query<{ id: string; number: string }>('SELECT * FROM invoice_sales_order($1::uuid)', [id])).rows[0]!;
  const setup = async () => { await db.exec(`RESET ROLE; UPDATE settings SET vat_exempt=false WHERE tenant_id='${T}';`); await login(); await db.exec(`SELECT platform_set_document_mode('${T}','beide')`); };
  it('maakt alleen op verzoek één onbetaalde conceptfactuur met alle bestelbongegevens', async () => {
    await setup(); const id = await save();
    const before = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM invoices')).rows[0]!.n;
    await db.exec(`RESET ROLE; UPDATE sales_orders SET note='Afleveren aan de deur' WHERE id='${id}';`); await login();
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM invoices')).rows[0]!.n).toBe(before);
    const result = await convert(id);
    const inv = (await db.query<{ status: string; paid_amount: string; net: string; vat: string; total: string; note: string; contract_reference: string; work_order_id: null; customer: { name: string }; lines: unknown[] }>('SELECT * FROM invoices WHERE id=$1',[result.id])).rows[0]!;
    expect(inv).toMatchObject({ status:'concept', work_order_id:null, note:'Afleveren aan de deur',customer:{name:'Klant'},lines:[{ description:'Geschenk',quantity:3,unitPrice:10,amount:30,vatRate:21 }] });
    expect(Number(inv.paid_amount)).toBe(0); expect(Number(inv.net)).toBe(30); expect(Number(inv.vat)).toBe(6.3); expect(Number(inv.total)).toBe(36.3);
    expect(inv.contract_reference).toMatch(/^B-/);
    expect(await convert(id)).toEqual(result);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM invoices')).rows[0]!.n).toBe(before+1);
  });
  it('neemt de eigen betalingstermijn van de klant over', async () => {
    await setup(); await db.exec(`RESET ROLE; UPDATE customers SET payment_term_days=30 WHERE id='${C}';`); await login();
    const inv = await convert(await save());
    expect((await db.query<{ days: number }>('SELECT due_date-issue_date AS days FROM invoices WHERE id=$1',[inv.id])).rows[0]!.days).toBe(30);
  });
  it('weigert factureren door een ploeg of vanuit een ander bedrijf', async () => {
    await setup(); const id = await save(); await login(CREW); await expect(convert(id)).rejects.toThrow(/beheerder/);
    await login(ADMIN,OTHER); await expect(convert(id)).rejects.toThrow(/Bestelbon niet gevonden/);
  });
  it('weigert een geannuleerde bestelbon', async () => {
    await setup(); const id = (await db.query<{ id: string }>(`SELECT save_sales_order(NULL,$1::uuid,$2::jsonb,'','geannuleerd') AS id`,[C,JSON.stringify(line)])).rows[0]!.id;
    await expect(convert(id)).rejects.toThrow(/geannuleerde/);
  });
  it('weigert factureren als het bedrijf inmiddels btw-vrijgesteld is', async () => {
    await setup(); const id = await save(); await db.exec(`RESET ROLE; UPDATE settings SET vat_exempt=true WHERE tenant_id='${T}';`); await login();
    await expect(convert(id)).rejects.toThrow(/zonder btw/);
    const zero = await save(null,C,[{...line[0]!,vatRate:0}]); const inv = await convert(zero);
    expect(Number((await db.query<{ vat: string }>('SELECT vat FROM invoices WHERE id=$1',[inv.id])).rows[0]!.vat)).toBe(0);
  });
  it('behoudt gemengde btw en de oorspronkelijke factuur na een bestelbonwijziging', async () => {
    await setup(); const id = await save(null,C,[line[0]!,{...line[0]!,vatRate:6}]); const inv = await convert(id);
    await save(id,C,[{...line[0]!,quantity:10}]); expect(await convert(id)).toEqual(inv);
    const row = (await db.query<{ total: string; vat_rate: string }>('SELECT total,vat_rate FROM invoices WHERE id=$1',[inv.id])).rows[0]!;
    expect(Number(row.total)).toBe(68.1); expect(Number(row.vat_rate)).toBe(0);
  });
});
