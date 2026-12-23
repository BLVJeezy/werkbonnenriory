import { beforeAll,beforeEach,afterAll,describe,it,expect } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { setupRebillDb,fixture,unmatchedFixture,applyUnmatched,apply,login,link,id,T,OTHER,CREW,ADMIN,COMPANY,OLD,CN,NEW,CURRENT,BANK,ENTRY,SOURCE,TARGET,EVIDENCE } from './historic-rebill-db';
let db:PGlite;
beforeAll(async()=>{db=await setupRebillDb();});beforeEach(async()=>{await unmatchedFixture(db);await link(db);});afterAll(async()=>{if(db) await db.close();});
const sql=async(s:string)=>{await db.exec('RESET ROLE');await db.exec(s);await login(db);};
const rows=async(s:string)=>{await db.exec('RESET ROLE');const r=(await db.query(s)).rows;await login(db);return r;};
const state=()=>rows(`SELECT (SELECT json_agg(x ORDER BY id) FROM fin_journal_lines x) lines,(SELECT json_agg(x ORDER BY id) FROM fin_journal_entries x) entries,(SELECT json_agg(x ORDER BY id) FROM fin_bank_tx x) bank,(SELECT json_agg(x ORDER BY id) FROM fin_invoices x) fin,(SELECT json_agg(json_build_object('id',id,'paid',paid_amount,'at',paid_at) ORDER BY id) FROM invoices) sales,(SELECT count(*) FROM credit_note_allocations) allocs,(SELECT count(*) FROM sales_rebills) rebills,(SELECT count(*) FROM fin_audit WHERE entity='historische_herfacturatie') audits`);
/** Each refusal must leave every row exactly as it was. */
const refused=async(run:()=>Promise<unknown>,message:RegExp)=>{const before=await state();await expect(run()).rejects.toThrow(message);expect(await state()).toEqual(before);};

describe('historische herfacturatie — geboekte ontvangst zonder factuurkoppeling, oude factuur open',()=>{
 it('oude 279,82 gesloten door creditnota; ontvangst 338,59 één keer verdeeld: 296,61 + 41,98 → 605,04 open; bankboeking en bankregel ongewijzigd',async()=>{
  const before=await rows('SELECT (SELECT json_agg(x ORDER BY id) FROM fin_journal_lines x) l,(SELECT json_agg(x ORDER BY id) FROM fin_journal_entries x) e,(SELECT json_agg(x ORDER BY id) FROM fin_bank_tx x) b');
  expect(await rows(`SELECT status,paid_amount FROM fin_invoices WHERE id='${OLD}'`)).toEqual([{status:'open',paid_amount:'0'}]);
  expect(await applyUnmatched(db)).toMatchObject({repeated:false,receiptMode:'ongekoppeld',bankAmount:338.59,credited:279.82,replacementPaid:296.61,surplus:41.98,surplusOpen:605.04});
  expect(await rows('SELECT (SELECT json_agg(x ORDER BY id) FROM fin_journal_lines x) l,(SELECT json_agg(x ORDER BY id) FROM fin_journal_entries x) e,(SELECT json_agg(x ORDER BY id) FROM fin_bank_tx x) b')).toEqual(before);
  expect(await rows(`SELECT matched_invoice_id,matched_purchase_invoice_id,entry_id,amount FROM fin_bank_tx WHERE id='${BANK}'`)).toEqual([{matched_invoice_id:null,matched_purchase_invoice_id:null,entry_id:ENTRY,amount:'338.59'}]);
  expect(await rows('SELECT round(sum(debit),2) d,round(sum(credit),2) c,count(*) n FROM fin_journal_lines')).toEqual([{d:'338.59',c:'338.59',n:2}]);
  expect(await rows(`SELECT status,paid_amount,paid_at::text,bank_ref FROM fin_invoices WHERE id='${OLD}'`)).toEqual([{status:'betaald',paid_amount:'279.82',paid_at:'2026-12-23',bank_ref:null}]);
  expect(await rows('SELECT number,paid_amount,total,round(total-paid_amount,2) open FROM invoices ORDER BY number')).toEqual([
   {number:'SYN-CN-456',paid_amount:'-279.82',total:'-279.82',open:'0.00'},{number:'SYN-CURRENT-321',paid_amount:'41.98',total:'647.02',open:'605.04'},{number:'SYN-NEW-789',paid_amount:'296.61',total:'296.61',open:'0.00'}]);
  expect(await rows('SELECT allocation_type,amount,fin_invoice_id,bank_tx_id FROM credit_note_allocations')).toEqual([{allocation_type:'historic_rebill',amount:'279.82',fin_invoice_id:OLD,bank_tx_id:BANK}]);
  expect(await rows('SELECT receipt_mode,evidence_reference,evidence_document,evidence_amount,receipt_confirmed,customer_switch_confirmed,source_customer_id,target_customer_id,bank_amount,replacement_amount,surplus_amount FROM sales_rebills')).toEqual([
   {receipt_mode:'ongekoppeld',evidence_reference:EVIDENCE.reference,evidence_document:EVIDENCE.document,evidence_amount:'338.59',receipt_confirmed:true,customer_switch_confirmed:true,source_customer_id:SOURCE,target_customer_id:TARGET,bank_amount:'338.59',replacement_amount:'296.61',surplus_amount:'41.98'}]);
 });
 it('logboek bewaart bewijs, bron en de instemming over beide partijen (zakelijk → privé)',async()=>{
  await applyUnmatched(db);
  const [a]=await rows("SELECT user_id,company_id,detail FROM fin_audit WHERE entity='historische_herfacturatie'") as any[];
  expect(a.user_id).toBe(ADMIN);expect(a.company_id).toBe(COMPANY);
  expect(a.detail).toMatchObject({ontvangst_wijze:'ongekoppeld',ontvangst_bevestigd:true,bewijs_referentie:EVIDENCE.reference,bewijs_document:EVIDENCE.document,bewijs_bedrag:338.59,bankverrichting:BANK,boeking:ENTRY,bankbedrag:338.59,
   oorspronkelijke_factuur:'SYN-OLD-123',oorspronkelijke_status_voor:'open',oorspronkelijk_betaald_voor:0,oorspronkelijke_factuur_gesloten_door:'creditnota',
   klant_van:'Fictief Zakelijk',klant_van_id:SOURCE,klant_van_btw:'BE0123456749',klant_naar:'Fictief Privé',klant_naar_id:TARGET,klant_naar_btw:null,klantwissel_bevestigd:true,saldo:41.98,saldo_factuur:'SYN-CURRENT-321'});
 });
 it('herhaalde klik is idem: geen tweede verdeling, credit of logregel; afwijkende herhaling geweigerd',async()=>{
  await applyUnmatched(db);const after=await state();
  expect(await applyUnmatched(db)).toMatchObject({repeated:true,receiptMode:'ongekoppeld',bankAmount:338.59});
  expect(await applyUnmatched(db,{}, {key:'andere-sleutel'})).toMatchObject({repeated:true});
  expect(await state()).toEqual(after);
  await refused(()=>applyUnmatched(db,{reference:'ander bewijs'}),/al gebruikt/);
  await refused(()=>applyUnmatched(db,{},{surplus:40}),/al gebruikt/);
  await refused(()=>apply(db),/al gebruikt/);
 });
 it('vereist uitdrukkelijke bevestiging, bewijsreferentie, document en het exacte bedrag',async()=>{
  await refused(()=>applyUnmatched(db,{confirm:false}),/Bevestig uitdrukkelijk dat deze geboekte ontvangst/);
  await refused(()=>applyUnmatched(db,{reference:'  '}),/bewijsreferentie/);
  await refused(()=>applyUnmatched(db,{document:''}),/bewijsreferentie/);
  for(const amount of [338.58,338.591,279.82,null]) await refused(()=>applyUnmatched(db,{amount}),/bewijsdocument/);
  await refused(()=>applyUnmatched(db,{},{confirmSwitch:false}),/Bevestig uitdrukkelijk dat de ontvangst van/);
  await refused(()=>applyUnmatched(db,{},{mode:'automatisch'}),/Kies of de ontvangst/);
  await refused(()=>apply(db),/niet aan de oorspronkelijke/);
 });
 it('weigert gedeeltelijke betaling of ander betaalspoor op de oude factuur',async()=>{
  await sql(`UPDATE fin_invoices SET paid_amount=100 WHERE id='${OLD}'`);await refused(()=>applyUnmatched(db),/gedeeltelijke/);
  await sql(`UPDATE fin_invoices SET paid_amount=279.82,status='betaald' WHERE id='${OLD}'`);await refused(()=>applyUnmatched(db),/gedeeltelijke/);
  await sql(`UPDATE fin_invoices SET paid_amount=0,status='open',bank_ref='iets' WHERE id='${OLD}'`);await refused(()=>applyUnmatched(db),/gedeeltelijke/);
  await sql(`UPDATE fin_invoices SET bank_ref=NULL,paid_at='2026-02-01' WHERE id='${OLD}'`);await refused(()=>applyUnmatched(db),/gedeeltelijke/);
  await sql(`UPDATE fin_invoices SET paid_at=NULL WHERE id='${OLD}'; INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,dedupe_key,matched_invoice_id) VALUES('${id(96)}','${ADMIN}','${COMPANY}','${T}','2026-03-01',10,'synthetic:other','${OLD}')`);
  await refused(()=>applyUnmatched(db),/andere bankkoppeling/);
  await sql(`DELETE FROM fin_bank_tx WHERE id='${id(96)}'; INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,dedupe_key) VALUES('${id(96)}','${ADMIN}','${COMPANY}','${T}','2026-03-01',10,'synthetic:other'); INSERT INTO fin_bank_allocations(transaction_id,invoice_id,amount,tenant_id) VALUES('${id(96)}','${OLD}',10,'${T}')`);
  await refused(()=>applyUnmatched(db),/andere bankkoppeling/);
 });
 it('weigert een ontvangst lager dan de oude factuur en bedragen die niet sluiten',async()=>{
  await sql(`UPDATE fin_bank_tx SET amount=200 WHERE id='${BANK}'; UPDATE fin_journal_lines SET debit=CASE WHEN debit>0 THEN 200 ELSE 0 END,credit=CASE WHEN credit>0 THEN 200 ELSE 0 END`);
  await refused(()=>applyUnmatched(db,{amount:200},{surplus:0}),/lager dan de oorspronkelijke/);
  await unmatchedFixture(db);await link(db);
  for(const surplus of [0,41.97,41.979,50,-1]) await refused(()=>applyUnmatched(db,{},{surplus}),/./);
 });
 it('weigert een ontvangst met een bestaande andere toewijzing',async()=>{
  await sql(`INSERT INTO fin_bank_allocations(transaction_id,invoice_id,amount,tenant_id) VALUES('${BANK}','${OLD}',1,'${T}')`);await refused(()=>applyUnmatched(db),/verdeeld/);
  await sql(`DELETE FROM fin_bank_allocations; INSERT INTO ponto_reconciliations(transaction_key,invoice_id,amount,tenant_id) VALUES('finance:${BANK}','${CURRENT}',338.59,'${T}')`);await refused(()=>applyUnmatched(db),/andere factuur/);
  await sql(`DELETE FROM ponto_reconciliations; INSERT INTO ponto_reconciliations(transaction_key,amount,tenant_id) VALUES('synthetic:${BANK}',338.59,'${T}')`);await refused(()=>applyUnmatched(db),/andere factuur/);
  await sql(`DELETE FROM ponto_reconciliations; INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,status,paid_amount,bank_ref) VALUES('${id(97)}','${ADMIN}','${COMPANY}','${T}','verkoop','factuur','simpla','synthetic-other','SYN-OTHER','betaald',338.59,'finance:${BANK}')`);await refused(()=>applyUnmatched(db),/andere factuur/);
  await sql(`UPDATE fin_invoices SET bank_ref='${BANK}' WHERE id='${id(97)}'`);await refused(()=>applyUnmatched(db),/andere factuur/);
  await sql(`DELETE FROM fin_invoices WHERE id='${id(97)}'; INSERT INTO credit_note_allocations(credit_note_id,fin_invoice_id,allocation_type,amount,allocated_date,bank_tx_id,idempotency_key,tenant_id) VALUES('${CN}','${OLD}','bank_refund',1,'2026-02-01','${BANK}','synthetic-refund','${T}')`);await refused(()=>applyUnmatched(db),/creditnota/);
  await sql(`DELETE FROM credit_note_allocations; UPDATE fin_bank_tx SET matched_invoice_id='${OLD}' WHERE id='${BANK}'`);await refused(()=>applyUnmatched(db),/al aan een factuur gekoppeld/);
 });
 it('weigert een ongeldige of niet eenduidige bankboeking',async()=>{
  const reset=async()=>{await unmatchedFixture(db);await link(db);};
  await sql(`UPDATE fin_bank_tx SET entry_id=NULL WHERE id='${BANK}'`);await refused(()=>applyUnmatched(db),/nog niet geboekt/);
  await reset();await sql("UPDATE fin_journal_lines SET account='499000' WHERE account='400110'");await refused(()=>applyUnmatched(db),/bankboeking/);
  await reset();await sql("UPDATE fin_journal_lines SET credit=300 WHERE account='400110'");await refused(()=>applyUnmatched(db),/bankboeking/);
  await reset();await sql(`UPDATE fin_journal_lines SET credit=300 WHERE account='400110'; INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${COMPANY}','${T}','${ENTRY}','700000',0,38.59)`);await refused(()=>applyUnmatched(db),/bankboeking/);
  await reset();await sql("UPDATE fin_journal_lines SET debit=338.59,credit=0,account='400110' WHERE account='550200'; UPDATE fin_journal_lines SET account='550200',debit=0,credit=338.59 WHERE id='"+id(32)+"'");await refused(()=>applyUnmatched(db),/bankboeking/);
  await reset();await sql("UPDATE fin_journal_entries SET journal='diversen'");await refused(()=>applyUnmatched(db),/bankboeking/);
  await reset();await sql(`INSERT INTO companies(id,user_id,name,tenant_id) VALUES('${id(40)}','${ADMIN}','Andere fictieve boekhouding','${T}'); UPDATE fin_journal_entries SET company_id='${id(40)}'`);await refused(()=>applyUnmatched(db),/bankboeking/);
  await reset();await sql(`INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,dedupe_key,entry_id) VALUES('${id(96)}','${ADMIN}','${COMPANY}','${T}','2026-03-01',5,'synthetic:shared','${ENTRY}')`);await refused(()=>applyUnmatched(db),/niet eenduidig/);
  await reset();await sql(`INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref) VALUES('${id(41)}','${ADMIN}','${COMPANY}','${T}','bank','2026-02-01','bank','${BANK}')`);await refused(()=>applyUnmatched(db),/niet eenduidig/);
  await reset();await sql(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,status) VALUES('${id(97)}','${ADMIN}','${COMPANY}','${T}','verkoop','factuur','simpla','synthetic-other','SYN-OTHER','open'); UPDATE fin_journal_entries SET reference='SYN-OLD-123, SYN-OTHER'`);await refused(()=>applyUnmatched(db),/andere factuur/);
  await reset();await sql(`INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,counterparty,dedupe_key) VALUES('${id(96)}','${ADMIN}','${COMPANY}','${T}','2026-02-01',338.59,'Fictief Zakelijk','synthetic:twin')`);await refused(()=>applyUnmatched(db),/identieke/);
  await reset();await sql("UPDATE fin_journal_entries SET reference='SYN-OLD-123'");expect(await applyUnmatched(db)).toMatchObject({repeated:false});
 });
 it('weigert tweede tenant, ploeg en documenten of ontvangst van een ander bedrijf',async()=>{
  const before=await state();
  await login(db,ADMIN,OTHER);await expect(applyUnmatched(db)).rejects.toThrow(/niet gevonden/);
  await login(db,CREW);await expect(applyUnmatched(db)).rejects.toThrow(/beheerder/);
  expect(await state()).toEqual(before);
  await sql(`INSERT INTO companies(id,user_id,name,tenant_id) VALUES('${id(50)}','${ADMIN}','Tweede tenant','${OTHER}'); UPDATE fin_journal_entries SET tenant_id='${OTHER}',company_id='${id(50)}'; UPDATE fin_journal_lines SET tenant_id='${OTHER}',company_id='${id(50)}'; UPDATE fin_bank_tx SET tenant_id='${OTHER}',company_id='${id(50)}' WHERE id='${BANK}'`);await refused(()=>applyUnmatched(db),/Bankverrichting niet gevonden/);
  await unmatchedFixture(db);await link(db);
  await sql(`UPDATE fin_invoices SET tenant_id='${OTHER}' WHERE id='${OLD}'`);await refused(()=>applyUnmatched(db),/niet gevonden/);
  await unmatchedFixture(db);await link(db);
  await sql(`UPDATE invoices SET tenant_id='${OTHER}' WHERE id='${NEW}'`);await refused(()=>applyUnmatched(db),/niet gevonden/);
  await unmatchedFixture(db);await link(db);
  await sql(`UPDATE customers SET tenant_id='${OTHER}' WHERE id='${TARGET}'`);await refused(()=>applyUnmatched(db),/klantfiche/);
  await unmatchedFixture(db);await link(db);
  await sql(`UPDATE companies SET user_id='${CREW}'`);await refused(()=>applyUnmatched(db),/Bankverrichting niet gevonden/);
  await unmatchedFixture(db);await link(db);await applyUnmatched(db);
  await login(db,ADMIN,OTHER);expect((await db.query('SELECT * FROM sales_rebills')).rows).toHaveLength(0);await expect(applyUnmatched(db)).rejects.toThrow(/niet gevonden/);
 });
 it('na bevestiging kan dezelfde ontvangst nergens opnieuw gebruikt worden en blijft de oude factuur gesloten',async()=>{
  await applyUnmatched(db);await db.exec('RESET ROLE');
  await db.exec(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,status) VALUES('${id(97)}','${ADMIN}','${COMPANY}','${T}','verkoop','factuur','simpla','synthetic-other','SYN-OTHER','open'); INSERT INTO invoices(id,tenant_id,number,kind,issue_date,customer,lines,vat_rate,net,vat,total,paid_amount,status) VALUES('${id(98)}','${T}','SYN-CN-2','creditnota','2026-12-23','{"name":"Fictief Privé"}','[]',0,-1,0,-1,0,'concept')`);
  for(const statement of [
   `UPDATE fin_bank_tx SET matched_invoice_id='${id(97)}' WHERE id='${BANK}'`,`UPDATE fin_bank_tx SET matched_invoice_id='${OLD}' WHERE id='${BANK}'`,`UPDATE fin_bank_tx SET entry_id=NULL WHERE id='${BANK}'`,`UPDATE fin_bank_tx SET amount=1 WHERE id='${BANK}'`,`DELETE FROM fin_bank_tx WHERE id='${BANK}'`,
   `INSERT INTO fin_bank_allocations(transaction_id,invoice_id,amount,tenant_id) VALUES('${BANK}','${id(97)}',1,'${T}')`,
   `INSERT INTO ponto_reconciliations(transaction_key,invoice_id,amount,tenant_id) VALUES('finance:${BANK}','${CURRENT}',1,'${T}')`,`INSERT INTO ponto_reconciliations(transaction_key,invoice_id,amount,tenant_id) VALUES('synthetic:${BANK}','${CURRENT}',1,'${T}')`,
   `INSERT INTO credit_note_allocations(credit_note_id,fin_invoice_id,allocation_type,amount,allocated_date,bank_tx_id,idempotency_key,tenant_id) VALUES('${id(98)}','${id(97)}','bank_refund',1,'2026-12-23','${BANK}','synthetic-second','${T}')`,
   `UPDATE fin_invoices SET status='open',paid_amount=0 WHERE id='${OLD}'`,`UPDATE fin_journal_lines SET credit=1 WHERE entry_id='${ENTRY}'`,`DELETE FROM fin_journal_entries WHERE id='${ENTRY}'`,
   `UPDATE invoices SET paid_amount=0 WHERE id='${NEW}'`,`UPDATE invoices SET paid_amount=0 WHERE id='${CN}'`,`UPDATE invoices SET paid_amount=0 WHERE id='${CURRENT}'`,`UPDATE credit_note_allocations SET reversed_at=now()`,`UPDATE sales_rebills SET receipt_mode='gekoppeld',evidence_reference=NULL,evidence_document=NULL,evidence_amount=NULL`,
  ]) await expect(db.exec(statement),statement).rejects.toThrow();
  await login(db);await expect(db.exec("UPDATE sales_rebills SET evidence_reference='x'")).rejects.toThrow(/permission denied/);
 });
 it('werkt vóór verzending door naar later aangemaakte Finance-facturen',async()=>{
  await applyUnmatched(db);
  for(const doc of [CN,NEW,CURRENT]) await sql(`INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,source,source_ref,direction,doc_type,paid_amount,status) VALUES('${id(doc===CN?60:doc===NEW?61:62)}','${ADMIN}','${COMPANY}','${T}','werkbonnen','wb-${doc}','verkoop','${doc===CN?'creditnota':'factuur'}',0,'open')`);
  expect(await rows("SELECT doc_type,paid_amount,status,original_invoice_id FROM fin_invoices WHERE source='werkbonnen' ORDER BY id")).toEqual([{doc_type:'creditnota',paid_amount:'279.82',status:'betaald',original_invoice_id:OLD},{doc_type:'factuur',paid_amount:'296.61',status:'betaald',original_invoice_id:null},{doc_type:'factuur',paid_amount:'41.98',status:'open',original_invoice_id:null}]);
 });
 it('bestaande weg blijft werken: gekoppelde ontvangst op betaalde oude factuur, zonder bewijsvelden',async()=>{
  await fixture(db);await link(db);
  await refused(()=>applyUnmatched(db),/al aan een factuur gekoppeld/);
  expect(await applyUnmatched(db,{},{mode:'gekoppeld',key:'matched-new-entry'})).toMatchObject({repeated:false,receiptMode:'gekoppeld',surplusOpen:605.04});
  expect(await apply(db)).toMatchObject({repeated:true});
  expect(await rows('SELECT receipt_mode,evidence_reference,evidence_document,evidence_amount,receipt_confirmed FROM sales_rebills')).toEqual([{receipt_mode:'gekoppeld',evidence_reference:null,evidence_document:null,evidence_amount:null,receipt_confirmed:false}]);
  expect(await rows(`SELECT matched_invoice_id FROM fin_bank_tx WHERE id='${BANK}'`)).toEqual([{matched_invoice_id:OLD}]);
  expect(await rows(`SELECT status,paid_amount FROM fin_invoices WHERE id='${OLD}'`)).toEqual([{status:'betaald',paid_amount:'279.82'}]);
 });
});
