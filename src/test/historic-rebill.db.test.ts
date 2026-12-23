import { beforeAll,beforeEach,afterAll,describe,it,expect } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { setupRebillDb,fixture,login,link,apply,id,T,OTHER,CREW,ADMIN,COMPANY,OLD,CN,NEW,CURRENT,BANK,ENTRY } from './historic-rebill-db';
let db:PGlite;
beforeAll(async()=>{db=await setupRebillDb();});beforeEach(async()=>{await fixture(db);});afterAll(async()=>{if(db) await db.close();});
const sql=async(s:string)=>{await db.exec('RESET ROLE');await db.exec(s);await login(db);};
const rows=async(s:string)=>{await db.exec('RESET ROLE');const r=(await db.query(s)).rows;await login(db);return r;};
describe('historische herfacturatie — echte bestaande ontvangst, geen bankpost',()=>{
 it('279,82 oude factuur en CN dicht; 296,61 betaald; 41,98 op 647,02 = 605,04; herhaling idem',async()=>{
  const before=await rows('SELECT * FROM fin_journal_lines ORDER BY id');await link(db);
  expect(await apply(db)).toMatchObject({repeated:false,bankAmount:338.59,credited:279.82,replacementPaid:296.61,surplus:41.98,surplusOpen:605.04});
  expect(await apply(db)).toMatchObject({repeated:true});
  expect(await rows('SELECT * FROM fin_journal_lines ORDER BY id')).toEqual(before);
  expect(await rows('SELECT count(*) n FROM fin_journal_entries')).toEqual([{n:1}]);
  expect(await rows('SELECT number,paid_amount,total FROM invoices ORDER BY number')).toEqual([
   {number:'SYN-CN-456',paid_amount:'-279.82',total:'-279.82'},{number:'SYN-CURRENT-321',paid_amount:'41.98',total:'647.02'},{number:'SYN-NEW-789',paid_amount:'296.61',total:'296.61'}]);
  expect(await rows('SELECT status,paid_amount FROM fin_invoices WHERE source=\'simpla\'')).toEqual([{status:'betaald',paid_amount:'279.82'}]);
  expect(await rows('SELECT allocation_type,amount FROM credit_note_allocations')).toEqual([{allocation_type:'historic_rebill',amount:'279.82'}]);
  expect(await rows('SELECT count(*) n FROM sales_rebills')).toEqual([{n:1}]);
 });
 it('werkt onmiddellijk door naar bestaande Finance en vóór factuurposten naar nieuw aangemaakte Finance',async()=>{
  await link(db);await apply(db);
  for(const doc of [CN,NEW,CURRENT]) await sql(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,source,source_ref,direction,doc_type,paid_amount,status) VALUES('${id(doc===CN?60:doc===NEW?61:62)}','${ADMIN}','${COMPANY}','${T}','werkbonnen','wb-${doc}','verkoop','${doc===CN?'creditnota':'factuur'}',0,'open')`);
  expect(await rows("SELECT doc_type,paid_amount,status FROM fin_invoices WHERE source='werkbonnen' ORDER BY id")).toEqual([{doc_type:'creditnota',paid_amount:'279.82',status:'betaald'},{doc_type:'factuur',paid_amount:'296.61',status:'betaald'},{doc_type:'factuur',paid_amount:'41.98',status:'open'}]);
  await sql(`UPDATE fin_invoices SET paid_amount=0,status='open' WHERE source_ref='wb-${NEW}'`);
  expect(await rows(`SELECT paid_amount FROM fin_invoices WHERE source_ref='wb-${NEW}'`)).toEqual([{paid_amount:'296.61'}]);
 });
 it('vereist een expliciete klantwisselbevestiging en weigert ongeldige bedragen atomisch',async()=>{
  await link(db);await expect(apply(db,false)).rejects.toThrow(/Bevestig uitdrukkelijk/);
  for(const amount of [0,41.979,50,-1]) await expect(apply(db,true,amount)).rejects.toThrow();
  expect(await rows('SELECT paid_amount FROM invoices WHERE kind=\'creditnota\'')).toEqual([{paid_amount:'0'}]);
  expect(await rows('SELECT count(*) n FROM sales_rebills')).toEqual([{n:0}]);
 });
 it('weigert tweede tenant en ploeg, ook met bekende IDs; geen cross-tenant idempotency',async()=>{
  await link(db);await apply(db);await login(db,ADMIN,OTHER);await expect(apply(db)).rejects.toThrow(/niet gevonden/);
  expect((await db.query('SELECT * FROM sales_rebills')).rows).toHaveLength(0);
  await login(db,CREW);await expect(apply(db)).rejects.toThrow(/beheerder/);
 });
 it('weigert een bankrecord al naar ander document gekoppeld',async()=>{
  await link(db);await sql(`UPDATE fin_bank_tx SET matched_invoice_id=NULL WHERE id='${BANK}'`);await expect(apply(db)).rejects.toThrow(/niet aan de oorspronkelijke/);
 });
 it('weigert ontbrekende of onjuiste geboekte bankevidence',async()=>{
  await link(db);await sql("UPDATE fin_journal_lines SET account='499000' WHERE account='400110'");await expect(apply(db)).rejects.toThrow(/bankboeking/);
 });
 it('weigert andere bankverdelingen en eerder toegewezen Ponto claim',async()=>{
  await link(db);await sql(`INSERT INTO fin_bank_allocations(transaction_id,invoice_id,amount,tenant_id) VALUES('${BANK}','${OLD}',1,'${T}')`);await expect(apply(db)).rejects.toThrow(/verdeeld/);
  await sql(`DELETE FROM fin_bank_allocations; INSERT INTO ponto_reconciliations(transaction_key,invoice_id,amount,tenant_id) VALUES('finance:${BANK}','${NEW}',338.59,'${T}')`);await expect(apply(db)).rejects.toThrow(/andere factuur/);
 });
 it('vereist expliciete oorspronkelijke koppeling; bewaart nummer en bedrag',async()=>{
  await expect(apply(db)).rejects.toThrow(/Koppel de creditnota/);await link(db);expect((await link(db)).rows[0]).toMatchObject({result:{changed:false}});
  expect(await rows('SELECT number,total,credit_origin_number,credit_origin_date::text FROM invoices WHERE kind=\'creditnota\'')).toEqual([{number:'SYN-CN-456',total:'-279.82',credit_origin_number:'SYN-OLD-123',credit_origin_date:'2026-01-01'}]);
 });
 it('weigert verzonden CN, verkeerde bronklant en een niet-volledige creditnota',async()=>{
  await sql(`UPDATE invoices SET pdf_sent_at=now() WHERE id='${CN}'`);await expect(link(db)).rejects.toThrow(/verzonden/);
  await sql(`UPDATE invoices SET pdf_sent_at=NULL,customer='{"name":"Ander"}' WHERE id='${CN}'`);await expect(link(db)).rejects.toThrow(/niet de klant/);
  await sql(`UPDATE invoices SET customer='{"name":"Fictief Zakelijk"}',total=-100,net=-100 WHERE id='${CN}'`);await link(db);await expect(apply(db)).rejects.toThrow(/niet volledig/);
 });
 it('kan bank, klant, creditallocatie, factuurbedrag of betaling niet afzonderlijk terugdraaien',async()=>{
  await link(db);await apply(db);
  for(const statement of [`UPDATE fin_bank_tx SET entry_id=NULL WHERE id='${BANK}'`,`UPDATE invoices SET paid_amount=0 WHERE id='${NEW}'`,`UPDATE invoices SET total=1 WHERE id='${NEW}'`,`UPDATE invoices SET customer='{}' WHERE id='${CN}'`,`UPDATE credit_note_allocations SET reversed_at=now()`,`UPDATE invoices SET paid_amount=0 WHERE id='${CURRENT}'`,`UPDATE fin_journal_lines SET credit=1 WHERE entry_id='${ENTRY}'`,`DELETE FROM fin_journal_entries WHERE id='${ENTRY}'`,`INSERT INTO fin_journal_lines(entry_id,account,debit,credit) VALUES('${ENTRY}','550200',1,0)`]) await expect(db.exec(statement)).rejects.toThrow();
 });
 it('bestaande Finance-facturen krijgen meteen hetzelfde saldo; een verschil weigert vóór wijzigen',async()=>{
  for(const [doc,fi] of [[CN,id(70)],[NEW,id(71)],[CURRENT,id(72)]]) await sql(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,source,source_ref,number,invoice_date,direction,doc_type,paid_amount,status) SELECT '${fi}','${ADMIN}','${COMPANY}',tenant_id,'werkbonnen','wb-'||id::text,number,issue_date,'verkoop',kind,abs(paid_amount),'open' FROM invoices WHERE id='${doc}'; INSERT INTO fin_invoice_lines(user_id,invoice_id,ex_vat,vat,tenant_id) SELECT '${ADMIN}','${fi}',abs(net),abs(vat),tenant_id FROM invoices WHERE id='${doc}'`);
  await link(db);await apply(db);
  expect(await rows("SELECT paid_amount,status FROM fin_invoices WHERE source='werkbonnen' ORDER BY id")).toEqual([{paid_amount:'279.82',status:'betaald'},{paid_amount:'296.61',status:'betaald'},{paid_amount:'41.98',status:'open'}]);
 });
 it('weigert afwijkend Finance-bedrag en geen tweede ontvangst op de voldane vervangfactuur',async()=>{
  await sql(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,source,source_ref,number,invoice_date,direction,doc_type,paid_amount,status) VALUES('${id(71)}','${ADMIN}','${COMPANY}','${T}','werkbonnen','wb-${NEW}','SYN-NEW-789','2026-12-23','verkoop','factuur',10,'open')`);
  await link(db);await expect(apply(db)).rejects.toThrow(/stemmen niet overeen/);
  await sql(`DELETE FROM fin_invoices WHERE id='${id(71)}'`);await apply(db);
  await sql(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,source,source_ref,direction,doc_type,paid_amount,status) VALUES('${id(71)}','${ADMIN}','${COMPANY}','${T}','werkbonnen','wb-${NEW}','verkoop','factuur',0,'open')`);
  await expect(db.exec(`INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,amount,matched_invoice_id) VALUES('${id(95)}','${ADMIN}','${COMPANY}','${T}',296.61,'${id(71)}')`)).rejects.toThrow(/historische herfacturatie/);
  await expect(db.exec(`INSERT INTO fin_bank_allocations(transaction_id,invoice_id,amount,tenant_id) VALUES('${BANK}','${id(71)}',296.61,'${T}')`)).rejects.toThrow(/historische herfacturatie/);
 });
 it('geen surplus: ontvangst betaalt exact de vervangfactuur, geen extra doel verplicht',async()=>{
  await sql(`UPDATE fin_bank_tx SET amount=296.61 WHERE id='${BANK}'; UPDATE fin_journal_lines SET debit=CASE WHEN debit>0 THEN 296.61 ELSE 0 END,credit=CASE WHEN credit>0 THEN 296.61 ELSE 0 END WHERE entry_id='${ENTRY}'`);await link(db);
  const r=(await db.query<{result:any}>(`SELECT historic_rebill($1,$2,$3,$4,NULL,0,$5,$6,true,'no-surplus') AS result`,[OLD,CN,NEW,BANK,id(17),id(18)])).rows[0]!.result;expect(r).toMatchObject({replacementPaid:296.61,surplus:0});
 });
 it('geen rechtstreeks schrijven naar het nieuwe logboek',async()=>{await expect(db.exec('INSERT INTO sales_rebills(id) VALUES(gen_random_uuid())')).rejects.toThrow(/permission denied/);});
 it('weigert een herhaalde klik met andere bestemming of ander bedrag',async()=>{await link(db);await apply(db);await expect(apply(db,true,40)).rejects.toThrow(/al gebruikt/);});
});
