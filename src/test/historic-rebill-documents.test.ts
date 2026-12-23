import { beforeAll,beforeEach,afterAll,describe,it,expect,vi } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import QRCode from 'qrcode';
import { getDocumentProxy } from 'unpdf';
import { createInvoicePdf } from '@/lib/invoice-pdf';
import { pdfData } from '@/lib/invoice-sending.server';
import { invoiceUbl } from '@/lib/invoice-ubl';
import { customerDocumentMail,invoiceMail } from '@/lib/invoice-delivery';
import { companyProfile } from '@/lib/company-profile';
import { buildReminder } from '@/lib/payment-reminders';
import { invoiceBalance } from '@/lib/invoice-balance';
import { setupRebillDb,fixture,unmatchedFixture,applyUnmatched,link,apply,CN,NEW,CURRENT,OLD,BANK,id,ADMIN,COMPANY,T } from './historic-rebill-db';
let db:PGlite;
beforeAll(async()=>{db=await setupRebillDb();});beforeEach(async()=>{await fixture(db);});afterAll(async()=>{if(db)await db.close();});
const settings={company_name:'Fictief BV',company_vat:'BE0123456749',company_iban:'BE68539007547034',company_bic:'GKCCBEBB',profile_fallback:false,company_email:'factuur@example.com',company_street:'Teststraat',company_postal_code:'3500',company_city:'Hasselt'};
const style={colors:{primary:'#59643C',title:'#39422B',text:'#35382F',muted:'#686A61',accent:'#B38638',soft:'#F4F0E7',banner:'#FCF2E6',panel:'#F9F1E5',line:'#E4E0D6'}};
async function raw(id:string):Promise<Record<string,any>>{const r=(await db.query<Record<string,any>>('SELECT * FROM invoices WHERE id=$1',[id])).rows[0]!;return {...r,issue_date:'2026-12-23',due_date:'2027-01-23',credit_origin_date:r['credit_origin_date']?'2026-01-01':null};}
function client(error=false){return {from(table:string){const args:any[]=[];let where='';return {select(){return this;},eq(key:string,value:any){args.push(value);where+=(where?' AND ':'')+`${key}=$${args.length}`;return this;},is(key:string){where+=(where?' AND ':'')+`${key} IS NULL`;return this;},gt(){return this;},single(){return Promise.resolve({data:settings,error:null});},maybeSingle(){return db.query(`SELECT * FROM ${table}${where?' WHERE '+where:''}`,args).then(r=>({data:r.rows[0]??null,error:null}));},then(resolve:any){if(error)return Promise.resolve({data:null,error:{message:'failed'}}).then(resolve);return db.query(`SELECT * FROM ${table}${where?' WHERE '+where:''}`,args).then(r=>({data:r.rows,error:null})).then(resolve);}};}};}
async function text(bytes:Uint8Array){const pdf=await getDocumentProxy(bytes);const page=await pdf.getPage(1);return (await page.getTextContent()).items.map(i=>'str'in i?i.str:'').join(' ');}
const ublOptions={senderId:'0208:0123456749',receiverId:null,pdfBase64:''};
describe('PDF/UBL/mail/reminders volgen de echte historische allocatie',()=>{
 it.each(['gekoppelde','ongekoppelde'] as const)('%s ontvangst — beide renderers: CN exacte oorsprong geen onbekend/refund; vervangfactuur betaald en geen QR; UBL prepaid 296,61/payable 0',async(mode)=>{
  if(mode==='ongekoppelde'){await unmatchedFixture(db);await link(db);await applyUnmatched(db);}else{await link(db);await apply(db);}
  const cn=await pdfData(client(),await raw(CN)), n=await pdfData(client(),await raw(NEW));
  const qr=vi.spyOn(QRCode,'toDataURL');
  for(const styled of [false,true]){
   const profile=companyProfile({...settings,...(styled?{brand_style:style}:{})});
   const cnText=await text(await createInvoicePdf({...cn,company:{...cn.company,profile}}));
   expect(cnText).toContain('SYN-OLD-123');expect(cnText).toContain('01/01/2026');expect(cnText).toContain('Creditbedrag');expect(cnText).toContain('Verrekend');expect(cnText).not.toMatch(/onbekend|terugbetal|terug te betalen/i);
   const nText=await text(await createInvoicePdf({...n,company:{...n.company,profile}}));expect(nText).toContain('Reeds betaald');expect(nText).toContain('296,61');expect(nText).not.toMatch(/Te betalen:|Totaal te betalen|Te betalen vóór/);
  }
  expect(qr).not.toHaveBeenCalled();qr.mockRestore();
  const xml=invoiceUbl(cn,{...ublOptions,creditNote:true});expect(xml).toContain('<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>SYN-OLD-123</cbc:ID><cbc:IssueDate>2026-01-01</cbc:IssueDate>');expect(xml).not.toContain('PaymentMeans');expect(xml).toContain('<cbc:PrepaidAmount currencyID="EUR">279.82</cbc:PrepaidAmount>');expect(xml).toContain('<cbc:PayableAmount currencyID="EUR">0.00</cbc:PayableAmount>');
  const nxml=invoiceUbl(n,ublOptions);expect(nxml).toContain('<cbc:PrepaidAmount currencyID="EUR">296.61</cbc:PrepaidAmount>');expect(nxml).toContain('<cbc:PayableAmount currencyID="EUR">0.00</cbc:PayableAmount>');
  const mail=customerDocumentMail({to:'test@example.com',kind:'creditnota',number:cn.number,total:cn.total,paidAmount:cn.paidAmount,credit:cn.credit,pdf:'',ubl:'',okioki:false});expect(mail.message.body.content).toContain('SYN-OLD-123');expect(mail.message.body.content).toContain('niets te betalen');expect(mail.message.body.content).not.toMatch(/betaalcode|al betaald|terugbetaling/);
  const nmail=customerDocumentMail({to:'test@example.com',kind:'factuur',number:n.number,total:n.total,paidAmount:n.paidAmount,pdf:'',ubl:'',okioki:false});expect(nmail.message.body.content).toContain('al betaald');expect(nmail.message.body.content).not.toContain('betaalcode');
  const current=await raw(CURRENT);expect(invoiceBalance(Number(current['total']),Number(current['paid_amount']))).toBe(605.04);
  const reminder=buildReminder({invoice:{...current,id:CURRENT,number:'SYN-CURRENT-321',issue_date:'2026-12-01',due_date:'2026-12-10',total:647.02,paid_amount:41.98,kind:'factuur',pdf_sent_at:'2026-12-01',customer:{name:'Fictief Privé',email:'test@example.com',vatNumber:null,address:null,street:null,houseNumber:null,postalCode:null,city:null,siteAddress:null},lines:[{description:'Interventie'}]},creditAmount:0,history:[],stage:1,debtorKind:'consumer',today:'2026-12-23',termsAccepted:true,undisputed:true,companyName:'Fictief BV',companyVat:'BE0123456749',iban:'BE68539007547034'});expect(reminder.principal).toBe(605.04);
 });
 it('normale onbetaalde factuur behoudt QR en betaalverzoek; notitietekst is nooit betaald-bewijs',async()=>{
  const inv={...await raw(NEW),note:'Volledig betaald uit eerdere ontvangst'};const d=await pdfData(client(),inv);const qr=vi.spyOn(QRCode,'toDataURL');expect(await text(await createInvoicePdf(d))).toContain('Te betalen:');expect(qr).toHaveBeenCalledOnce();qr.mockRestore();
  expect(invoiceUbl(d,ublOptions)).toContain('<cbc:PayableAmount currencyID="EUR">296.61');const m=customerDocumentMail({to:'test@example.com',kind:'factuur',number:d.number,total:d.total,paidAmount:d.paidAmount,pdf:'',ubl:'',okioki:false});expect(m.message.body.content).toContain('betaalcode');
 });
 it('losse normale CN: expliciete referentie behouden, neutraal creditbedrag, geen refund en geen betaalverzoek',async()=>{
  const cn=await pdfData(client(),await raw(CN));expect(cn.reference).toBe('Oorspronkelijke Simpla-factuur SYN-OLD-123');expect(cn.credit).toMatchObject({settled:0,refunded:0});
  for(const styled of [false,true]){const profile=companyProfile({...settings,...(styled?{brand_style:style}:{})});const t=await text(await createInvoicePdf({...cn,company:{...cn.company,profile}}));expect(t).toContain('Creditbedrag');expect(t).not.toMatch(/onbekend|terugbetal|terug te betalen/i);}
  expect(invoiceUbl(cn,{...ublOptions,creditNote:true})).not.toContain('BillingReference');
  expect(invoiceMail('test@example.com',cn.number,'','pdf','Creditnota').message.body.content).not.toContain('betaalcode');
 });
 it('echte geregistreerde refund wordt als terugbetaald weergegeven, niet als te betalen',async()=>{
  await db.exec('RESET ROLE');await db.exec(`
    INSERT INTO fin_journal_entries(id,user_id,company_id,tenant_id,journal,entry_date,source,source_ref) VALUES('${id(100)}','${ADMIN}','${COMPANY}','${T}','bank','2026-12-23','bank','${id(101)}');
    INSERT INTO fin_journal_lines(user_id,company_id,tenant_id,entry_id,account,debit,credit) VALUES('${ADMIN}','${COMPANY}','${T}','${id(100)}','400110',50,0),('${ADMIN}','${COMPANY}','${T}','${id(100)}','550200',0,50);
    INSERT INTO fin_bank_tx(id,user_id,company_id,tenant_id,tx_date,amount,entry_id,bank_account) VALUES('${id(101)}','${ADMIN}','${COMPANY}','${T}','2026-12-23',-50,'${id(100)}','550200');
    UPDATE invoices SET paid_amount=-50 WHERE id='${CN}';
    INSERT INTO credit_note_allocations(credit_note_id,allocation_type,amount,bank_tx_id,idempotency_key) VALUES('${CN}','bank_refund',50,'${id(101)}','synthetic-refund');`);
  const cn=await pdfData(client(),await raw(CN));expect(cn.credit).toMatchObject({settled:0,refunded:50});const t=await text(await createInvoicePdf(cn));expect(t).toContain('Terugbetaald: EUR 50,00');expect(t).not.toContain('Terugbetaling aan de klant');
 });
 it('leesfout in allocaties stopt PDF/UBL-generatie, niet doen alsof er niets verrekend is',async()=>{await expect(pdfData(client(true),await raw(CN))).rejects.toThrow(/kon niet gelezen/);});
});
