import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import migration from '../../drizzle/migrations/0231_purchase_credit_offset.sql?raw';

const T = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
const ADMIN = '00000000-0000-4000-8000-000000000009', CREW = '00000000-0000-4000-8000-000000000008';
const S = '00000000-0000-4000-8000-0000000000a1', S2 = '00000000-0000-4000-8000-0000000000a2';
const F = '00000000-0000-4000-8000-0000000000f1', CN = '00000000-0000-4000-8000-0000000000c1', F2 = '00000000-0000-4000-8000-0000000000f2', FX = '00000000-0000-4000-8000-0000000000f3', FO = '00000000-0000-4000-8000-0000000000f4';
let db: PGlite;
const login = async (uid = ADMIN, tenant = T) => { await db.exec(`RESET ROLE; SELECT set_config('test.uid','${uid}',false),set_config('test.tenant','${tenant}',false); SET ROLE authenticated;`); };
const doc = async (id: string) => { await db.exec('RESET ROLE'); const r = (await db.query<{ status: string; bank_paid_base: string; paid_at: string | null; payment_file_at: string | null }>('SELECT status,bank_paid_base,paid_at,payment_file_at FROM purchase_invoices WHERE id=$1', [id])).rows[0]!; await login(); return { ...r, base: Number(r.bank_paid_base) }; };
const offset = (credit = CN, invoice = F, amount = 250, replace = false) => db.query<{ r: { allocation: string; invoiceRemaining: number; creditRemaining: number } }>('SELECT offset_purchase_credit_note($1::uuid,$2::uuid,$3::numeric,$4) AS r', [credit, invoice, amount, replace]).then((x) => x.rows[0]!.r);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid AND r='admin' $$;
    CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.current_tenant_id() $$;
    CREATE TABLE public.tenants(id uuid PRIMARY KEY); INSERT INTO public.tenants VALUES('${T}'),('${OTHER}');
    CREATE TABLE public.purchase_invoices(id uuid PRIMARY KEY,tenant_id uuid,kind text,status text,total numeric,supplier_id uuid,supplier_name text,invoice_number text,bank_paid_base numeric NOT NULL DEFAULT 0,paid_at timestamptz,payment_file_at timestamptz,bank_transaction_key text,bank_payment_ref text);
    CREATE TABLE public.ponto_reconciliations(transaction_key text PRIMARY KEY,purchase_invoice_id uuid,amount numeric,payment_ref text,paid_at timestamptz);
    CREATE TABLE public.fin_bank_allocations(id uuid DEFAULT gen_random_uuid(),purchase_invoice_id uuid,amount numeric);
    GRANT SELECT,INSERT,UPDATE ON public.purchase_invoices,public.ponto_reconciliations TO authenticated;
    CREATE FUNCTION public.set_tenant_id() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id IS NULL THEN NEW.tenant_id:=public.default_tenant_id(); END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tk_tenant_from_parent() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE t uuid; BEGIN EXECUTE format('SELECT tenant_id FROM public.%I WHERE id=$1',TG_ARGV[0]) INTO t USING (to_jsonb(NEW)->>TG_ARGV[1])::uuid; IF NEW.tenant_id<>t THEN RAISE EXCEPTION 'Ander bedrijf'; END IF; RETURN NEW; END $$;
    CREATE FUNCTION public.tg_tenant_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF auth.uid() IS NOT NULL AND OLD.tenant_id IS DISTINCT FROM public.current_tenant_id() THEN RAISE EXCEPTION 'TENANT_MISMATCH'; END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;`);
  await db.exec(migration);
});
beforeEach(async () => {
  await db.exec(`RESET ROLE; DELETE FROM purchase_credit_allocations; DELETE FROM ponto_reconciliations; DELETE FROM fin_bank_allocations; DELETE FROM purchase_invoices;
    INSERT INTO purchase_invoices(id,tenant_id,kind,status,total,supplier_id,supplier_name,invoice_number) VALUES
     ('${F}','${T}','factuur','goedgekeurd',1000,'${S}','Facq','F1'),('${CN}','${T}','creditnota','goedgekeurd',-250,'${S}','Facq','CN1'),
     ('${F2}','${T}','factuur','goedgekeurd',100,'${S}','Facq','F2'),('${FX}','${T}','factuur','goedgekeurd',500,'${S2}','Ander','X1'),
     ('${FO}','${OTHER}','factuur','goedgekeurd',500,'${S}','Facq','O1');`);
  await login();
});
afterAll(async () => { await db.close(); });

describe('aankoopcreditnota afboeken tegen een aankoopfactuur', () => {
  it('boekt de creditnota af en laat het saldo van de factuur open om te betalen', async () => {
    const r = await offset();
    expect(Number(r.invoiceRemaining)).toBe(750); expect(Number(r.creditRemaining)).toBe(0);
    expect(await doc(CN)).toMatchObject({ status: 'betaald', base: 250 });
    expect(await doc(F)).toMatchObject({ status: 'goedgekeurd', base: 250, paid_at: null });
    const state = (await db.query<{ id: string; paid: string; credited: string }>('SELECT * FROM purchase_payment_state() ORDER BY id')).rows;
    expect(state.find((s) => s.id === F)).toMatchObject({ paid: '250.00', credited: '250.00' });
  });
  it('sluit de factuur af wanneer de creditnota ze volledig dekt en houdt de rest van de creditnota beschikbaar', async () => {
    const r = await offset(CN, F2, 100);
    expect(Number(r.creditRemaining)).toBe(150);
    expect((await doc(F2)).status).toBe('betaald'); expect((await doc(CN)).status).toBe('goedgekeurd');
    await offset(CN, F, 150);
    expect((await doc(CN)).status).toBe('betaald'); expect((await doc(F)).base).toBe(150);
  });
  it('weigert meer dan het saldo van creditnota of factuur', async () => {
    await expect(offset(CN, F, 300)).rejects.toThrow(/saldo van de creditnota/);
    await expect(offset(CN, F2, 250)).rejects.toThrow(/saldo van de factuur/);
    await expect(offset(CN, F, 0)).rejects.toThrow(/groter zijn dan 0/);
  });
  it('telt eerdere bankbetalingen mee in het saldo van de factuur', async () => {
    await db.exec(`RESET ROLE; INSERT INTO fin_bank_allocations(purchase_invoice_id,amount) VALUES('${F}',900)`); await login();
    await expect(offset(CN, F, 250)).rejects.toThrow(/saldo van de factuur/);
    expect(Number((await offset(CN, F, 100)).invoiceRemaining)).toBe(0);
    expect((await doc(F)).status).toBe('betaald');
  });
  it('weigert een andere leverancier, een niet-goedgekeurde creditnota en verkeerde documenttypes', async () => {
    await expect(offset(CN, FX)).rejects.toThrow(/dezelfde leverancier/);
    await expect(offset(F2, F, 50)).rejects.toThrow(/geen creditnota/);
    await db.exec(`RESET ROLE; UPDATE purchase_invoices SET status='te_controleren' WHERE id='${CN}'`); await login();
    await expect(offset()).rejects.toThrow(/keur de creditnota eerst goed/);
  });
  it('laat alleen een beheerder van het eigen bedrijf afboeken', async () => {
    await login(CREW); await expect(offset()).rejects.toThrow(/beheerder/);
    await login(); await expect(offset(CN, FO)).rejects.toThrow(/Factuur niet gevonden/);
    await login(ADMIN, OTHER); await expect(offset()).rejects.toThrow(/Creditnota niet gevonden/);
    expect((await db.query('SELECT * FROM purchase_payment_state()')).rows).toHaveLength(0);
  });
  it('vraagt bevestiging wanneer er al een betaalbestand is en zet de factuur terug klaar voor een nieuw bestand', async () => {
    await db.exec(`RESET ROLE; UPDATE purchase_invoices SET status='betaling_klaargezet',payment_file_at=now() WHERE id='${F}'`); await login();
    await expect(offset()).rejects.toThrow(/betaalbestand/);
    await offset(CN, F, 250, true);
    expect(await doc(F)).toMatchObject({ status: 'goedgekeurd', payment_file_at: null, base: 250 });
  });
  it('maakt een afboeking ongedaan en heropent beide documenten', async () => {
    const r = await offset(CN, F2, 100);
    await db.query('SELECT undo_purchase_credit_offset($1::uuid)', [r.allocation]);
    expect(await doc(F2)).toMatchObject({ status: 'goedgekeurd', base: 0, paid_at: null });
    expect(await doc(CN)).toMatchObject({ status: 'goedgekeurd', base: 0 });
    expect((await db.query('SELECT 1 FROM purchase_credit_allocations')).rows).toHaveLength(0);
  });
  it('weigert ongedaan maken zodra het saldo in een betaalbestand staat of vanuit een ander bedrijf', async () => {
    const r = await offset();
    await login(ADMIN, OTHER); await expect(db.query('SELECT undo_purchase_credit_offset($1::uuid)', [r.allocation])).rejects.toThrow(/niet gevonden/);
    await db.exec(`RESET ROLE; UPDATE purchase_invoices SET status='betaling_klaargezet' WHERE id='${F}'`); await login();
    await expect(db.query('SELECT undo_purchase_credit_offset($1::uuid)', [r.allocation])).rejects.toThrow(/betaalbestand/);
    expect((await doc(CN)).status).toBe('betaald');
  });
  it('herkent daarna de bankbetaling van het saldo, niet van het volledige bedrag', async () => {
    await offset();
    const pay = async (key: string, amount: number) => (await db.query<{ ok: boolean }>(`SELECT reconcile_purchase_payment($1::uuid,$2,$3::numeric,'ref',now()) AS ok`, [F, key, amount])).rows[0]!.ok;
    expect(await pay('k1', -1000)).toBe(false);
    expect(await pay('k2', -750)).toBe(true);
    expect((await doc(F)).status).toBe('betaald');
  });
  it('laat rechtstreeks schrijven in het logboek niet toe en verbergt het voor ploegen en andere bedrijven', async () => {
    await offset();
    await expect(db.exec(`INSERT INTO purchase_credit_allocations(tenant_id,credit_id,invoice_id,amount) VALUES('${T}','${CN}','${F2}',10)`)).rejects.toThrow(/permission denied/);
    await expect(db.exec('DELETE FROM purchase_credit_allocations')).rejects.toThrow(/permission denied/);
    expect((await db.query('SELECT 1 FROM purchase_credit_allocations')).rows).toHaveLength(1);
    await login(CREW); expect((await db.query('SELECT 1 FROM purchase_credit_allocations')).rows).toHaveLength(0);
    await login(ADMIN, OTHER); expect((await db.query('SELECT 1 FROM purchase_credit_allocations')).rows).toHaveLength(0);
  });
});
