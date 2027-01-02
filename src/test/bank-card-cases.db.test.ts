import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import base from './bank-link-base.sql?raw';
import m286 from '../../drizzle/migrations/0286_bank_link_status_and_booked_differences.sql?raw';
import m287 from '../../drizzle/migrations/0287_bank_reconcile_exact_and_company_scoped.sql?raw';
import m288 from '../../drizzle/migrations/0288_card_receipt_review_and_ponto_selection.sql?raw';
import m208 from '../../drizzle/migrations/0208_role_and_tenant_guards.sql?raw';
import m290 from '../../drizzle/migrations/0290_ponto_sync_review_and_company_guard.sql?raw';
import m291 from '../../drizzle/migrations/0291_ponto_sync_respects_undone_links.sql?raw';
import { setupRebillDb, login, id, T, OTHER, ADMIN, CREW, COMPANY } from './historic-rebill-db';

/** Drie verzonnen kaartbetalingen die niet te koppelen waren. Geen echte klanten, facturen of bankgegevens. */
let db: PGlite;
const CO2 = id(20);
const F = (n: number) => id(100 + n), L = (n: number) => id(200 + n), W = (n: number) => id(300 + n), B = (n: number) => id(400 + n), E = (n: number) => id(500 + n);
const rows = async <R = Record<string, unknown>>(s: string) => { await db.exec('RESET ROLE'); const r = (await db.query<R>(s)).rows; await login(db); return r; };
const root = async (s: string) => { await db.exec('RESET ROLE'); await db.exec(s); await login(db); };
const status = async (n: number, co = COMPANY) => (await db.query(`SELECT customer_paid::float8 paid, bank_linked::float8 linked, bank_rest::float8 rest, bank_over::float8 "over", payment_diff::float8 diff, credited::float8 credited FROM fin_bank_link_status('${co}','${F(n)}')`)).rows[0];
const paid = async (n: number) => (await rows(`SELECT f.paid_amount::float8 fin, f.status, i.paid_amount::float8 app FROM fin_invoices f JOIN invoices i ON 'wb-'||i.id=f.source_ref WHERE f.id='${F(n)}'`))[0];
const lines = (where = `e.source='bank-part'`) => rows(`SELECT l.account,l.debit::float8 d,l.credit::float8 c FROM fin_journal_lines l JOIN fin_journal_entries e ON e.id=l.entry_id WHERE ${where} ORDER BY l.account`);
const balanced = async () => { const r = (await rows<{ bad: number }>(`SELECT count(*)::int bad FROM (SELECT entry_id FROM fin_journal_lines GROUP BY entry_id HAVING sum(debit)<>sum(credit)) x`))[0]!; expect(r.bad).toBe(0); };
const one = async (q: string) => Number(Object.values((await rows<Record<string, unknown>>(q))[0]!)[0]);

/** Factuur van januari 2027 voor werk in december 2026. */
const inv = (n: number, total: number, card: number, o: { paid?: number; co?: string; t?: string; number?: string } = {}) => { const co = o.co ?? COMPANY, t = o.t ?? T; return `
 INSERT INTO work_orders(id,paid_amount,paid_method,paid_at,tenant_id) VALUES('${W(n)}',${card},'Bancontact','2026-12-29T10:00:00Z','${t}');
 INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,invoice_date,status,paid_amount,counterparty) VALUES('${F(n)}','${ADMIN}','${co}','${t}','verkoop','factuur','werkbonnen','wb-${L(n)}','${o.number ?? `SYN-27-${n}`}','2027-01-01','betaald',${o.paid ?? total},'Fictieve klant ${n}');
 INSERT INTO fin_invoice_lines(user_id,company_id,invoice_id,ex_vat,vat,tenant_id) VALUES('${ADMIN}','${co}','${F(n)}',${total},0,'${t}');
 INSERT INTO invoices(id,tenant_id,number,kind,issue_date,due_date,customer,lines,vat_rate,net,vat,total,paid_amount,status,work_order_id,service_start,service_end) VALUES('${L(n)}','${t}','${o.number ?? `SYN-27-${n}`}','factuur','2027-01-01','2027-01-15','{"name":"Fictieve klant ${n}"}','[]',0,${total},0,${total},${o.paid ?? total},'verzonden','${W(n)}','2026-12-29','2026-12-29');`; };
const bank = (n: number, amount: number, o: { desc?: string; party?: string; co?: string; t?: string } = {}) => `INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,counterparty,description,bank_account,dedupe_key) VALUES('${B(n)}','${ADMIN}','${o.co ?? COMPANY}','${o.t ?? T}','2026-12-31',${amount},'${o.party ?? 'CCV'}','${o.desc ?? 'CCV kaartbetalingen 29/12'}','550200','synthetic:${B(n)}');`;
const posted = (n: number, journal: string, source: string, dr: string, amount: number, extra = '') => `INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref,reference) VALUES('${E(n)}','${ADMIN}','${COMPANY}','${T}','${journal}','2026-12-30','${source}',${source === 'bank' ? `'${B(n)}'` : 'NULL'},${extra || 'NULL'});
 INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${COMPANY}','${T}','${E(n)}','${dr}',${amount},0),('${ADMIN}','${COMPANY}','${T}','${E(n)}','400110',0,${amount});`;
const company = (co: string, t: string) => `INSERT INTO companies(id,user_id,name,tenant_id) VALUES('${co}','${ADMIN}','Fictieve boekhouding','${t}');
 INSERT INTO fin_accounts(user_id,company_id,number,name,tenant_id) SELECT '${ADMIN}','${co}',n,x,'${t}' FROM (VALUES('550200','Bank'),('400110','Klanten'),('440110','Leveranciers'),('653000','Bankkosten'),('653200','Betalingsverschillen'),('753200','Betalingsverschillen opbrengsten'),('489000','Andere diverse schulden'),('499000','Wachtrekening'),('700000','Omzet')) v(n,x);`;
const reset = async (sql: string) => { await db.exec(`RESET ROLE; TRUNCATE ponto_transactions,fin_receipt_reviews,fin_customer_overpayments,fin_payment_differences,ponto_reconciliations,sales_rebills,credit_note_allocations,fin_bank_allocations,fin_audit,fin_journal_lines,fin_journal_entries,fin_bank_tx,fin_invoice_lines,fin_invoices,invoices,customers,companies,fin_accounts,work_orders CASCADE; ${company(COMPANY, T)} ${sql}`); await login(db); };
const over = (tx: number, n: number, gross: number, excess: number, account = '489000', confirmed = true) => db.query(`SELECT fin_settle_paid_with_overpayment('${B(tx)}','${F(n)}',${gross},${excess},'${account}',${confirmed})`);
const booked = (tx: number, n: number, entry: number) => db.query(`SELECT fin_settle_paid_with_booked_difference('${B(tx)}','${F(n)}','${E(entry)}')`);
const hold = (tx: number, n: number, gross: number, note = 'Klant betwist het bedrag') => db.query<{ r: Record<string, unknown> }>(`SELECT fin_hold_disputed_receipt('${B(tx)}','${F(n)}',${gross},'${note}') r`);

beforeAll(async () => {
 db = await setupRebillDb();
 await db.exec(`${base} ALTER TABLE invoices ADD COLUMN IF NOT EXISTS service_start date; ALTER TABLE invoices ADD COLUMN IF NOT EXISTS service_end date;`);
 for (const s of [m286, m287, m288, m290, m291]) await db.exec(s);
 const booking = m208.match(/CREATE OR REPLACE FUNCTION public\.fin_book_reconciled_sales_tx[\s\S]*?END \$(\w*)\$;?/); if (!booking) throw new Error('boekfunctie niet gevonden');
 await db.exec(booking[0]);
 await db.exec(`GRANT SELECT,INSERT,UPDATE,DELETE ON companies TO authenticated; CREATE OR REPLACE FUNCTION public.owns_company(c uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT public.has_role(auth.uid(),'admin') AND EXISTS(SELECT 1 FROM public.companies WHERE id=c AND user_id=auth.uid()) $$;`);
}, 60_000);
afterAll(async () => { if (db) await db.close(); });

describe('A: factuur 431,84 al betaald, 247,72 aan de bank, kaartontvangst 184,12 nog te koppelen', () => {
 beforeEach(() => reset(`${inv(1, 431.84, 184.12)} ${bank(1, 247.72, { party: 'Fictieve klant' })} ${posted(1, 'bank', 'bank', '550200', 247.72, `'SYN-27-1'`)} UPDATE fin_bank_tx SET matched_invoice_id='${F(1)}',entry_id='${E(1)}' WHERE id='${B(1)}'; ${bank(2, 184.12)} ${bank(3, 184.12)}`));
 it('koppelt alleen de rest: exact Dr bank / Cr klanten 184,12, betaald blijft 431,84, prestatiedatum en nummer ongewijzigd', async () => {
  const before = await rows(`SELECT number,issue_date,service_start,service_end FROM invoices`);
  expect(await status(1)).toMatchObject({ paid: 431.84, linked: 247.72, rest: 184.12 });
  await db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`);
  expect(await lines(`e.source_ref='${B(2)}'`)).toEqual([{ account: '400110', d: 0, c: 184.12 }, { account: '550200', d: 184.12, c: 0 }]);
  expect(await status(1)).toMatchObject({ paid: 431.84, linked: 431.84, rest: 0, over: 0 });
  expect(await paid(1)).toEqual({ fin: 431.84, status: 'betaald', app: 431.84 });
  expect(await rows(`SELECT number,issue_date,service_start,service_end FROM invoices`)).toEqual(before);
  await balanced();
 });
 it('een tweede, gelijke ontvangst kan er niet meer bij', async () => {
  await db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(3)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/al een betaling/);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/al gekoppeld/);
  expect(await one(`SELECT count(*) FROM fin_journal_entries`)).toBe(2);
 });
});

describe('B: factuur 371,66, 0,20 al geboekt als verschil, werkelijke ontvangst 371,46', () => {
 beforeEach(() => reset(`${inv(2, 371.66, 371.66)} ${posted(5, 'divers', 'handmatig', '653200', 0.2)} ${bank(2, 371.46)} ${bank(3, 371.46)}`));
 it('gebruikt de bestaande boeking één keer: alleen Dr bank / Cr klanten 371,46 erbij, samen exact 371,66', async () => {
  await booked(2, 2, 5);
  expect(await lines()).toEqual([{ account: '400110', d: 0, c: 371.46 }, { account: '550200', d: 371.46, c: 0 }]);
  expect(await one(`SELECT sum(debit) FROM fin_journal_lines WHERE account='653200'`)).toBe(0.2);
  expect(await one(`SELECT sum(credit-debit) FROM fin_journal_lines WHERE account='400110'`)).toBe(371.66);
  expect(await status(2)).toMatchObject({ paid: 371.66, linked: 371.46, diff: 0.2, rest: 0 });
  expect(await paid(2)).toEqual({ fin: 371.66, status: 'betaald', app: 371.66 });
  await expect(booked(2, 2, 5)).rejects.toThrow(/al verwerkt/); await expect(booked(3, 2, 5)).rejects.toThrow(/geen tekort/);
  expect(await one('SELECT count(*) FROM fin_journal_entries')).toBe(2); await balanced();
 });
 it('een ander tekort dan het geboekte sluit niet en laat niets achter', async () => {
  await root(`UPDATE fin_bank_tx SET amount=371.40 WHERE id='${B(2)}'`);
  await expect(booked(2, 2, 5)).rejects.toThrow(/geen betalingsverschil/);
  expect(await lines()).toEqual([]); expect(await one('SELECT count(*) FROM ponto_reconciliations')).toBe(0); expect(await one('SELECT count(*) FROM fin_payment_differences')).toBe(0);
 });
});

describe('C: factuur 199,34, kaart bruto 432,54, netto 432,39, commissie 0,15, teveel 233,20', () => {
 beforeEach(() => reset(`${inv(3, 199.34, 432.54)} ${bank(2, 432.39)} ${bank(3, 432.39)}`));
 const exact = [{ account: '400110', d: 0, c: 199.34 }, { account: '489000', d: 0, c: 233.2 }, { account: '550200', d: 432.39, c: 0 }, { account: '653000', d: 0.15, c: 0 }];
 it('boekt het teveel als schuld om na te kijken; factuur, kost en verschil blijven zuiver', async () => {
  await over(2, 3, 432.54, 233.2);
  expect(await lines()).toEqual(exact); await balanced();
  expect(await status(3)).toMatchObject({ paid: 199.34, linked: 199.34, rest: 0, over: 0, diff: 0 });
  expect(await paid(3)).toEqual({ fin: 199.34, status: 'betaald', app: 199.34 });
  expect(await rows(`SELECT amount::float8 a,gross::float8 g,fee::float8 f,account,reviewed_at FROM fin_customer_overpayments`)).toEqual([{ a: 233.2, g: 432.54, f: 0.15, account: '489000', reviewed_at: null }]);
  expect(await one('SELECT count(*) FROM fin_payment_differences')).toBe(0);
  expect(await one('SELECT count(*) FROM fin_bank_tx WHERE amount<0')).toBe(0);
  await expect(over(2, 3, 432.54, 233.2)).rejects.toThrow(/al verwerkt/);
  await expect(over(3, 3, 432.54, 233.2)).rejects.toThrow(/al een betaling/);
 });
 it('weigert stil volledig koppelen, een ander bedrag, een onbevestigde commissie en een kosten- of omzetrekening', async () => {
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(3)}','550200','400110',NULL)`)).rejects.toThrow(/verschilt/);
  await expect(over(2, 3, 432.54, 233.19)).rejects.toThrow(/exact/);
  await expect(over(2, 3, 432.39, 233.05)).rejects.toThrow(/niet het kaartbedrag op de werkbon/);
  await expect(over(2, 3, 432.54, 233.2, '489000', false)).rejects.toThrow(/bevestig de commissie/);
  for (const a of ['753200', '653200', '700000', '400110', '481111']) await expect(over(2, 3, 432.54, 233.2, a)).rejects.toThrow(/schuld- of wachtrekening/);
  expect(await lines()).toEqual([]); expect(await one('SELECT count(*) FROM ponto_reconciliations')).toBe(0);
 });
 it('bruto in de mededeling is zelf bewijs voor de commissie', async () => {
  await root(`UPDATE fin_bank_tx SET description='BRUTO: 432,54 - COMM 0,15' WHERE id='${B(2)}'`);
  await over(2, 3, 432.54, 233.2, '499000', false);
  expect(await one(`SELECT credit FROM fin_journal_lines WHERE account='499000'`)).toBe(233.2);
  expect(await rows(`SELECT detail->>'commissie_bewijs' b FROM fin_audit WHERE action='betaalde_factuur_bank_gekoppeld'`)).toEqual([{ b: 'mededeling' }]);
 });
 it('nakijken vraagt een toelichting en boekt niets; ongedaan maken herstelt alles', async () => {
  await over(2, 3, 432.54, 233.2);
  const o = (await rows<{ id: string }>('SELECT id FROM fin_customer_overpayments'))[0]!.id;
  await expect(db.query(`SELECT fin_review_overpayment('${o}',' ')`)).rejects.toThrow(/Noteer kort/);
  await db.query(`SELECT fin_review_overpayment('${o}','Besproken met de fictieve klant')`);
  expect(await lines()).toEqual(exact);
  await db.query(`SELECT fin_undo_bank_allocations('${B(2)}')`);
  expect(await one('SELECT count(*) FROM fin_customer_overpayments')).toBe(0); expect(await lines()).toEqual([]);
  expect(await status(3)).toMatchObject({ paid: 199.34, linked: 0, rest: 199.34 }); expect(await paid(3)).toMatchObject({ fin: 199.34, status: 'betaald' });
  await over(2, 3, 432.54, 233.2); expect(await lines()).toEqual(exact);
 });
 it('te betalen 199,34 na een creditnota van 233,20 geeft dezelfde boeking', async () => {
  await reset(`${inv(3, 432.54, 432.54)} INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,invoice_date,status,paid_amount,original_invoice_id) VALUES('${F(4)}','${ADMIN}','${COMPANY}','${T}','verkoop','creditnota','werkbonnen','syn-cn','SYN-CN','2027-01-01','betaald',0,'${F(3)}'); INSERT INTO fin_invoice_lines(user_id,company_id,invoice_id,ex_vat,vat,tenant_id) VALUES('${ADMIN}','${COMPANY}','${F(4)}',-233.2,0,'${T}'); ${bank(2, 432.39)}`);
  expect(await status(3)).toMatchObject({ credited: 233.2, rest: 199.34 });
  await over(2, 3, 432.54, 233.2); expect(await lines()).toEqual(exact);
 });
 it('deel vooraf betaald via de bank: alleen het nog af te letteren deel is factuurbetaling, de rest is teveel', async () => {
  await root(`${bank(1, 100, { party: 'Voorschot' })} ${posted(1, 'bank', 'bank', '550200', 100, `'SYN-27-3'`)} UPDATE fin_bank_tx SET matched_invoice_id='${F(3)}',entry_id='${E(1)}' WHERE id='${B(1)}';`);
  expect(await status(3)).toMatchObject({ linked: 100, rest: 99.34 });
  await expect(over(2, 3, 432.54, 233.2)).rejects.toThrow(/exact/);
  await over(2, 3, 432.54, 333.2);
  expect(await status(3)).toMatchObject({ linked: 199.34, rest: 0, over: 0 }); await balanced();
 });
 it('uitbetaling voor meerdere klanten wordt nooit als teveel van één klant geboekt', async () => {
  await root(`${inv(6, 100, 100)} ${inv(7, 50, 50)} ${bank(4, 150)}`);
  await expect(over(4, 6, 150, 50)).rejects.toThrow(/niet het kaartbedrag/);
  await db.query(`SELECT fin_split_bank_payment('${B(4)}',$1::jsonb)`, [JSON.stringify([{ type: 'paid', id: F(6), amount: 100 }, { type: 'paid', id: F(7), amount: 50 }])]);
  expect(await status(6)).toMatchObject({ rest: 0 }); expect(await status(7)).toMatchObject({ rest: 0 }); await balanced();
 });
 it('ander bedrijf en andere rollen: geweigerd en niets zichtbaar', async () => {
  await root(`${company(CO2, OTHER)} ${inv(8, 199.34, 432.54, { co: CO2, t: OTHER, number: 'SYN-27-3' })} ${bank(8, 432.39, { co: CO2, t: OTHER })}`);
  await expect(over(8, 8, 432.54, 233.2)).rejects.toThrow(/niet gevonden/);
  await expect(over(2, 8, 432.54, 233.2)).rejects.toThrow(/betaald gemarkeerde/);
  await over(2, 3, 432.54, 233.2);
  const o = (await rows<{ id: string }>('SELECT id FROM fin_customer_overpayments'))[0]!.id;
  await login(db, ADMIN, OTHER);
  expect((await db.query('SELECT * FROM fin_customer_overpayments')).rows).toEqual([]);
  await expect(db.query(`SELECT fin_review_overpayment('${o}','x')`)).rejects.toThrow(/niet gevonden/);
  await expect(db.query(`SELECT fin_undo_bank_allocations('${B(2)}')`)).rejects.toThrow(/niet gevonden/);
  await login(db, CREW); await expect(over(3, 3, 432.54, 233.2)).rejects.toThrow(/beheerder/);
  expect((await db.query('SELECT * FROM fin_customer_overpayments')).rows).toEqual([]);
  expect(await one(`SELECT count(*) FROM fin_journal_lines WHERE company_id='${CO2}'`)).toBe(0);
  await expect(db.exec(`SET ROLE authenticated; INSERT INTO fin_customer_overpayments DEFAULT VALUES;`)).rejects.toThrow(/permission denied/);
  await login(db);
 });
});

describe('C betwist: 199,34 is zeker, 233,20 blijft apart en ongeboekt', () => {
 beforeEach(() => reset(`${inv(3, 199.34, 432.54)} ${inv(4, 233.05, 233.05)} ${bank(2, 432.39, { party: 'EUROPABANK N.V.', desc: 'VISA-UID: 1 DD. 2026-dec-08 BRUTO: 432,54 - COMM 0,15' })}`));
 it('koppelt alleen het factuurdeel; het betwiste deel staat op geen enkele rekening', async () => {
  expect((await hold(2, 3, 432.54)).rows[0]!.r).toMatchObject({ linked: 199.34, disputed: 233.2, bankOpen: 233.05 });
  expect(await lines()).toEqual([{ account: '400110', d: 0, c: 199.34 }, { account: '550200', d: 199.34, c: 0 }]); await balanced();
  expect(await rows(`SELECT gross::float8 g,fee::float8 f,linked::float8 l,disputed::float8 d,bank_open::float8 b,note FROM fin_receipt_reviews`)).toEqual([{ g: 432.54, f: 0.15, l: 199.34, d: 233.2, b: 233.05, note: 'Klant betwist het bedrag' }]);
  expect(await rows(`SELECT entry_id FROM fin_bank_tx WHERE id='${B(2)}'`)).toEqual([{ entry_id: null }]);
  for (const t of ['fin_customer_overpayments', 'fin_payment_differences']) expect(await one(`SELECT count(*) FROM ${t}`)).toBe(0);
  expect(await status(3)).toMatchObject({ paid: 199.34, linked: 199.34, rest: 0, over: 0 });
 });
 it('zolang betwist: geen verdeling, rekening, wachtrekening, klanttegoed of ongedaan maken', async () => {
  await hold(2, 3, 432.54); const before = await lines();
  await expect(db.query(`SELECT fin_split_bank_payment('${B(2)}',$1::jsonb)`, [JSON.stringify([{ type: 'paid', id: F(4), amount: 233.05 }])])).rejects.toThrow(/betwisting/);
  for (const source of ['bank', 'wacht']) await expect(db.query(`SELECT fin_post_entry('${COMPANY}','bank','2026-12-31','x',NULL,'${source}','${B(2)}','[{"account":"550200","debit":233.05,"credit":0},{"account":"700000","debit":0,"credit":233.05}]'::jsonb)`)).rejects.toThrow(/betwisting/);
  await expect(db.query(`UPDATE fin_bank_tx SET entry_id=(SELECT entry_id FROM fin_bank_allocations LIMIT 1) WHERE id='${B(2)}'`)).rejects.toThrow(/betwisting/);
  await expect(db.query(`SELECT fin_undo_bank_allocations('${B(2)}')`)).rejects.toThrow(/betwisting/);
  await expect(over(2, 3, 432.54, 233.2)).rejects.toThrow(/al verwerkt/); await expect(hold(2, 3, 432.54)).rejects.toThrow(/al verwerkt/);
  expect(await lines()).toEqual(before);
 });
 it('opheffen vraagt een beslissing, boekt niets en geeft de rest weer vrij', async () => {
  const review = String((await hold(2, 3, 432.54)).rows[0]!.r['reviewId']);
  await expect(db.query(`SELECT fin_release_receipt_review('${review}',' ')`)).rejects.toThrow(/Noteer/);
  await login(db, ADMIN, OTHER); await expect(db.query(`SELECT fin_release_receipt_review('${review}','x')`)).rejects.toThrow(/niet gevonden/); expect((await db.query('SELECT * FROM fin_receipt_reviews')).rows).toEqual([]);
  await login(db, CREW); await expect(db.query(`SELECT fin_release_receipt_review('${review}','x')`)).rejects.toThrow(/beheerder/); await login(db);
  const before = await lines(); await db.query(`SELECT fin_release_receipt_review('${review}','Besproken')`); expect(await lines()).toEqual(before);
  await db.query(`SELECT fin_undo_bank_allocations('${B(2)}')`); expect(await lines()).toEqual([]); expect(await paid(3)).toMatchObject({ status: 'betaald' });
 });
 it('weigert zonder reden, met een ander kaartbedrag of als er niets boven de factuur is', async () => {
  await root(bank(3, 233.05));
  await expect(hold(2, 3, 432.54, ' ')).rejects.toThrow(/waarom/); await expect(hold(2, 3, 432.39)).rejects.toThrow(/niet het kaartbedrag/); await expect(hold(3, 4, 233.05)).rejects.toThrow(/geen bedrag boven/);
  expect(await lines()).toEqual([]);
 });
});

describe('kaartontvangst en aankoopcreditnota', () => {
 const split = (tx: number) => db.query(`SELECT fin_split_bank_payment('${B(tx)}',$1::jsonb)`, [JSON.stringify([{ type: 'finance', id: F(50), amount: 375.1 }])]);
 it('een CCV-ontvangst kan er niet aan; een echte terugbetaling van de leverancier wel', async () => {
  await reset(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,invoice_date,status,paid_amount,counterparty) VALUES('${F(50)}','${ADMIN}','${COMPANY}','${T}','aankoop','creditnota','import','syn-50','LEV-1','2026-12-01','open',0,'Fictieve leverancier');
   INSERT INTO fin_invoice_lines(user_id,company_id,invoice_id,ex_vat,vat,tenant_id) VALUES('${ADMIN}','${COMPANY}','${F(50)}',375.1,0,'${T}'); ${bank(2, 375.1)} ${bank(3, 375.1, { party: 'Fictieve leverancier', desc: 'Terugbetaling LEV-1' })}`);
  await expect(split(2)).rejects.toThrow(/nooit bij een aankoopcreditnota/); expect(await lines()).toEqual([]);
  await split(3); expect(await lines()).toEqual([{ account: '440110', d: 0, c: 375.1 }, { account: '550200', d: 375.1, c: 0 }]);
 });
});

describe('gekozen Ponto-ontvangsten klaarzetten', () => {
 const ponto = (k: string, amount: number, o: { date?: string | null; acc?: string; t?: string } = {}) => `INSERT INTO ponto_transactions(transaction_key,account_id,amount,remittance,counterpart_name,execution_date,tenant_id) VALUES('${o.acc ?? 'acc'}:${k}','${o.acc ?? 'acc'}',${amount},'AFREK. BANCONTACT TRANSACTIE DAT. 20261223 MREF. Fictief','STICHTING BEHEERDERDENGELDEN CCV',${o.date === null ? 'NULL' : `'${o.date ?? '2026-12-23'}'`},'${o.t ?? T}');`;
 const load = (keys: string[], co = COMPANY) => db.query<{ r: unknown }>(`SELECT fin_import_ponto_receipts('${co}',$1::text[]) r`, [keys]).then((x) => x.rows[0]!.r);
 const pending = () => db.query(`SELECT transaction_key k,amount::float8 a,bank_account b,state s FROM fin_ponto_receipts_pending('${COMPANY}')`).then((x) => x.rows);
 const five: [string, number, string][] = [['k1', 246.49, '2026-12-23'], ['k2', 276.81, '2026-12-23'], ['k3', 280.34, '2026-12-23'], ['k4', 380.36, '2026-12-27'], ['k5', 236.07, '2026-12-28']];
 beforeEach(() => reset(`${bank(1, 10)} UPDATE fin_bank_tx SET dedupe_key='ponto:acc:oud' WHERE id='${B(1)}'; ${five.map(([k, a, date]) => ponto(k, a, { date })).join(' ')} ${ponto('niet-gekozen', 684.28)}`));
 it('vijf gekozen ontvangsten, samen 1.420,07: exacte sleutel, datum, bedrag en rekening; niets geboekt; herhalen voegt niets toe', async () => {
  expect(await pending()).toHaveLength(6);
  const keys = five.map(([k]) => `acc:${k}`);
  expect(await load(keys)).toEqual({ added: 5, existing: 0, total: 1420.07 });
  expect(await rows(`SELECT dedupe_key k,amount::float8 a,tx_date::text d,bank_account b,entry_id e,matched_invoice_id m,review_only r,user_id u,tenant_id t FROM fin_bank_tx WHERE id<>'${B(1)}' ORDER BY dedupe_key`)).toEqual(five.map(([k, a, d]) => ({ k: `ponto:acc:${k}`, a, d, b: '550200', e: null, m: null, r: true, u: ADMIN, t: T })));
  expect(await load(keys)).toEqual({ added: 0, existing: 5, total: 0 });
  for (const t of ['fin_journal_entries', 'ponto_reconciliations', 'fin_bank_allocations']) expect(await one(`SELECT count(*) FROM ${t}`)).toBe(0);
  expect(await pending()).toEqual([{ k: 'acc:niet-gekozen', a: 684.28, b: '550200', s: 'klaar' }]);
  expect(await one(`SELECT count(*) FROM fin_audit WHERE action='ponto_ontvangst_klaargezet'`)).toBe(5);
 });
 it('alles of niets: uitgaand, onbekend, dubbel gekozen, al gekoppeld, zonder datum, onduidelijke rekening of ander bestand', async () => {
  await root(`${ponto('uit', -50)} ${ponto('leeg', 20, { date: null })} ${ponto('x', 30, { acc: 'nieuw' })} ${ponto('claim', 40)} INSERT INTO ponto_reconciliations(transaction_key,amount,paid_at,tenant_id) VALUES('acc:claim',40,'2026-12-23','${T}'); ${ponto('coda', 77)} ${bank(7, 77)} UPDATE fin_bank_tx SET tx_date='2026-12-23' WHERE id='${B(7)}'; ${ponto('vreemd', 60, { t: OTHER })}`);
  const cases: [string[], RegExp][] = [[['acc:k1', 'acc:uit'], /Alleen ontvangsten/], [['acc:k1', 'acc:weg'], /niet via Ponto/], [['acc:k1', 'acc:k1'], /één keer/], [['acc:k1', 'acc:claim'], /al aan een factuur/], [['acc:k1', 'acc:leeg'], /bankdatum/], [['acc:k1', 'nieuw:x'], /niet eenduidig/], [['acc:k1', 'acc:coda'], /ander bestand/], [['acc:vreemd'], /niet via Ponto/], [[], /Kies/]];
  for (const [keys, re] of cases) await expect(load(keys), String(keys)).rejects.toThrow(re);
  expect(await one('SELECT count(*) FROM fin_bank_tx')).toBe(2);
  expect(Object.fromEntries((await pending() as { k: string; s: string }[]).map((x) => [x.k, x.s]))).toMatchObject({ 'acc:k1': 'klaar', 'acc:claim': 'al_gekoppeld', 'acc:leeg': 'datum_ontbreekt', 'nieuw:x': 'rekening_onbekend', 'acc:coda': 'mogelijk_dubbel' });
  await login(db, ADMIN, OTHER); await expect(load(['acc:k1'])).rejects.toThrow(/niet gevonden/); expect(await pending()).toEqual([]);
  await login(db, CREW); await expect(load(['acc:k1'])).rejects.toThrow(/beheerder/); await login(db);
 });
});

describe('uurlijkse controle op de database: nooit iets dat de beheerder zelf verwerkt', () => {
 const KEY = 'acc:k1';
 const sync = (n = 60, amount = 100, key = KEY) => db.query<{ ok: boolean }>(`SELECT reconcile_sales_payment('${L(n)}','${key}',${amount},'ref','2026-12-23') ok`).then((r) => r.rows[0]!.ok);
 const openInv = (n: number, o: { co?: string; t?: string } = {}) => `${inv(n, 100, 0, { paid: 0, ...o })} UPDATE fin_invoices SET status='open' WHERE id='${F(n)}';`;
 const receipt = (extra = '') => `${bank(60, 100)} UPDATE fin_bank_tx SET dedupe_key='ponto:${KEY}'${extra} WHERE id='${B(60)}';`;
 const untouched = async () => { expect(await one('SELECT count(*) FROM ponto_reconciliations')).toBe(0); expect(await one(`SELECT sum(paid_amount) FROM invoices`)).toBe(0); expect(await one(`SELECT count(*) FROM fin_bank_tx WHERE entry_id IS NOT NULL`)).toBe(0); };
 it('een gewone ontvangst wordt verwerkt, één keer', async () => {
  await reset(`${openInv(60)} ${receipt()}`); expect(await sync()).toBe(true); expect(await sync()).toBe(false);
  expect(await rows(`SELECT paid_amount::float8 p FROM invoices`)).toEqual([{ p: 100 }]); expect(await lines(`e.source='bank'`)).toEqual([{ account: '400110', d: 0, c: 100 }, { account: '550200', d: 100, c: 0 }]); await balanced();
 });
 it('klaargezet nadat de controle haar lijst las: de database weigert alsnog', async () => {
  await reset(`${openInv(60)} ${receipt(', review_only=true')}`); expect(await sync()).toBe(false); await untouched();
 });
 it('losgekoppeld door de beheerder: niet opnieuw koppelen', async () => {
  await reset(`${openInv(60)} ${receipt()} INSERT INTO fin_audit(user_id,company_id,entity,entity_id,action) VALUES('${ADMIN}','${COMPANY}','bankverrichting','${B(60)}','koppeling_ongedaan');`);
  expect(await sync()).toBe(false); await untouched();
 });
 it('in betwisting: ook zonder gebruikte sleutel geweigerd', async () => {
  await reset(`${openInv(60)} ${receipt()} INSERT INTO fin_receipt_reviews(tenant_id,company_id,user_id,transaction_id,invoice_id,gross,fee,linked,disputed,bank_open,note) VALUES('${T}','${COMPANY}','${ADMIN}','${B(60)}','${F(60)}',100,0,40,60,60,'verzonnen');`);
  expect(await sync()).toBe(false); await untouched();
 });
 it('een factuur of ontvangst van een ander bedrijf wordt nooit geraakt', async () => {
  await reset(`${company(CO2, OTHER)} ${openInv(61, { co: CO2, t: OTHER })} ${bank(61, 100, { co: CO2, t: OTHER })} UPDATE fin_bank_tx SET dedupe_key='ponto:${KEY}' WHERE id='${B(61)}';`);
  expect(await sync(61)).toBe(false); await untouched();
  await root(openInv(60)); expect(await sync(60)).toBe(true);
  expect(await rows(`SELECT entry_id FROM fin_bank_tx WHERE id='${B(61)}'`)).toEqual([{ entry_id: null }]);
  await root(`INSERT INTO ponto_transactions(transaction_key,account_id,amount,tenant_id) VALUES('acc:vreemd','acc',50,'${OTHER}'); ${openInv(62)}`);
  await expect(db.query(`SELECT link_bank_transaction('acc:vreemd','${L(62)}')`)).rejects.toThrow(/niet gevonden/);
 });
});
