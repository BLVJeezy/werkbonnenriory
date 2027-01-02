import { beforeAll, beforeEach, afterAll, describe, it, expect } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import base from './bank-link-base.sql?raw';
import m286 from '../../drizzle/migrations/0286_bank_link_status_and_booked_differences.sql?raw';
import m287 from '../../drizzle/migrations/0287_bank_reconcile_exact_and_company_scoped.sql?raw';
import m288 from '../../drizzle/migrations/0288_card_receipt_review_and_ponto_selection.sql?raw';
import { setupRebillDb, fixture as rebillFixture, link, apply, login, id, T, OTHER, ADMIN, CREW, COMPANY, OLD } from './historic-rebill-db';

/** Volledig verzonnen gevallen. Geen productiegegevens, geen echte bank. */
let db: PGlite;
const F = (n: number) => id(100 + n), L = (n: number) => id(200 + n), W = (n: number) => id(300 + n), B = (n: number) => id(400 + n), E = (n: number) => id(500 + n);
const root = async (s: string) => { await db.exec('RESET ROLE'); await db.exec(s); await login(db); };
const rows = async <R = Record<string, unknown>>(s: string) => { await db.exec('RESET ROLE'); const r = (await db.query<R>(s)).rows; await login(db); return r; };
const status = async (n: number) => (await db.query<Record<string, string | boolean | null>>(`SELECT total::float8 total, credited::float8 credited, customer_paid::float8 paid, bank_linked::float8 linked, bank_rest::float8 rest, bank_over::float8 "over", cent_diff::float8 cent, uncertain, historic, wb_paid::float8 wb, wb_method, payment_diff::float8 diff, cash_rest::float8 cash FROM fin_bank_link_status('${COMPANY}','${F(n)}')`)).rows[0];
const split = (tx: number, a: { type: string; n: number; amount: number }[]) => db.query(`SELECT fin_split_bank_payment('${B(tx)}',$1::jsonb) r`, [JSON.stringify(a.map((x) => ({ type: x.type, id: F(x.n), amount: x.amount })))]);
const balance = () => rows<{ d: string; c: string; n: number }>(`SELECT sum(debit)::text d, sum(credit)::text c, count(DISTINCT entry_id)::int n FROM fin_journal_lines`);
const acc = async (a: string) => (await rows<{ v: number }>(`SELECT coalesce(sum(debit-credit),0)::float8 v FROM fin_journal_lines WHERE account='${a}'`))[0]!.v;

const inv = (n: number, total: number, o: { status?: string; paid?: number; number?: string; local?: boolean; wb?: { amount: number; method: string; at: string }; dir?: string; type?: string; orig?: number } = {}) => `
 INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,invoice_date,status,paid_amount,counterparty,original_invoice_id) VALUES('${F(n)}','${ADMIN}','${COMPANY}','${T}','${o.dir ?? 'verkoop'}','${o.type ?? 'factuur'}','werkbonnen',${o.local ? `'wb-${L(n)}'` : `'syn-${n}'`},'${o.number ?? `SYN-${n}`}','2026-12-01','${o.status ?? 'betaald'}',${o.paid ?? (o.status === 'open' ? 0 : total)},'Fictieve klant ${n}',${o.orig ? `'${F(o.orig)}'` : 'NULL'});
 INSERT INTO fin_invoice_lines(user_id,company_id,invoice_id,ex_vat,vat,tenant_id) VALUES('${ADMIN}','${COMPANY}','${F(n)}',${total},0,'${T}');
 ${o.local ? `INSERT INTO invoices(id,tenant_id,number,kind,issue_date,due_date,customer,lines,vat_rate,net,vat,total,paid_amount,status,work_order_id) VALUES('${L(n)}','${T}','${o.number ?? `SYN-${n}`}','factuur','2026-12-01','2026-12-31','{"name":"Fictieve klant ${n}"}','[]',0,${total},0,${total},${o.paid ?? total},'verzonden',${o.wb ? `'${W(n)}'` : 'NULL'});` : ''}
 ${o.wb ? `INSERT INTO work_orders(id,paid_amount,paid_method,paid_at,tenant_id) VALUES('${W(n)}',${o.wb.amount},'${o.wb.method}','${o.wb.at}','${T}');` : ''}`;
const bank = (n: number, amount: number, o: { desc?: string; party?: string; date?: string } = {}) => `INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,counterparty,description,bank_account,dedupe_key) VALUES('${B(n)}','${ADMIN}','${COMPANY}','${T}','${o.date ?? '2026-12-12'}',${amount},'${o.party ?? 'Fictieve betaler'}','${o.desc ?? 'Synthetische ontvangst'}','550200','synthetic:${B(n)}');`;
/** Bestaande, werkelijk geboekte bankontvangst: Dr 550200 / Cr 400110, rechtstreeks aan de factuur gekoppeld. */
const legacy = (tx: number, amount: number, refs: string, matched: number) => `${bank(tx, amount)}
 INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref,reference) VALUES('${E(tx)}','${ADMIN}','${COMPANY}','${T}','bank','2026-12-12','bank','${B(tx)}','${refs}');
 INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${COMPANY}','${T}','${E(tx)}','550200',${amount},0),('${ADMIN}','${COMPANY}','${T}','${E(tx)}','400110',0,${amount});
 UPDATE fin_bank_tx SET matched_invoice_id='${F(matched)}',entry_id='${E(tx)}' WHERE id='${B(tx)}';`;
const company = `INSERT INTO companies(id,user_id,name,tenant_id) VALUES('${COMPANY}','${ADMIN}','Fictieve boekhouding','${T}');
 INSERT INTO fin_accounts(user_id,company_id,number,name,tenant_id) VALUES('${ADMIN}','${COMPANY}','550200','Bank','${T}'),('${ADMIN}','${COMPANY}','400110','Klanten','${T}'),('${ADMIN}','${COMPANY}','440110','Leveranciers','${T}'),('${ADMIN}','${COMPANY}','653000','Bankkosten','${T}'),('${ADMIN}','${COMPANY}','653200','Betalingsverschillen','${T}'),('${ADMIN}','${COMPANY}','657000','Bankkosten','${T}'),('${ADMIN}','${COMPANY}','753200','Betalingsverschillen opbrengsten','${T}');`;
const reset = async (sql: string) => { await db.exec(`RESET ROLE; TRUNCATE fin_payment_differences,ponto_reconciliations,sales_rebills,credit_note_allocations,fin_bank_allocations,fin_audit,fin_journal_lines,fin_journal_entries,fin_bank_tx,fin_invoice_lines,fin_invoices,invoices,customers,companies,fin_accounts,work_orders CASCADE; ${company} ${sql}`); await login(db); };

beforeAll(async () => { db = await setupRebillDb(); await db.exec(base); for (const m of [m286, m287, m288]) await db.exec(m); }, 60_000);
afterAll(async () => { if (db) await db.close(); });

describe('betaald op de werkbon is niet afgeletterd met de bank', () => {
 // Factuur 431,84: 184,12 Bancontact op de werkbon (betaald gemarkeerd) + overschrijving 247,72 werkelijk geboekt.
 beforeEach(async () => { await reset(`${inv(1, 431.84, { local: true, wb: { amount: 184.12, method: 'Bancontact', at: '2026-12-10' } })} ${legacy(1, 247.72, 'SYN-1', 1)} ${bank(2, 184.12, { party: 'CCV', desc: 'CCV kaartbetalingen 10/12' })}`); });

 it('klant heeft 431,84 betaald, bank is voor 247,72 gekoppeld, 184,12 blijft af te letteren', async () => {
  expect(await status(1)).toMatchObject({ total: 431.84, paid: 431.84, linked: 247.72, rest: 184.12, over: 0, uncertain: false, historic: false, wb: 184.12, wb_method: 'Bancontact' });
  expect(await acc('400110')).toBe(-247.72);
 });

 it('koppelt uitsluitend de bestaande CCV-ontvangst: Dr 550200 / Cr 400110 184,12, betaald bedrag blijft 431,84', async () => {
  await split(2, [{ type: 'paid', n: 1, amount: 184.12 }]);
  expect(await status(1)).toMatchObject({ paid: 431.84, linked: 431.84, rest: 0, over: 0 });
  expect(await rows(`SELECT paid_amount::float8 p,status FROM fin_invoices WHERE id='${F(1)}'`)).toEqual([{ p: 431.84, status: 'betaald' }]);
  expect(await rows(`SELECT paid_amount::float8 p FROM invoices WHERE id='${L(1)}'`)).toEqual([{ p: 431.84 }]);
  expect(await rows(`SELECT paid_amount::float8 p FROM work_orders`)).toEqual([{ p: 184.12 }]);
  expect(await rows(`SELECT account,debit::float8 d,credit::float8 c FROM fin_journal_lines l JOIN fin_journal_entries e ON e.id=l.entry_id WHERE e.source='bank-part' ORDER BY account`)).toEqual([{ account: '400110', d: 0, c: 184.12 }, { account: '550200', d: 184.12, c: 0 }]);
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c); expect(b[0]!.n).toBe(2);
  expect(await acc('400110')).toBe(-431.84); expect(await acc('550200')).toBe(431.84);
  expect(await rows(`SELECT count(*)::int n FROM fin_bank_tx`)).toEqual([{ n: 2 }]);
  expect(await rows(`SELECT action,detail->>'bedrag' bedrag FROM fin_audit WHERE action='betaalde_factuur_bank_gekoppeld'`)).toEqual([{ action: 'betaalde_factuur_bank_gekoppeld', bedrag: '184.12' }]);
 });

 it('herhalen geeft geen tweede boeking of claim', async () => {
  await split(2, [{ type: 'paid', n: 1, amount: 184.12 }]);
  await expect(split(2, [{ type: 'paid', n: 1, amount: 184.12 }])).rejects.toThrow(/al verwerkt/);
  await root(bank(3, 184.12, { party: 'CCV' }));
  await expect(split(3, [{ type: 'paid', n: 1, amount: 184.12 }])).rejects.toThrow(/overschrijdt het nog niet afgeletterde deel/);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(3)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/heeft al een betaling/);
  expect((await balance())[0]!.n).toBe(2);
  expect(await rows(`SELECT count(*)::int n FROM fin_bank_allocations`)).toEqual([{ n: 1 }]);
  expect(await rows(`SELECT count(*)::int n FROM ponto_reconciliations`)).toEqual([{ n: 1 }]);
 });

 it('ook de rechtstreekse koppeling boekt alleen het werkelijke restsaldo, één keer', async () => {
  await db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`);
  expect(await status(1)).toMatchObject({ paid: 431.84, linked: 431.84, rest: 0 });
  expect(await rows(`SELECT paid_amount::float8 p FROM fin_invoices WHERE id='${F(1)}'`)).toEqual([{ p: 431.84 }]);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/al gekoppeld/);
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c); expect(b[0]!.n).toBe(2);
 });

 it('een te groot bedrag wordt geweigerd; het volledige factuurbedrag kan niet opnieuw', async () => {
  await root(bank(3, 431.84));
  await expect(split(2, [{ type: 'paid', n: 1, amount: 184.13 }])).rejects.toThrow(/nog 184.12 af te letteren/);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(3)}','${F(1)}','550200','400110',NULL)`)).rejects.toThrow(/verschilt/);
  expect(await status(1)).toMatchObject({ linked: 247.72, rest: 184.12 });
 });

 it('ongedaan maken herstelt de bank-rest zonder het betaalde bedrag te wijzigen', async () => {
  await split(2, [{ type: 'paid', n: 1, amount: 184.12 }]);
  await db.query(`SELECT fin_undo_bank_allocations('${B(2)}')`);
  expect(await status(1)).toMatchObject({ paid: 431.84, linked: 247.72, rest: 184.12 });
  expect(await rows(`SELECT paid_amount::float8 p FROM fin_invoices WHERE id='${F(1)}'`)).toEqual([{ p: 431.84 }]);
  expect((await balance())[0]!.n).toBe(1);
 });

 it('rechtstreekse koppeling ongedaan maken: klant blijft betaald, ontvangst kan opnieuw; gewone bankbetaling gaat zoals voorheen terug open', async () => {
  await db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`);
  await db.query(`SELECT fin_undo_invoice_bank('${B(2)}')`);
  expect(await status(1)).toMatchObject({ paid: 431.84, linked: 247.72, rest: 184.12 });
  expect(await rows(`SELECT paid_amount::float8 p,status FROM fin_invoices WHERE id='${F(1)}'`)).toEqual([{ p: 431.84, status: 'betaald' }]);
  expect(await rows(`SELECT paid_amount::float8 p FROM invoices WHERE id='${L(1)}'`)).toEqual([{ p: 431.84 }]);
  expect((await balance())[0]!.n).toBe(1);
  await db.query(`SELECT fin_settle_paid_invoice('${B(2)}','${F(1)}','550200','400110',NULL)`);
  expect(await status(1)).toMatchObject({ linked: 431.84, rest: 0 });
  await db.query(`SELECT fin_undo_invoice_bank('${B(1)}')`);
  expect(await rows(`SELECT paid_amount::float8 p,status FROM fin_invoices WHERE id='${F(1)}'`)).toEqual([{ p: 184.12, status: 'open' }]);
 });

 it('andere omgeving en niet-beheerder krijgen niets te zien en kunnen niets koppelen', async () => {
  await login(db, ADMIN, OTHER);
  expect((await db.query(`SELECT * FROM fin_bank_link_status('${COMPANY}')`)).rows).toHaveLength(0);
  await expect(split(2, [{ type: 'paid', n: 1, amount: 184.12 }])).rejects.toThrow(/niet gevonden/);
  await expect(db.query(`SELECT fin_settle_paid_gross('${B(2)}','[{"id":"${F(1)}","amount":184.12}]'::jsonb,184.12)`)).rejects.toThrow(/niet gevonden/);
  await login(db, CREW);
  await expect(split(2, [{ type: 'paid', n: 1, amount: 184.12 }])).rejects.toThrow(/beheerder/);
  await expect(db.query(`SELECT fin_settle_paid_gross('${B(2)}','[{"id":"${F(1)}","amount":184.12}]'::jsonb,184.12)`)).rejects.toThrow(/beheerder/);
  await login(db);
  expect(await status(1)).toMatchObject({ linked: 247.72, rest: 184.12 });
 });
});

describe('bank gekoppeld wordt afgeleid uit werkelijke boekingen', () => {
 it('gewone onbetaalde factuur: bankbetaling verhoogt betaald en is meteen afgeletterd', async () => {
  await reset(`${inv(2, 100, { status: 'open' })} ${bank(1, 100)}`);
  expect(await status(2)).toMatchObject({ paid: 0, linked: 0, rest: 0 });
  await split(1, [{ type: 'finance', n: 2, amount: 100 }]);
  expect(await status(2)).toMatchObject({ paid: 100, linked: 100, rest: 0 });
  expect(await rows(`SELECT paid_amount::float8 p,status FROM fin_invoices`)).toEqual([{ p: 100, status: 'betaald' }]);
 });

 it('gedeeltelijk betaalde factuur: rest blijft open, niets extra af te letteren, betaald-tak geweigerd', async () => {
  await reset(`${inv(3, 300, { status: 'open' })} ${bank(1, 100)} ${bank(2, 50)}`);
  await split(1, [{ type: 'finance', n: 3, amount: 100 }]);
  expect(await status(3)).toMatchObject({ total: 300, paid: 100, linked: 100, rest: 0 });
  await expect(split(2, [{ type: 'paid', n: 3, amount: 50 }])).rejects.toThrow(/betaald gemarkeerde factuur/);
 });

 it('werkbonbetaling op een nog open factuur telt als klant betaald, niet als bank', async () => {
  await reset(inv(4, 431.84, { status: 'open', paid: 184.12, local: true, wb: { amount: 184.12, method: 'Bancontact', at: '2026-12-10' } }));
  expect(await status(4)).toMatchObject({ paid: 184.12, linked: 0, rest: 184.12 });
 });

 it('gemengd: rechtstreekse koppeling 200 + verdeling 100 op factuur 500 laat exact 200 over', async () => {
  await reset(`${inv(5, 500)} ${legacy(1, 200, 'SYN-5', 5)} ${bank(2, 150)} ${bank(3, 250)} ${bank(4, 200)}`);
  await split(2, [{ type: 'paid', n: 5, amount: 100 }]);
  expect(await status(5)).toMatchObject({ linked: 300, rest: 200 });
  expect(await rows(`SELECT entry_id FROM fin_bank_tx WHERE id='${B(2)}'`)).toEqual([{ entry_id: null }]);
  await expect(split(3, [{ type: 'paid', n: 5, amount: 250 }])).rejects.toThrow(/nog 200.00 af te letteren/);
  await split(4, [{ type: 'paid', n: 5, amount: 200 }]);
  expect(await status(5)).toMatchObject({ paid: 500, linked: 500, rest: 0 });
  expect(await acc('400110')).toBe(-500);
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c);
 });

 it('dezelfde verrichting telt één keer, ook als ze verdeeld én rechtstreeks gemerkt is', async () => {
  await reset(`${inv(6, 300)} ${bank(1, 300)}`);
  await split(1, [{ type: 'paid', n: 6, amount: 300 }]);
  await root(`UPDATE fin_bank_tx SET matched_invoice_id='${F(6)}' WHERE id='${B(1)}'; UPDATE fin_journal_entries SET reference='SYN-6'`);
  expect(await status(6)).toMatchObject({ linked: 300, rest: 0, over: 0 });
 });

 it('creditnota: alleen het saldo na verrekening is nog af te letteren', async () => {
  await reset(`${inv(7, 300)} ${inv(8, -100, { type: 'creditnota', orig: 7, status: 'betaald', paid: 0 })} ${bank(1, 250)} ${bank(2, 200)}`);
  expect(await status(7)).toMatchObject({ credited: 100, paid: 200, linked: 0, rest: 200 });
  await expect(split(1, [{ type: 'paid', n: 7, amount: 250 }])).rejects.toThrow(/overschrijdt/);
  await split(2, [{ type: 'paid', n: 7, amount: 200 }]);
  expect(await status(7)).toMatchObject({ linked: 200, rest: 0 });
 });

 it('betaald-vlag, bankreferentie of factuurnummer alleen is geen bankkoppeling', async () => {
  await reset(`${inv(9, 120)} UPDATE fin_invoices SET bank_ref='werkbonnen:placeholder'; INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,reference) VALUES('${E(9)}','${ADMIN}','${COMPANY}','${T}','verkoop','2026-12-01','werkbonnen','SYN-9'); INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${COMPANY}','${T}','${E(9)}','400110',120,0),('${ADMIN}','${COMPANY}','${T}','${E(9)}','700000',0,120);`);
  expect(await status(9)).toMatchObject({ paid: 120, linked: 0, rest: 120 });
 });

 it('teveel gekoppeld wordt gemeld en nooit fictief gesloten of verder gekoppeld', async () => {
  await reset(`${inv(10, 100)} ${legacy(1, 120, 'SYN-10', 10)} ${bank(2, 20)}`);
  expect(await status(10)).toMatchObject({ linked: 120, rest: 0, over: 20 });
  await expect(split(2, [{ type: 'paid', n: 10, amount: 20 }])).rejects.toThrow(/overschrijdt/);
 });

 it('één cent te weinig op de bank blijft openstaan: geen stille tolerantie', async () => {
  await reset(`${inv(11, 100)} ${legacy(1, 99.99, 'SYN-11', 11)}`);
  expect(await status(11)).toMatchObject({ linked: 99.99, rest: 0.01, cent: 0, diff: 0 });
 });

 it('één oude boeking voor twee facturen die niet sluit: niet eenduidig, dus niets extra koppelen', async () => {
  await reset(`${inv(12, 100)} ${inv(13, 200)} ${legacy(1, 250, 'SYN-12, SYN-13', 12)} ${bank(2, 50)}`);
  expect(await status(13)).toMatchObject({ uncertain: true, rest: 0 });
  await expect(split(2, [{ type: 'paid', n: 13, amount: 50 }])).rejects.toThrow(/niet eenduidig/);
  await reset(`${inv(12, 100)} ${inv(13, 200)} ${legacy(1, 300, 'SYN-12, SYN-13', 12)}`);
  expect(await status(12)).toMatchObject({ uncertain: false, linked: 100, rest: 0 });
  expect(await status(13)).toMatchObject({ uncertain: false, linked: 200, rest: 0 });
 });
});

describe('kaartuitbetaling met commissie', () => {
 const payout = (n: number, net: number, gross: number, comm: string) => bank(n, net, { party: 'Europabank', desc: `EUROPABANK BRUTO: ${gross.toFixed(2).replace('.', ',')} - COMM ${comm}` });
 const wb = (amount: number) => ({ local: true, wb: { amount, method: 'Bancontact', at: '2026-12-10' } });

 it('één ontvangst netto 620,80 voor werkbonnen 329,67 + 294,97: bruto 624,64, commissie 3,84 op 653000', async () => {
  await reset(`${inv(20, 329.67, wb(329.67))} ${inv(21, 294.97, wb(294.97))} ${payout(1, 620.8, 624.64, '3,84')}`);
  await db.query(`SELECT fin_settle_paid_invoices('${B(1)}',ARRAY['${F(20)}','${F(21)}']::uuid[],'550200','400110',624.64)`);
  expect(await status(20)).toMatchObject({ paid: 329.67, linked: 329.67, rest: 0, uncertain: false });
  expect(await status(21)).toMatchObject({ paid: 294.97, linked: 294.97, rest: 0, uncertain: false });
  expect(await acc('550200')).toBe(620.8); expect(await acc('653000')).toBe(3.84); expect(await acc('400110')).toBe(-624.64);
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c); expect(b[0]!.n).toBe(1);
  expect(await rows(`SELECT sum(paid_amount)::float8 p FROM fin_invoices`)).toEqual([{ p: 624.64 }]);
  await root(payout(2, 620.8, 624.64, '3,84'));
  await expect(db.query(`SELECT fin_settle_paid_invoices('${B(2)}',ARRAY['${F(20)}','${F(21)}']::uuid[],'550200','400110',624.64)`)).rejects.toThrow(/heeft al een betaling/);
 });

 it('ook wanneer een deel van een factuur al eerder via de bank gekoppeld is: alleen de rest, bruto gevalideerd', async () => {
  await reset(`${inv(20, 329.67, wb(229.67))} ${inv(21, 294.97, wb(294.97))} ${legacy(9, 100, 'SYN-20', 20)} ${payout(1, 520.8, 524.64, '3,84')}`);
  const gross = (tx: number, a: [number, number][], g: number) => db.query(`SELECT fin_settle_paid_gross('${B(tx)}',$1::jsonb,${g}) r`, [JSON.stringify(a.map(([n, amount]) => ({ id: F(n), amount })))]);
  await expect(gross(1, [[20, 329.67], [21, 294.97]], 624.64)).rejects.toThrow();
  await expect(gross(1, [[20, 229.67], [21, 294.97]], 530)).rejects.toThrow(/niet in de mededeling/);
  await expect(gross(1, [[20, 229.67], [21, 290]], 524.64)).rejects.toThrow(/exact het bruto bedrag/);
  await expect(gross(1, [[20, 229.67], [20, 294.97]], 524.64)).rejects.toThrow(/één keer/);
  expect(await rows(`SELECT count(*)::int n FROM fin_bank_allocations`)).toEqual([{ n: 0 }]);
  expect(await rows(`SELECT count(*)::int n FROM ponto_reconciliations`)).toEqual([{ n: 0 }]);
  await gross(1, [[20, 229.67], [21, 294.97]], 524.64);
  expect(await status(20)).toMatchObject({ paid: 329.67, linked: 329.67, rest: 0 });
  expect(await status(21)).toMatchObject({ linked: 294.97, rest: 0 });
  expect(await acc('653000')).toBe(3.84); expect(await acc('400110')).toBe(-624.64); expect(await acc('550200')).toBe(620.8);
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c);
  await expect(gross(1, [[20, 229.67], [21, 294.97]], 524.64)).rejects.toThrow(/al verwerkt/);
  expect(await rows(`SELECT sum(paid_amount)::float8 p FROM fin_invoices`)).toEqual([{ p: 624.64 }]);
 });
});

describe('historische herfacturatie blijft afgeschermd', () => {
 it('een herfactureerde factuur wordt nooit opnieuw voor bankkoppeling aangeboden', async () => {
  await rebillFixture(db); await link(db); await apply(db);
  await root(`INSERT INTO fin_accounts(user_id,company_id,number,name,tenant_id) VALUES('${ADMIN}','${COMPANY}','550200','Bank','${T}'),('${ADMIN}','${COMPANY}','400110','Klanten','${T}'); ${bank(1, 279.82)}`);
  const s = (await db.query<{ historic: boolean; rest: number }>(`SELECT historic, bank_rest::float8 rest FROM fin_bank_link_status('${COMPANY}','${OLD}')`)).rows[0];
  expect(s).toEqual({ historic: true, rest: 0 });
  const before = await rows('SELECT * FROM fin_journal_lines ORDER BY id');
  await expect(db.query(`SELECT fin_split_bank_payment('${B(1)}','[{"type":"paid","id":"${OLD}","amount":279.82}]'::jsonb)`)).rejects.toThrow(/historische herfacturatie/);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${OLD}','550200','400110',NULL)`)).rejects.toThrow(/historische herfacturatie/);
  expect(await rows('SELECT * FROM fin_journal_lines ORDER BY id')).toEqual(before);
 });
});

/** Handmatige diverse boeking zoals ze al bestaat: Dr 653200 / Cr 400110, zonder referentie. */
const manual = (n: number, amount: number, o: { debit?: string; source?: string; tenant?: string } = {}) => `
 INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,description) VALUES('${E(n)}','${ADMIN}','${COMPANY}','${o.tenant ?? T}','divers','2026-12-15','${o.source ?? 'handmatig'}','Betalingsverschil Fictieve klant – factuur SYN-30 – CCV 12/12 (€371,46 tegenover €371,66)');
 INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${COMPANY}','${o.tenant ?? T}','${E(n)}','${o.debit ?? '653200'}',${amount},0),('${ADMIN}','${COMPANY}','${o.tenant ?? T}','${E(n)}','400110',0,${amount});`;
const withBooked = (tx: number, n: number, entry: number) => db.query(`SELECT fin_settle_paid_with_booked_difference('${B(tx)}','${F(n)}','${E(entry)}')`);
const lines = (where = '') => rows<{ account: string; d: number; c: number }>(`SELECT l.account,l.debit::float8 d,l.credit::float8 c FROM fin_journal_lines l JOIN fin_journal_entries e ON e.id=l.entry_id ${where} ORDER BY l.account`);
const paidOf = async (n: number) => (await rows<{ p: number; status: string }>(`SELECT paid_amount::float8 p,status FROM fin_invoices WHERE id='${F(n)}'`))[0];
const ccv = (n: number, amount: number) => bank(n, amount, { party: 'CCV', desc: 'CCV kaartbetalingen 12/12' });
const wbCard = (amount: number) => ({ local: true, wb: { amount, method: 'Bancontact', at: '2026-12-10' } });

describe('betalingsverschil: nooit nieuw, alleen wat al geboekt is', () => {
 // Factuur 371,66 betaald geregistreerd op de werkbon; werkelijke CCV-ontvangst 371,46, geen bewijs van commissie.
 beforeEach(async () => { await reset(`${inv(30, 371.66, wbCard(371.66))} ${ccv(1, 371.46)}`); });

 it('zonder keuze wordt niets gesloten: ook 20 cent blijft af te letteren en is geen commissie', async () => {
  expect(await status(30)).toMatchObject({ paid: 371.66, linked: 0, rest: 371.66, diff: 0 });
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${F(30)}','550200','400110',NULL)`)).rejects.toThrow(/uitdrukkelijk als betalingsverschil/);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${F(30)}','550200','400110',371.66)`)).rejects.toThrow(/geen commissie/);
  await expect(db.query(`SELECT fin_settle_paid_invoices('${B(1)}',ARRAY['${F(30)}']::uuid[],'550200','400110',371.66)`)).rejects.toThrow(/geen commissie/);
  await expect(db.query(`SELECT fin_settle_paid_gross('${B(1)}','[{"id":"${F(30)}","amount":371.66}]'::jsonb,371.66)`)).rejects.toThrow(/niet in de mededeling/);
  expect(await lines()).toEqual([]);
 });

 it('bestaande handmatige boeking van 0,20: alleen de bankontvangst wordt geboekt, geen tweede kost', async () => {
  await root(manual(1, 0.2));
  expect(await rows(`SELECT entry_id,amount::float8 a,account FROM fin_payment_difference_candidates('${COMPANY}')`)).toEqual([{ entry_id: E(1), a: 0.2, account: '653200' }]);
  await withBooked(1, 30, 1);
  expect(await lines(`WHERE e.source='bank-part'`)).toEqual([{ account: '400110', d: 0, c: 371.46 }, { account: '550200', d: 371.46, c: 0 }]);
  expect(await acc('653200')).toBe(0.2); expect(await acc('400110')).toBe(-371.66); expect(await acc('550200')).toBe(371.46);
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c); expect(b[0]!.n).toBe(2);
  expect(await status(30)).toMatchObject({ paid: 371.66, linked: 371.46, diff: 0.2, rest: 0 });
  expect(await paidOf(30)).toEqual({ p: 371.66, status: 'betaald' });
  expect(await rows(`SELECT amount::float8 a,entry_id,account FROM fin_payment_differences`)).toEqual([{ a: 0.2, entry_id: E(1), account: '653200' }]);
  expect(await rows(`SELECT count(*)::int n FROM fin_payment_difference_candidates('${COMPANY}')`)).toEqual([{ n: 0 }]);
 });

 it('er bestaat geen functie of instelling om een nieuw verschil af te boeken', async () => {
  expect(await rows(`SELECT proname FROM pg_proc WHERE proname ~ '^fin_(book|set)_.*difference'`)).toEqual([]);
  expect(await rows(`SELECT column_name FROM information_schema.columns WHERE table_name='companies' AND column_name ~ 'difference'`)).toEqual([]);
 });

 it('twee rekeningen met betalingsverschil in de naam: de boeking zelf bepaalt de rekening', async () => {
  await root(`INSERT INTO fin_accounts(user_id,company_id,number,name,tenant_id) VALUES('${ADMIN}','${COMPANY}','656200','Regularisatie betalingsverschillen','${T}'); ${manual(1, 0.2)}`);
  await withBooked(1, 30, 1);
  expect(await status(30)).toMatchObject({ linked: 371.46, diff: 0.2, rest: 0 });
  expect(await acc('656200')).toBe(0);
 });

 it('bestaande boeking: één keer te gebruiken, juiste vorm en bedrag, eigen omgeving', async () => {
  await root(`${manual(1, 0.2)} ${manual(2, 0.2, { debit: '653000' })} ${manual(3, 0.2, { source: 'bank' })} ${manual(4, 0.3)} ${inv(31, 50, wbCard(50))} ${ccv(2, 49.8)}`);
  await expect(withBooked(1, 30, 2)).rejects.toThrow(/geen betalingsverschil/);
  await expect(withBooked(1, 30, 3)).rejects.toThrow(/handmatige diverse boeking/);
  await expect(withBooked(1, 30, 4)).rejects.toThrow(/geen betalingsverschil/);
  await withBooked(1, 30, 1);
  await expect(withBooked(2, 31, 1)).rejects.toThrow(/al als betalingsverschil/);
  await expect(db.query(`SELECT fin_claim_payment_difference('${F(31)}','${E(1)}')`)).rejects.toThrow(/al als betalingsverschil/);
  expect(await status(31)).toMatchObject({ linked: 0, diff: 0, rest: 50 });
  expect((await balance())[0]!.n).toBe(5);
  await login(db, CREW);
  await expect(db.query(`SELECT fin_claim_payment_difference('${F(31)}','${E(4)}')`)).rejects.toThrow(/beheerder/);
  await expect(withBooked(2, 31, 1)).rejects.toThrow(/beheerder/);
  await login(db, ADMIN, OTHER);
  await expect(withBooked(2, 31, 1)).rejects.toThrow(/niet gevonden/);
  await login(db);
 });

 it('bankkoppeling ongedaan maken laat de bestaande handmatige correctie staan; apart loskoppelen wist ze evenmin', async () => {
  await root(manual(1, 0.2));
  await withBooked(1, 30, 1);
  await db.query(`SELECT fin_undo_bank_allocations('${B(1)}')`);
  expect(await lines()).toEqual([{ account: '400110', d: 0, c: 0.2 }, { account: '653200', d: 0.2, c: 0 }]);
  expect(await status(30)).toMatchObject({ paid: 371.66, linked: 0, diff: 0.2, rest: 371.46 });
  // De ontvangst kan nu exact gekoppeld worden, zonder tweede verschil.
  await db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${F(30)}','550200','400110',NULL)`);
  expect(await status(30)).toMatchObject({ linked: 371.46, diff: 0.2, rest: 0 });
  expect(await acc('653200')).toBe(0.2);
  const id = (await rows<{ id: string }>(`SELECT id FROM fin_payment_differences`))[0]!.id;
  await db.query(`SELECT fin_release_payment_difference('${id}')`);
  expect(await status(30)).toMatchObject({ linked: 371.46, diff: 0, rest: 0.2 });
  expect(await rows(`SELECT count(*)::int n FROM fin_journal_entries WHERE id='${E(1)}'`)).toEqual([{ n: 1 }]);
  expect(await paidOf(30)).toEqual({ p: 371.66, status: 'betaald' });
 });

 it('eerst de bestaande boeking kiezen, daarna de ontvangst exact koppelen; herhalen verandert niets', async () => {
  await root(manual(1, 0.2));
  const a = (await db.query<{ r: string }>(`SELECT fin_claim_payment_difference('${F(30)}','${E(1)}') r`)).rows[0]!.r;
  const b2 = (await db.query<{ r: string }>(`SELECT fin_claim_payment_difference('${F(30)}','${E(1)}') r`)).rows[0]!.r;
  expect(b2).toBe(a);
  expect(await status(30)).toMatchObject({ diff: 0.2, rest: 371.46 });
  await db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${F(30)}','550200','400110',NULL)`);
  expect(await status(30)).toMatchObject({ linked: 371.46, rest: 0 });
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c); expect(b[0]!.n).toBe(2);
 });

});

describe('kaartcommissie met bewijs blijft 653000', () => {
 it('Europabank bruto 174,90, commissie 0,15, netto 174,75: commissie op 653000, niets op 653200', async () => {
  await reset(`${inv(50, 174.9, wbCard(174.9))} ${bank(1, 174.75, { party: 'Europabank', desc: 'EUROPABANK BRUTO: 174,90 - COMM 0,15' })}`);
  await db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${F(50)}','550200','400110',174.90)`);
  expect(await acc('653000')).toBe(0.15); expect(await acc('653200')).toBe(0); expect(await acc('550200')).toBe(174.75); expect(await acc('400110')).toBe(-174.9);
  expect(await status(50)).toMatchObject({ paid: 174.9, linked: 174.9, rest: 0, diff: 0 });
 });
});

describe('cash is geen bankrest', () => {
 it('cash op de werkbon verwacht geen bankontvangst; alleen een echte storting wordt apart gekoppeld', async () => {
  await reset(`${inv(60, 184.12, { local: true, wb: { amount: 184.12, method: 'cash', at: '2026-12-10' } })} ${bank(1, 184.12, { party: 'Storting' })}`);
  expect(await status(60)).toMatchObject({ paid: 184.12, linked: 0, rest: 0, cash: 184.12 });
  await expect(split(1, [{ type: 'paid', n: 60, amount: 184.12 }])).rejects.toThrow(/overschrijdt/);
  await expect(db.query(`SELECT fin_settle_paid_invoice('${B(1)}','${F(60)}','550200','400110',NULL)`)).rejects.toThrow(/heeft al een betaling/);
  await split(1, [{ type: 'paid_cash', n: 60, amount: 184.12 }]);
  expect(await status(60)).toMatchObject({ paid: 184.12, linked: 184.12, rest: 0, cash: 0 });
  expect(await paidOf(60)).toEqual({ p: 184.12, status: 'betaald' });
  await db.query(`SELECT fin_undo_bank_allocations('${B(1)}')`);
  expect(await status(60)).toMatchObject({ linked: 0, rest: 0, cash: 184.12 });
  expect(await paidOf(60)).toEqual({ p: 184.12, status: 'betaald' });
 });

 it('deels cash, deels kaart: alleen het kaartdeel is bankrest, ook nadat de storting gekoppeld is', async () => {
  await reset(`${inv(61, 184.12, { local: true, wb: { amount: 100, method: 'cash', at: '2026-12-10' } })} INSERT INTO work_orders(id,paid_amount,paid_method,paid_at,tenant_id) VALUES('${W(99)}',84.12,'Bancontact','2026-12-10','${T}'); UPDATE invoices SET extra_work_order_ids=ARRAY['${W(99)}']::uuid[]; ${bank(1, 100, { party: 'Storting' })} ${ccv(2, 84.12)}`);
  expect(await status(61)).toMatchObject({ rest: 84.12, cash: 100 });
  await expect(split(1, [{ type: 'paid_cash', n: 61, amount: 100.01 }])).rejects.toThrow(/nog niet gestorte cash/);
  await split(1, [{ type: 'paid_cash', n: 61, amount: 100 }]);
  expect(await status(61)).toMatchObject({ linked: 100, rest: 84.12, cash: 0 });
  await split(2, [{ type: 'paid', n: 61, amount: 84.12 }]);
  expect(await status(61)).toMatchObject({ linked: 184.12, rest: 0, cash: 0 });
  const b = await balance(); expect(b[0]!.d).toBe(b[0]!.c);
 });
});

describe('ongedaan maken van oudere en gemengde koppelingen', () => {
 const claim = (tx: number, invoice: string | null) => `INSERT INTO ponto_reconciliations(transaction_key,invoice_id,amount,payment_ref,paid_at,tenant_id) VALUES('finance:${B(tx)}',${invoice ? `'${invoice}'` : 'NULL'},184.12,'oud','2026-12-12','${T}');`;
 const riory = `UPDATE companies SET name='Riory BV';`;

 it('oude koppeling van een al betaalde factuur (sluitend bewezen): klant blijft betaald, geen heropening', async () => {
  await reset(`${riory} ${inv(70, 184.12, wbCard(184.12))} ${legacy(1, 184.12, 'SYN-70', 70)} ${claim(1, null)}`);
  await db.query(`SELECT fin_undo_invoice_bank('${B(1)}')`);
  expect(await paidOf(70)).toEqual({ p: 184.12, status: 'betaald' });
  expect(await rows(`SELECT paid_amount::float8 p FROM invoices`)).toEqual([{ p: 184.12 }]);
  expect(await status(70)).toMatchObject({ paid: 184.12, linked: 0, rest: 184.12 });
  expect(await rows(`SELECT detail->>'ouder_bewijs' b FROM fin_audit WHERE action='koppeling_ongedaan'`)).toEqual([{ b: 'true' }]);
  expect(await lines()).toEqual([]);
 });

 it('oude gewone aflettering (claim verwijst naar de factuur) gaat zoals voorheen terug open', async () => {
  await reset(`${riory} ${inv(71, 184.12, { local: true })} ${legacy(1, 184.12, 'SYN-71', 71)} ${claim(1, L(71))}`);
  await db.query(`SELECT fin_undo_invoice_bank('${B(1)}')`);
  expect(await paidOf(71)).toEqual({ p: 0, status: 'open' });
 });

 it('zonder werkbonbetaling of met een latere werkbonbetaling is er geen bewijs: gewone terugdraai', async () => {
  await reset(`${riory} ${inv(72, 184.12, { local: true })} ${legacy(1, 184.12, 'SYN-72', 72)} ${claim(1, null)}`);
  await db.query(`SELECT fin_undo_invoice_bank('${B(1)}')`);
  expect(await paidOf(72)).toEqual({ p: 0, status: 'open' });
  await reset(`${riory} ${inv(73, 184.12, { local: true, wb: { amount: 184.12, method: 'Bancontact', at: '2026-12-20' } })} ${legacy(1, 184.12, 'SYN-73', 73)} ${claim(1, null)}`);
  await db.query(`SELECT fin_undo_invoice_bank('${B(1)}')`);
  expect(await paidOf(73)).toEqual({ p: 0, status: 'open' });
 });

 it('één ontvangst voor een al betaalde én een nog open factuur: boeken en terugdraaien raken alleen wat hoort', async () => {
  await reset(`${inv(74, 184.12, wbCard(184.12))} ${inv(75, 115.88, { status: 'open' })} ${bank(1, 300)}`);
  await split(1, [{ type: 'paid', n: 74, amount: 184.12 }, { type: 'finance', n: 75, amount: 115.88 }]);
  expect(await paidOf(74)).toEqual({ p: 184.12, status: 'betaald' });
  expect(await paidOf(75)).toEqual({ p: 115.88, status: 'betaald' });
  expect(await status(74)).toMatchObject({ linked: 184.12, rest: 0 }); expect(await status(75)).toMatchObject({ linked: 115.88, rest: 0 });
  expect(await lines()).toEqual([{ account: '400110', d: 0, c: 300 }, { account: '550200', d: 300, c: 0 }]);
  await db.query(`SELECT fin_undo_bank_allocations('${B(1)}')`);
  expect(await paidOf(74)).toEqual({ p: 184.12, status: 'betaald' });
  expect(await paidOf(75)).toEqual({ p: 0, status: 'open' });
  expect(await status(74)).toMatchObject({ paid: 184.12, linked: 0, rest: 184.12 });
  expect(await lines()).toEqual([]);
 });

 it('meerdere al betaalde facturen rechtstreeks gekoppeld: terugdraaien verlaagt geen betaald bedrag', async () => {
  await reset(`${inv(76, 100, wbCard(100))} ${inv(77, 50, wbCard(50))} ${bank(1, 150)}`);
  await db.query(`SELECT fin_settle_paid_invoices('${B(1)}',ARRAY['${F(76)}','${F(77)}']::uuid[],'550200','400110',NULL)`);
  await db.query(`SELECT fin_undo_invoice_bank('${B(1)}')`);
  expect(await paidOf(76)).toEqual({ p: 100, status: 'betaald' }); expect(await paidOf(77)).toEqual({ p: 50, status: 'betaald' });
 });
});

describe('gewone open factuur: exact afletteren, een restbedrag blijft open', () => {
 const openOf = async (n: number) => (await rows<{ p: number; status: string }>(`SELECT paid_amount::float8 p,status FROM fin_invoices WHERE id='${F(n)}'`))[0];
 const one = (tx: number, n: number, gross: number | null = null) => db.query(`SELECT fin_reconcile_bank('${B(tx)}','${F(n)}','550200','400110',${gross ?? 'NULL'})`);
 const many = (tx: number, ns: number[], gross: number | null = null) => db.query(`SELECT fin_reconcile_bank_multi('${B(tx)}',ARRAY[${ns.map((n) => `'${F(n)}'`).join(',')}]::uuid[],'550200','400110',${gross ?? 'NULL'})`);

 it('één ontvangst voor twee open facturen moet op de cent sluiten: niets gaat stil naar de bankkosten', async () => {
  await reset(`${inv(63, 60, { status: 'open', paid: 0 })} ${inv(64, 40, { status: 'open', paid: 0 })} ${bank(1, 99.99)} ${bank(2, 100.01)} ${bank(3, 100)}`);
  await expect(many(1, [63, 64])).rejects.toThrow(/dekt de gekozen facturen/);
  await expect(many(2, [63, 64])).rejects.toThrow(/hoger dan het openstaande saldo/);
  expect(await rows(`SELECT count(*)::int n FROM fin_journal_lines`)).toEqual([{ n: 0 }]);
  await many(3, [63, 64]);
  expect(await openOf(63)).toEqual({ p: 60, status: 'betaald' }); expect(await openOf(64)).toEqual({ p: 40, status: 'betaald' });
  expect(await acc('653000')).toBe(0); expect(await acc('550200')).toBe(100); expect(await acc('400110')).toBe(-100);
  await expect(many(3, [63, 64])).rejects.toThrow(/al gekoppeld/);
 });

 it('één open factuur met één cent te weinig via de meervoudige weg: gedeeltelijk, de cent blijft open', async () => {
  await reset(`${inv(65, 100, { status: 'open', paid: 0 })} ${bank(1, 99.99)}`);
  await many(1, [65]);
  expect(await openOf(65)).toEqual({ p: 99.99, status: 'open' });
  expect(await acc('653000')).toBe(0);
 });

 it('bruto boven het open saldo wordt niet stil bijgestuurd via de commissie', async () => {
  await reset(`${inv(66, 100, { status: 'open', paid: 0 })} ${bank(1, 99.5, { party: 'Europabank', desc: 'BRUTO 100,03 COMM 0,53' })}`);
  await expect(one(1, 66, 100.03)).rejects.toThrow(/hoger dan het openstaande saldo/);
  expect(await rows(`SELECT count(*)::int n FROM fin_journal_lines`)).toEqual([{ n: 0 }]);
  await root(`UPDATE fin_bank_tx SET amount=99.47,description='BRUTO 100,00 COMM 0,53' WHERE id='${B(1)}'`);
  await one(1, 66, 100);
  expect(await acc('653000')).toBe(0.53); expect(await openOf(66)).toEqual({ p: 100, status: 'betaald' });
 });
});
