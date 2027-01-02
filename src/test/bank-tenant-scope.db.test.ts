import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import base from './bank-link-base.sql?raw';
import m286 from '../../drizzle/migrations/0286_bank_link_status_and_booked_differences.sql?raw';
import m287 from '../../drizzle/migrations/0287_bank_reconcile_exact_and_company_scoped.sql?raw';
import m288 from '../../drizzle/migrations/0288_card_receipt_review_and_ponto_selection.sql?raw';
import { setupRebillDb, login, id, T, OTHER, ADMIN, COMPANY } from './historic-rebill-db';

/**
 * Twee verzonnen bedrijven met dezelfde naam, dezelfde factuurnummers en dezelfde beheerder als eigenaar van beide boekhoudingen
 * (zoals een globale beheerder die van bedrijf wisselt). De functies draaien met verhoogde rechten: ze moeten het bedrijf zelf afbakenen.
 */
let db: PGlite;
const CO2 = id(20);
const F = (n: number) => id(100 + n), L = (n: number) => id(200 + n), W = (n: number) => id(300 + n), B = (n: number) => id(400 + n), P = (n: number) => id(600 + n), E = (n: number) => id(700 + n);
const rows = async <R = Record<string, unknown>>(s: string) => { await db.exec('RESET ROLE'); const r = (await db.query<R>(s)).rows; await login(db); return r; };
const root = async (s: string) => { await db.exec('RESET ROLE'); await db.exec(s); await login(db); };
const NR = 'F-2026-001';
const side = (co: string, t: string, k: number) => `
 INSERT INTO companies(id,user_id,name,tenant_id) VALUES('${co}','${ADMIN}','Riory BV','${t}');
 INSERT INTO fin_accounts(user_id,company_id,number,name,tenant_id) VALUES('${ADMIN}','${co}','550200','Bank','${t}'),('${ADMIN}','${co}','400110','Klanten','${t}'),('${ADMIN}','${co}','440110','Leveranciers','${t}'),('${ADMIN}','${co}','653000','Bankkosten','${t}'),('${ADMIN}','${co}','653200','Betalingsverschillen','${t}');
 INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,invoice_date,status,paid_amount,counterparty) VALUES('${F(k)}','${ADMIN}','${co}','${t}','verkoop','factuur','import','imp-${k}','${NR}','2026-12-01','open',0,'Fictieve klant');
 INSERT INTO fin_invoice_lines(user_id,company_id,invoice_id,ex_vat,vat,tenant_id) VALUES('${ADMIN}','${co}','${F(k)}',100,0,'${t}');
 INSERT INTO invoices(id,tenant_id,number,kind,issue_date,due_date,customer,lines,vat_rate,net,vat,total,paid_amount,status) VALUES('${L(k)}','${t}','${NR}','factuur','2026-12-01','2026-12-31','{"name":"Fictieve klant"}','[]',0,100,0,100,0,'verzonden');
 INSERT INTO purchase_invoices(id,kind,status,total,invoice_number,supplier_name,tenant_id) VALUES('${P(k)}','factuur','goedgekeurd',50,'A-1','Fictieve leverancier','${t}');
 INSERT INTO work_orders(id,paid_amount,paid_method,paid_at,tenant_id) VALUES('${W(k)}',100,'Bancontact','2026-12-10','${t}');
 INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,counterparty,description,bank_account,dedupe_key) VALUES
  ('${B(k)}','${ADMIN}','${co}','${t}','2026-12-12',100,'Fictieve betaler','Ontvangst','550200','synthetic:${B(k)}'),
  ('${B(k + 10)}','${ADMIN}','${co}','${t}','2026-12-12',-50,'Fictieve leverancier','Betaling','550200','synthetic:${B(k + 10)}'),
  ('${B(k + 20)}','${ADMIN}','${co}','${t}','2026-12-12',100,'CCV','CCV kaartbetalingen','550200','synthetic:${B(k + 20)}');`;
const reset = async () => { await db.exec(`RESET ROLE; TRUNCATE fin_payment_differences,ponto_reconciliations,sales_rebills,credit_note_allocations,fin_bank_allocations,fin_audit,fin_journal_lines,fin_journal_entries,fin_bank_tx,fin_invoice_lines,fin_invoices,invoices,customers,companies,fin_accounts,work_orders,purchase_invoices CASCADE; ${side(COMPANY, T, 1)} ${side(CO2, OTHER, 2)}`); await login(db); };
/** Alles van het andere bedrijf, als één vingerafdruk: mag door geen enkele oproep wijzigen. */
const other = async () => (await rows<{ h: string }>(`SELECT md5(concat_ws('|',
 (SELECT string_agg(i::text,',' ORDER BY id) FROM invoices i WHERE tenant_id='${OTHER}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM fin_invoices i WHERE tenant_id='${OTHER}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM purchase_invoices i WHERE tenant_id='${OTHER}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM work_orders i WHERE tenant_id='${OTHER}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM fin_bank_tx i WHERE tenant_id='${OTHER}'),
 (SELECT string_agg(i::text,',' ORDER BY transaction_key) FROM ponto_reconciliations i WHERE tenant_id='${OTHER}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM fin_journal_entries i WHERE company_id='${CO2}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM fin_journal_lines i WHERE company_id='${CO2}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM fin_bank_allocations i WHERE company_id='${CO2}'),
 (SELECT string_agg(i::text,',' ORDER BY id) FROM fin_payment_differences i WHERE company_id='${CO2}'))) h`))[0]!.h;
const own = () => rows<{ d: string; c: string; n: number }>(`SELECT coalesce(sum(debit),0)::text d, coalesce(sum(credit),0)::text c, count(DISTINCT entry_id)::int n FROM fin_journal_lines WHERE company_id='${COMPANY}'`);
const mine = async () => (await rows<{ h: string }>(`SELECT md5(concat_ws('|',(SELECT string_agg(i::text,',' ORDER BY id) FROM invoices i WHERE tenant_id='${T}'),(SELECT string_agg(i::text,',' ORDER BY id) FROM fin_invoices i WHERE tenant_id='${T}'),(SELECT string_agg(i::text,',' ORDER BY id) FROM fin_bank_tx i WHERE tenant_id='${T}'),(SELECT count(*) FROM fin_journal_lines WHERE company_id='${COMPANY}'),(SELECT count(*) FROM ponto_reconciliations WHERE tenant_id='${T}'),(SELECT count(*) FROM fin_bank_allocations WHERE company_id='${COMPANY}'),(SELECT count(*) FROM fin_payment_differences WHERE company_id='${COMPANY}'))) h`))[0]!.h;

beforeAll(async () => {
 db = await setupRebillDb();
 for (const s of [base, m286, m287, m288]) await db.exec(s);
 // Zoals in de echte database: eigenaarschap kijkt niet naar het bedrijf waarin de beheerder nu werkt.
 await db.exec(`CREATE OR REPLACE FUNCTION public.owns_company(c uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT public.has_role(auth.uid(),'admin') AND EXISTS(SELECT 1 FROM public.companies WHERE id=c AND user_id=auth.uid()) $$;`);
}, 60_000);
afterAll(async () => { if (db) await db.close(); });
beforeEach(reset);

describe('eigen boeking bij identieke factuurnummers in twee bedrijven', () => {
 it('rechtstreeks afletteren kiest de factuur van het eigen bedrijf; het andere bedrijf blijft onaangeroerd', async () => {
  const before = await other();
  await db.query(`SELECT fin_reconcile_bank('${B(1)}','${F(1)}','550200','400110',NULL)`);
  expect(await rows(`SELECT id,paid_amount::float8 p FROM invoices ORDER BY id`)).toEqual([{ id: L(1), p: 100 }, { id: L(2), p: 0 }]);
  expect(await rows(`SELECT invoice_id,tenant_id FROM ponto_reconciliations`)).toEqual([{ invoice_id: L(1), tenant_id: T }]);
  const b = await own(); expect(b[0]!.d).toBe(b[0]!.c); expect(b[0]!.n).toBe(1);
  expect(await other()).toBe(before);
 });

 it('de meervoudige weg en de verdeling doen hetzelfde, zonder "niet uniek" door het andere bedrijf', async () => {
  let before = await other();
  await db.query(`SELECT fin_reconcile_bank_multi('${B(1)}',ARRAY['${F(1)}']::uuid[],'550200','400110',NULL)`);
  expect(await rows(`SELECT id,paid_amount::float8 p FROM invoices ORDER BY id`)).toEqual([{ id: L(1), p: 100 }, { id: L(2), p: 0 }]);
  expect(await other()).toBe(before);
  await reset(); before = await other();
  await db.query(`SELECT fin_split_bank_payment('${B(1)}',$1::jsonb)`, [JSON.stringify([{ type: 'finance', id: F(1), amount: 100 }])]);
  expect(await rows(`SELECT id,paid_amount::float8 p FROM invoices ORDER BY id`)).toEqual([{ id: L(1), p: 100 }, { id: L(2), p: 0 }]);
  const b = await own(); expect(b[0]!.d).toBe('100.00'); expect(b[0]!.c).toBe('100.00');
  await db.query(`SELECT fin_undo_bank_allocations('${B(1)}')`);
  expect(await rows(`SELECT id,paid_amount::float8 p FROM invoices ORDER BY id`)).toEqual([{ id: L(1), p: 0 }, { id: L(2), p: 0 }]);
  expect(await other()).toBe(before);
 });

 it('hetzelfde nummer twee keer binnen het eigen bedrijf wordt niet stil gekozen', async () => {
  await root(`INSERT INTO invoices(id,tenant_id,number,kind,issue_date,due_date,customer,lines,vat_rate,net,vat,total,paid_amount,status) VALUES('${L(9)}','${T}','${NR}','factuur','2026-12-01','2026-12-31','{}','[]',0,100,0,100,0,'verzonden');`);
  const before = await mine();
  await expect(db.query(`SELECT fin_reconcile_bank('${B(1)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/niet uniek/);
  await expect(db.query(`SELECT fin_reconcile_bank_multi('${B(1)}',ARRAY['${F(1)}']::uuid[],'550200','400110',NULL)`)).rejects.toThrow(/niet uniek/);
  expect(await mine()).toBe(before);
 });

 it('eigen aankoopfactuur: Dr 440110 / Cr 550200 50,00, de gelijknamige van het andere bedrijf blijft goedgekeurd', async () => {
  await db.query(`SELECT fin_split_bank_payment('${B(11)}',$1::jsonb)`, [JSON.stringify([{ type: 'purchase', id: P(1), amount: 50 }])]);
  expect(await rows(`SELECT id,status FROM purchase_invoices ORDER BY id`)).toEqual([{ id: P(1), status: 'betaald' }, { id: P(2), status: 'goedgekeurd' }]);
  expect(await rows(`SELECT account,debit::float8 d,credit::float8 c FROM fin_journal_lines ORDER BY account`)).toEqual([{ account: '440110', d: 50, c: 0 }, { account: '550200', d: 0, c: 50 }]);
 });
});

describe('niets van een ander bedrijf via id of nummer', () => {
 it('aankoopfactuur van het andere bedrijf op id: geweigerd, niets gewijzigd', async () => {
  const [o, m] = [await other(), await mine()];
  await expect(db.query(`SELECT fin_split_bank_payment('${B(11)}',$1::jsonb)`, [JSON.stringify([{ type: 'purchase', id: P(2), amount: 50 }])])).rejects.toThrow(/goedgekeurde, onbetaalde aankoopfacturen/);
  expect(await other()).toBe(o); expect(await mine()).toBe(m);
 });

 it('werkbon van het andere bedrijf telt niet mee als kaartbetaling', async () => {
  await root(`UPDATE invoices SET work_order_id='${W(2)}' WHERE id='${L(1)}';`);
  const o = await other();
  await db.query(`SELECT fin_split_bank_payment('${B(21)}',$1::jsonb)`, [JSON.stringify([{ type: 'finance', id: F(1), amount: 100 }])]);
  // Zonder eigen werkbonbetaling is dit een gewone bankbetaling, geen 'al op de werkbon betaald'.
  expect(await rows(`SELECT mode,amount::float8 a FROM fin_bank_allocations`)).toEqual([{ mode: 'finance', a: 100 }]);
  expect(await rows(`SELECT paid_amount::float8 p FROM invoices WHERE id='${L(1)}'`)).toEqual([{ p: 100 }]);
  expect(await other()).toBe(o);
 });

 it('verrichting, factuur, verschil of boeking van het andere bedrijf: elke functie weigert en wijzigt niets', async () => {
  await root(`INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref,reference) VALUES('${E(2)}','${ADMIN}','${CO2}','${OTHER}','bank','2026-12-12','bank','${B(2)}','${NR}');
   INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${CO2}','${OTHER}','${E(2)}','550200',99.5,0),('${ADMIN}','${CO2}','${OTHER}','${E(2)}','400110',0,99.5);
   UPDATE fin_bank_tx SET matched_invoice_id='${F(2)}',entry_id='${E(2)}' WHERE id='${B(2)}';
   UPDATE fin_invoices SET paid_amount=99.5 WHERE id='${F(2)}';
   INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref) VALUES('${E(3)}','${ADMIN}','${CO2}','${OTHER}','divers','2026-12-12','handmatig',NULL);
   INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${CO2}','${OTHER}','${E(3)}','653200',0.5,0),('${ADMIN}','${CO2}','${OTHER}','${E(3)}','400110',0,0.5);
   INSERT INTO fin_payment_differences(id,tenant_id,company_id,user_id,invoice_id,entry_id,amount,account) VALUES('${id(900)}','${OTHER}','${CO2}','${ADMIN}','${F(2)}','${E(3)}',0.5,'653200');`);
  const [o, m] = [await other(), await mine()];
  const one = JSON.stringify([{ type: 'finance', id: F(2), amount: 100 }]);
  const calls: [string, RegExp][] = [
   [`SELECT fin_reconcile_bank('${B(2)}','${F(2)}','550200','400110',NULL)`, /niet gevonden/],
   [`SELECT fin_reconcile_bank('${B(1)}','${F(2)}','550200','400110',NULL)`, /Kies een factuur/],
   [`SELECT fin_reconcile_bank_multi('${B(2)}',ARRAY['${F(2)}']::uuid[],'550200','400110',NULL)`, /niet gevonden/],
   [`SELECT fin_reconcile_bank_multi('${B(1)}',ARRAY['${F(2)}']::uuid[],'550200','400110',NULL)`, /Kies facturen/],
   [`SELECT fin_split_bank_payment('${B(22)}','${one}'::jsonb)`, /niet gevonden/],
   [`SELECT fin_split_bank_payment('${B(1)}','${one}'::jsonb)`, /past niet bij deze verrichting/],
   [`SELECT fin_settle_paid_invoice('${B(22)}','${F(2)}','550200','400110',NULL)`, /niet gevonden/],
   [`SELECT fin_settle_paid_invoices('${B(22)}',ARRAY['${F(2)}']::uuid[],'550200','400110',NULL)`, /niet gevonden/],
   [`SELECT fin_settle_paid_gross('${B(22)}','[{"id":"${F(2)}","amount":100}]'::jsonb,100)`, /niet gevonden/],
   [`SELECT fin_settle_paid_with_booked_difference('${B(22)}','${F(2)}','${E(3)}')`, /niet gevonden/],
   [`SELECT fin_hold_disputed_receipt('${B(22)}','${F(2)}',100,'x')`, /niet gevonden/],
   [`SELECT fin_link_manual_bank('${B(22)}','${F(2)}','refund')`, /niet gevonden/],
   [`SELECT fin_link_purchase_bank('${B(12)}','${P(2)}','payment')`, /niet gevonden/],
   [`SELECT fin_link_purchase_bank('${B(11)}','${P(2)}','payment')`, /aankoopfactuur/],
   [`SELECT fin_undo_purchase_bank('${B(12)}')`, /niet gevonden/],
   [`SELECT fin_allocate_waiting_bank('${B(2)}','${one}'::jsonb)`, /wachtrekening/],
   [`SELECT fin_import_ponto_receipts('${CO2}',ARRAY['acc:1'])`, /niet gevonden/],
   [`SELECT fin_undo_invoice_bank('${B(2)}')`, /niet gevonden/],
   [`SELECT fin_undo_bank_allocations('${B(2)}')`, /niet gevonden/],
   [`SELECT fin_claim_payment_difference('${F(2)}','${E(2)}')`, /niet gevonden/],
   [`SELECT fin_release_payment_difference('${id(900)}')`, /niet gevonden/],
  ];
  // De interne koppelfunctie is niet rechtstreeks oproepbaar; via de gewone weg wordt een vreemde boeking of verrichting geweigerd.
  await expect(db.query(`SELECT fin_claim_difference_entry('${F(1)}','${E(3)}',0.5,'${B(2)}')`)).rejects.toThrow(/permission denied/);
  await expect(db.query(`SELECT fin_claim_payment_difference('${F(1)}','${E(3)}')`)).rejects.toThrow(/geen betalingsverschil|niet eenduidig/);
  await root(`UPDATE fin_bank_tx SET amount=99.5 WHERE id='${B(1)}'; UPDATE fin_invoices SET status='betaald',paid_amount=100 WHERE id='${F(1)}'; UPDATE invoices SET paid_amount=100 WHERE id='${L(1)}';`);
  const m2 = await mine();
  await expect(db.query(`SELECT fin_settle_paid_with_booked_difference('${B(1)}','${F(1)}','${E(3)}')`)).rejects.toThrow();
  expect(await mine()).toBe(m2); expect(await other()).toBe(o);
  await root(`UPDATE fin_bank_tx SET amount=100 WHERE id='${B(1)}'; UPDATE fin_invoices SET status='open',paid_amount=0 WHERE id='${F(1)}'; UPDATE invoices SET paid_amount=0 WHERE id='${L(1)}';`);
  for (const [q, re] of calls) await expect(db.query(q), q).rejects.toThrow(re);
  expect(await other()).toBe(o); expect(await mine()).toBe(m);
 });

 it('een bankclaim met dezelfde sleutel in het andere bedrijf wordt niet overgenomen of gewist', async () => {
  await root(`INSERT INTO ponto_reconciliations(transaction_key,invoice_id,amount,payment_ref,paid_at,tenant_id) VALUES('finance:${B(1)}','${L(2)}',100,'vreemd','2026-12-12','${OTHER}');`);
  const [o, m] = [await other(), await mine()];
  await expect(db.query(`SELECT fin_reconcile_bank('${B(1)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/al gebruikt/);
  await expect(db.query(`SELECT fin_split_bank_payment('${B(1)}',$1::jsonb)`, [JSON.stringify([{ type: 'finance', id: F(1), amount: 100 }])])).rejects.toThrow(/al gebruikt/);
  expect(await other()).toBe(o); expect(await mine()).toBe(m);
 });

 it('in het andere bedrijf aangemeld werkt dezelfde beheerder alleen daar', async () => {
  const m = await mine();
  await login(db, ADMIN, OTHER);
  await expect(db.query(`SELECT fin_reconcile_bank('${B(1)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/niet gevonden/);
  await db.query(`SELECT fin_reconcile_bank('${B(2)}','${F(2)}','550200','400110',NULL)`);
  await login(db);
  expect(await rows(`SELECT id,paid_amount::float8 p FROM invoices ORDER BY id`)).toEqual([{ id: L(1), p: 0 }, { id: L(2), p: 100 }]);
  expect(await rows(`SELECT sum(debit)::float8 d,sum(credit)::float8 c FROM fin_journal_lines WHERE company_id='${CO2}'`)).toEqual([{ d: 100, c: 100 }]);
  expect(await rows(`SELECT count(*)::int n FROM fin_journal_lines WHERE company_id='${COMPANY}'`)).toEqual([{ n: 0 }]);
  expect(await mine()).toBe(m);
 });
});
