import { PGlite } from '@electric-sql/pglite';
import structure from './historic-rebill-structure.sql?raw';
import migration from '../../drizzle/migrations/0236_historic_rebill.sql?raw';
import guards from '../../drizzle/migrations/0237_historic_rebill_evidence_and_sync.sql?raw';
import fix from '../../drizzle/migrations/0238_historic_rebill_credit_guard.sql?raw';
import final from '../../drizzle/migrations/0239_historic_rebill_bank_target_guard.sql?raw';
import journal from '../../drizzle/migrations/0240_historic_rebill_preserve_journal.sql?raw';
import unmatched from '../../drizzle/migrations/0241_historic_rebill_unmatched_receipt.sql?raw';
export const id=(n:number)=>`00000000-0000-4000-8000-${n.toString(16).padStart(12,'0')}`;
export const T=id(1), OTHER=id(2), ADMIN=id(9), CREW=id(8), COMPANY=id(10), OLD=id(11), CN=id(12), NEW=id(13), CURRENT=id(14), BANK=id(15), ENTRY=id(16), SOURCE=id(17), TARGET=id(18);
export async function login(db:PGlite, user=ADMIN, tenant=T) { await db.exec(`RESET ROLE; SELECT set_config('test.uid','${user}',false),set_config('test.tenant','${tenant}',false); SET ROLE authenticated;`); }
export async function setupRebillDb() {
 const db=new PGlite();
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
 CREATE FUNCTION public.has_role(u uuid,r text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT u='${ADMIN}'::uuid AND r='admin' $$;
 CREATE FUNCTION public.current_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.tenant',true),'')::uuid $$;
 CREATE FUNCTION public.default_tenant_id() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT public.current_tenant_id() $$;
 CREATE TABLE tenants(id uuid PRIMARY KEY); INSERT INTO tenants VALUES('${T}'),('${OTHER}');`);
 await db.exec(structure);
 await db.exec(`ALTER TABLE credit_note_allocations ADD CONSTRAINT credit_note_allocations_allocation_type_check CHECK(allocation_type IN ('auto_origin','manual_offset','bank_refund','manual_refund'));
 CREATE FUNCTION public.owns_company(c uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM companies WHERE id=c AND tenant_id=current_tenant_id() AND user_id=auth.uid()) $$;
 GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
 CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON credit_note_allocations FOR EACH ROW EXECUTE FUNCTION set_tenant_id();
 CREATE TRIGGER ab_same_tenant BEFORE INSERT OR UPDATE ON credit_note_allocations FOR EACH ROW EXECUTE FUNCTION tg_same_tenant_credit_note_allocations();
 CREATE TRIGGER aa_set_tenant_id BEFORE INSERT ON fin_audit FOR EACH ROW EXECUTE FUNCTION set_tenant_id();
 CREATE TRIGGER bank_links BEFORE INSERT OR UPDATE ON fin_bank_tx FOR EACH ROW EXECUTE FUNCTION fin_validate_links();`);
 await db.exec(migration);await db.exec(guards);await db.exec(fix);await db.exec(final);await db.exec(journal);await db.exec(unmatched);
 for(const table of ['invoices','fin_invoices','fin_bank_tx','customers']) await db.exec(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; CREATE POLICY tenant_test ON ${table} FOR ALL TO authenticated USING(tenant_id=current_tenant_id()) WITH CHECK(tenant_id=current_tenant_id());`);
 return db;
}
/** Entirely invented case. No production data, mail or external service is used. */
export async function fixture(db:PGlite) {
 await db.exec(`RESET ROLE; TRUNCATE ponto_reconciliations,sales_rebills,credit_note_allocations,fin_bank_allocations,fin_audit,fin_journal_lines,fin_journal_entries,fin_bank_tx,fin_invoice_lines,fin_invoices,invoices,customers,companies CASCADE;
 INSERT INTO companies(id,user_id,name,tenant_id) VALUES('${COMPANY}','${ADMIN}','Fictieve boekhouding','${T}');
 INSERT INTO customers(id,name,vat_number,street,house_number,postal_code,city,tenant_id) VALUES('${SOURCE}','Fictief Zakelijk','BE0123456749','Teststraat','1','3500','Hasselt','${T}'),('${TARGET}','Fictief Privé',NULL,'Teststraat','1','3500','Hasselt','${T}');
 INSERT INTO fin_invoices(id,user_id,company_id,tenant_id,direction,doc_type,source,source_ref,number,invoice_date,status,paid_amount,counterparty) VALUES('${OLD}','${ADMIN}','${COMPANY}','${T}','verkoop','factuur','simpla','synthetic-previous','SYN-OLD-123','2026-01-01','betaald',279.82,'Fictief Zakelijk');
 INSERT INTO fin_invoice_lines(id,user_id,company_id,invoice_id,ex_vat,vat,tenant_id) VALUES('${id(30)}','${ADMIN}','${COMPANY}','${OLD}',279.82,0,'${T}');
 INSERT INTO invoices(id,tenant_id,number,kind,issue_date,due_date,customer,lines,vat_rate,net,vat,total,paid_amount,status,contract_reference) VALUES
 ('${CN}','${T}','SYN-CN-456','creditnota','2026-12-23','2026-12-23','{"name":"Fictief Zakelijk","vatNumber":"BE0123456749"}','[{"description":"Historische correctie","quantity":1,"unit":"st","unitPrice":-279.82,"amount":-279.82}]',0,-279.82,0,-279.82,0,'concept','Oorspronkelijke Simpla-factuur SYN-OLD-123'),
 ('${NEW}','${T}','SYN-NEW-789','factuur','2026-12-23','2027-01-23','{"name":"Fictief Privé","vatNumber":null}','[{"description":"Herfacturatie","quantity":1,"unit":"st","unitPrice":279.82,"amount":279.82}]',6,279.82,16.79,296.61,0,'concept',NULL),
 ('${CURRENT}','${T}','SYN-CURRENT-321','factuur','2026-12-01','2026-12-10','{"name":"Fictief Privé","vatNumber":null}','[{"description":"Interventie","quantity":1,"unit":"st","unitPrice":610.4,"amount":610.4}]',6,610.4,36.62,647.02,0,'verzonden',NULL);
 UPDATE invoices SET pdf_sent_at='2026-12-01' WHERE id='${CURRENT}';
 INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref) VALUES('${ENTRY}','${ADMIN}','${COMPANY}','${T}','bank','2026-02-01','bank','${BANK}');
 INSERT INTO fin_journal_lines(id,user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${id(31)}','${ADMIN}','${COMPANY}','${T}','${ENTRY}','550200',338.59,0),('${id(32)}','${ADMIN}','${COMPANY}','${T}','${ENTRY}','400110',0,338.59);
 INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,counterparty,description,bank_account,dedupe_key,matched_invoice_id,entry_id) VALUES('${BANK}','${ADMIN}','${COMPANY}','${T}','2026-02-01',338.59,'Fictief Zakelijk','Ontvangst SYN-OLD-123','550200','synthetic:${BANK}','${OLD}','${ENTRY}');`);
 await login(db);
}
export async function link(db:PGlite) { return db.query(`SELECT link_credit_note_origin('${CN}','${OLD}') AS result`); }
export async function apply(db:PGlite, confirm=true, surplus=41.98, key='synthetic-key') {
 return (await db.query<{result:Record<string,unknown>}>(`SELECT historic_rebill($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) AS result`,[OLD,CN,NEW,BANK,CURRENT,surplus,SOURCE,TARGET,confirm,key])).rows[0]!.result;
}

/** Synthetic variant: the receipt is booked Dr bank / Cr 400110 but never linked; the imported invoice is still fully open. */
export async function unmatchedFixture(db:PGlite) {
 await fixture(db);
 await db.exec(`RESET ROLE; UPDATE fin_bank_tx SET matched_invoice_id=NULL WHERE id='${BANK}'; UPDATE fin_invoices SET status='open',paid_amount=0,paid_at=NULL,bank_ref=NULL WHERE id='${OLD}';`);
 await login(db);
}
export const EVIDENCE={ reference:'SYN-OLD-123: "ontvangen 338,59 EUR"', document:'synthetisch/oorspronkelijke-factuur-SYN-OLD-123.pdf', amount:338.59 as number|null, confirm:true };
export async function applyUnmatched(db:PGlite, e:Partial<typeof EVIDENCE>={}, o:{confirmSwitch?:boolean;surplus?:number;key?:string;mode?:string}={}) {
 const v={...EVIDENCE,...e};
 return (await db.query<{result:Record<string,unknown>}>(`SELECT historic_rebill_with_evidence($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) AS result`,
  [OLD,CN,NEW,BANK,CURRENT,o.surplus??41.98,SOURCE,TARGET,o.confirmSwitch??true,o.key??'synthetic-unmatched',o.mode??'ongekoppeld',v.reference,v.document,v.amount,v.confirm])).rows[0]!.result;
}
