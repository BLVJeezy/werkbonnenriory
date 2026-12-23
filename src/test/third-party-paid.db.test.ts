import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import migration from '../../drizzle/migrations/0234_third_party_paid.sql?raw';

const T = '00000000-0000-4000-8000-000000000001', ADMIN = '00000000-0000-4000-8000-000000000009';
const AGENCY = '00000000-0000-4000-8000-0000000000a1', SHOP = '00000000-0000-4000-8000-0000000000a2';
let db: PGlite;
type Row = { status: string; total: string; third_party_paid: string; bank_paid_base: string; paid_at: Date | null };
const ingest = async (d: Record<string, unknown>) => (await db.query<{ r: { id: string; action: string } }>('SELECT ingest_purchase_document($1::jsonb) r', [JSON.stringify({ source: 'peppol', invoice_date: '2026-12-14', net: 159.63, vat: 33.52, ...d })])).rows[0]!.r;
const doc = async (id: string) => { const r = (await db.query<Row>('SELECT status,total,third_party_paid,bank_paid_base,paid_at FROM purchase_invoices WHERE id=$1', [id])).rows[0]!; return { status: r.status, total: Number(r.total), third: Number(r.third_party_paid), base: Number(r.bank_paid_base), paidAt: r.paid_at }; };
const approve = (id: string) => db.query(`UPDATE purchase_invoices SET status='goedgekeurd' WHERE id=$1`, [id]);

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${ADMIN}'::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'authenticated'::text $$;
    CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid AND r='admin' $$;
    CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT '${T}'::uuid $$;
    CREATE TABLE public.suppliers(id uuid PRIMARY KEY, tenant_id uuid, name text);
    CREATE TABLE public.purchase_invoices(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid DEFAULT '${T}',kind text DEFAULT 'factuur',status text,net numeric DEFAULT 0,vat numeric DEFAULT 0,total numeric,supplier_id uuid,supplier_name text,supplier_vat text,supplier_iban text,supplier_bic text,invoice_number text,invoice_date date,due_date date,lines jsonb,payment_ref text,source text,pdf_path text,email_message_id text,upload_hash text,peppyrus_message_id text,original_ubl_path text,booked_at timestamptz,created_at timestamptz DEFAULT now(),bank_paid_base numeric NOT NULL DEFAULT 0,paid_at timestamptz);
    CREATE TABLE public.ponto_reconciliations(transaction_key text PRIMARY KEY,purchase_invoice_id uuid,amount numeric);
    CREATE TABLE public.fin_bank_allocations(id uuid DEFAULT gen_random_uuid(),purchase_invoice_id uuid,amount numeric);
    CREATE TABLE public.purchase_mail_imports(attachment_key text PRIMARY KEY,purchase_invoice_id uuid);
    CREATE TABLE public.companies(id uuid PRIMARY KEY,name text);
    CREATE TABLE public.fin_invoices(id uuid PRIMARY KEY,tenant_id uuid,company_id uuid,direction text,user_id uuid,number text,counterparty text);
    CREATE FUNCTION public.purchase_paid_amount(p public.purchase_invoices) RETURNS numeric LANGUAGE sql STABLE AS $$
      SELECT round(p.bank_paid_base + coalesce((SELECT sum(-r.amount) FROM public.ponto_reconciliations r WHERE r.purchase_invoice_id=p.id),0)
        + coalesce((SELECT sum(a.amount) FROM public.fin_bank_allocations a WHERE a.purchase_invoice_id=p.id),0), 2) $$;
    CREATE FUNCTION public.link_purchase_supplier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.supplier_id := (SELECT id FROM public.suppliers WHERE name = NEW.supplier_name); RETURN NEW; END $$;
    CREATE TRIGGER purchase_supplier_link BEFORE INSERT ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.link_purchase_supplier();
    INSERT INTO public.suppliers(id,tenant_id,name) VALUES ('${AGENCY}','${T}','Klaar Incasso'),('${SHOP}','${T}','Webshop');`);
  await db.exec(migration);
  await db.exec(`UPDATE suppliers SET collection_agency=true WHERE id='${AGENCY}'`);
});
beforeEach(async () => { await db.exec('DELETE FROM purchase_invoices; DELETE FROM ponto_reconciliations'); });
afterAll(async () => { await db.close(); });

describe('factuur van een incassobureau die al door derden voldaan is', () => {
  it('lettert bij goedkeuren volledig af wanneer de schuldenaar alles betaalde', async () => {
    const r = await ingest({ supplier_name: 'Klaar Incasso', invoice_number: 'A1', total: 193.15, document_prepaid: 193.15 });
    expect(await doc(r.id)).toMatchObject({ status: 'te_controleren', third: 0, base: 0 });
    await approve(r.id);
    const d = await doc(r.id);
    expect(d).toMatchObject({ status: 'betaald', total: 193.15, third: 193.15, base: 193.15 });
    expect(d.paidAt).not.toBeNull();
  });

  it('laat alleen het btw-bedrag open wanneer wij dat nog moeten betalen', async () => {
    // Het document gaf als te betalen enkel de btw: het totaal wordt weer het volledige factuurbedrag.
    const r = await ingest({ supplier_name: 'Klaar Incasso', invoice_number: 'A2', total: 33.52, document_prepaid: 159.63 });
    await approve(r.id);
    const d = await doc(r.id);
    expect(d).toMatchObject({ status: 'goedgekeurd', total: 193.15, third: 159.63, base: 159.63, paidAt: null });
    expect(d.total - d.base).toBeCloseTo(33.52, 2);
  });

  it('verrekent niets voor een leverancier die geen incassobureau is', async () => {
    const r = await ingest({ supplier_name: 'Webshop', invoice_number: 'W1', total: 193.15, document_prepaid: 193.15 });
    await approve(r.id);
    expect(await doc(r.id)).toMatchObject({ status: 'goedgekeurd', third: 0, base: 0 });
  });

  it('verrekent nooit twee keer en nooit meer dan nog openstaat', async () => {
    const r = await ingest({ supplier_name: 'Klaar Incasso', invoice_number: 'A3', total: 193.15, document_prepaid: 159.63 });
    await db.query(`INSERT INTO ponto_reconciliations VALUES('k1',$1,-100)`, [r.id]);
    await approve(r.id);
    expect(await doc(r.id)).toMatchObject({ status: 'betaald', third: 93.15, base: 93.15 });
    await db.query(`UPDATE purchase_invoices SET status='goedgekeurd' WHERE id=$1`, [r.id]);
    expect(await doc(r.id)).toMatchObject({ third: 93.15, base: 93.15 });
  });

  it('laat de verrekening vervallen wanneer de factuur terug naar controle gaat', async () => {
    const r = await ingest({ supplier_name: 'Klaar Incasso', invoice_number: 'A4', total: 193.15, document_prepaid: 159.63 });
    await approve(r.id);
    await db.query(`UPDATE purchase_invoices SET status='te_controleren' WHERE id=$1`, [r.id]);
    expect(await doc(r.id)).toMatchObject({ status: 'te_controleren', third: 0, base: 0 });
    await approve(r.id);
    expect(await doc(r.id)).toMatchObject({ status: 'goedgekeurd', third: 159.63, base: 159.63 });
  });

  it('negeert een voldaan bedrag op een creditnota', async () => {
    const r = await ingest({ supplier_name: 'Klaar Incasso', invoice_number: 'C1', kind: 'creditnota', total: -193.15, document_prepaid: 193.15 });
    await approve(r.id);
    expect(await doc(r.id)).toMatchObject({ status: 'goedgekeurd', third: 0, base: 0 });
  });
});
