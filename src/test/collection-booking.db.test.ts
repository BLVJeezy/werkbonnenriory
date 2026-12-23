import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import migration from '../../drizzle/migrations/0234_third_party_paid.sql?raw';
import booking from '../../drizzle/migrations/0235_collection_cost_bookkeeping.sql?raw';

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
    CREATE TABLE public.companies(id uuid PRIMARY KEY,name text,tenant_id uuid,user_id uuid);
    CREATE FUNCTION public.owns_company(c uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
    CREATE TABLE public.fin_accounts(company_id uuid,tenant_id uuid,user_id uuid,number text,active boolean DEFAULT true);
    CREATE TABLE public.fin_journal_entries(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid,user_id uuid,company_id uuid,journal text,entry_date date,description text,reference text,source text,source_ref text);
    CREATE TABLE public.fin_journal_lines(id uuid DEFAULT gen_random_uuid(),tenant_id uuid,user_id uuid,company_id uuid,entry_id uuid,account text,debit numeric,credit numeric);
    CREATE TABLE public.fin_invoices(id uuid PRIMARY KEY,tenant_id uuid,company_id uuid,direction text,user_id uuid,number text,counterparty text);
    CREATE FUNCTION public.purchase_paid_amount(p public.purchase_invoices) RETURNS numeric LANGUAGE sql STABLE AS $$
      SELECT round(p.bank_paid_base + coalesce((SELECT sum(-r.amount) FROM public.ponto_reconciliations r WHERE r.purchase_invoice_id=p.id),0)
        + coalesce((SELECT sum(a.amount) FROM public.fin_bank_allocations a WHERE a.purchase_invoice_id=p.id),0), 2) $$;
    CREATE FUNCTION public.link_purchase_supplier() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.supplier_id := (SELECT id FROM public.suppliers WHERE name = NEW.supplier_name); RETURN NEW; END $$;
    CREATE TRIGGER purchase_supplier_link BEFORE INSERT ON public.purchase_invoices FOR EACH ROW EXECUTE FUNCTION public.link_purchase_supplier();
    INSERT INTO public.suppliers(id,tenant_id,name) VALUES ('${AGENCY}','${T}','Klaar Incasso'),('${SHOP}','${T}','Webshop');`);
  await db.exec(migration);
  await db.exec(booking);
  await db.exec(`INSERT INTO companies VALUES('${T}','Eigen bedrijf','${T}','${ADMIN}'); INSERT INTO fin_accounts(company_id,tenant_id,user_id,number) SELECT '${T}','${T}','${ADMIN}',n FROM unnest(ARRAY['613200','411000','440110','499000']) n`);
  await db.exec(`UPDATE suppliers SET collection_agency=true WHERE id='${AGENCY}'`);
});
beforeEach(async () => { await db.exec('DELETE FROM fin_journal_lines; DELETE FROM fin_journal_entries; DELETE FROM purchase_invoices; DELETE FROM ponto_reconciliations'); });
afterAll(async () => { await db.close(); });


const book = (id: string) => db.query(`UPDATE purchase_invoices SET booked_at=now(),lines='[{"account":"613200","amount":159.63}]' WHERE id=$1`, [id]);
const balance = async () => (await db.query<{account:string;amount:string}>(`SELECT account,sum(debit-credit)::text amount FROM fin_journal_lines GROUP BY account ORDER BY account`)).rows;
const entries = async () => (await db.query(`SELECT * FROM fin_journal_entries`)).rows;
describe('automatisch incassokosten tegenboeken', () => {
 it('boekt EuroCollect zonder prepaid volgens de bevestigde regel: kosten nul, alleen btw open', async()=>{
  const r=await ingest({supplier_name:'Klaar Incasso',invoice_number:'E1',total:193.15});
  await approve(r.id); await book(r.id);
  expect(await doc(r.id)).toMatchObject({third:159.63,base:159.63,status:'goedgekeurd'});
  expect(await balance()).toEqual([{account:'411000',amount:'33.52'},{account:'440110',amount:'-33.52'},{account:'613200',amount:'0.00'}]);
  expect(await entries()).toHaveLength(2);
 });
 it('behoudt btw en zet expliciete inhouding apart, zonder een verkoopfactuur te raden',async()=>{
  const r=await ingest({supplier_name:'Klaar Incasso',invoice_number:'E2',total:193.15,document_prepaid:193.15}); await book(r.id); await approve(r.id);
  expect(await balance()).toEqual([{account:'411000',amount:'33.52'},{account:'440110',amount:'0.00'},{account:'499000',amount:'-33.52'},{account:'613200',amount:'0.00'}]);
 });
 it('herhaald boeken of goedkeuren maakt geen dubbele boeking',async()=>{
  const r=await ingest({supplier_name:'Klaar Incasso',invoice_number:'E3',total:193.15}); await approve(r.id); await book(r.id); await book(r.id); await approve(r.id); expect(await entries()).toHaveLength(2);
 });
 it('terug naar controle boekt alleen de verrekening tegen; hergoedkeuren hergebruikt de aankoop',async()=>{
  const r=await ingest({supplier_name:'Klaar Incasso',invoice_number:'E4',total:193.15}); await approve(r.id); await book(r.id); await db.query("UPDATE purchase_invoices SET status='te_controleren' WHERE id=$1",[r.id]);
  expect(await balance()).toEqual([{account:'411000',amount:'33.52'},{account:'440110',amount:'-193.15'},{account:'613200',amount:'159.63'}]);
  await approve(r.id); expect(await entries()).toHaveLength(4); expect((await balance()).find(x=>x.account==='613200')?.amount).toBe('0.00');
 });
 it('gewone leveranciers blijven buiten deze regel',async()=>{
  const r=await ingest({supplier_name:'Webshop',invoice_number:'E5',total:193.15}); await approve(r.id); await book(r.id); expect(await entries()).toHaveLength(0);
 });
 it('zonder een eenduidige eigen boekhouding wordt niets geboekt',async()=>{
  const r=await ingest({supplier_name:'Klaar Incasso',invoice_number:'E6',total:193.15}); await approve(r.id);
  await db.exec("UPDATE companies SET tenant_id='00000000-0000-4000-8000-000000000002'");
  try {await expect(book(r.id)).rejects.toThrow('Geen eenduidige'); expect(await entries()).toHaveLength(0);} finally {await db.exec(`UPDATE companies SET tenant_id='${T}'`);}
 });
 it('elke dagboekboeking blijft in evenwicht',async()=>{
  const r=await ingest({supplier_name:'Klaar Incasso',invoice_number:'E7',total:193.15,document_prepaid:193.15});await approve(r.id);await book(r.id);
  expect((await db.query("SELECT entry_id FROM fin_journal_lines GROUP BY entry_id HAVING round(sum(debit-credit),2)<>0")).rows).toEqual([]);
 });
});
