import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { createSalesOrderPdf } from './sales-order-pdf';
import { companyProfile } from './company-profile';
import { salesOrderSchema } from './sales-orders';
it('maakt een bestelbon zonder factuur- of interventiegegevens met het eigen bedrijf', async () => {
  const order = salesOrderSchema.parse({ id:'1',customer_id:'2',number:'B-2026-00001',order_date:'2026-12-18',customer:{ name:'Klant',street:'Straat',houseNumber:'1',postalCode:'3740',city:'Bilzen',vatNumber:null,email:null },lines:[{ description:'Geschenk',quantity:3,unit:'st',unitPrice:10,amount:30,vatRate:21 }],net:30,vat:6.3,total:36.3,status:'concept',note:'',created_at:'2026-12-18' });
  const bytes = await createSalesOrderPdf(order,companyProfile({ profile_fallback:false,company_name:'Testbedrijf' }),'Testbedrijf');
  const doc = await PDFDocument.load(bytes);
  expect(doc.getPageCount()).toBe(1); expect(doc.getPage(0).getWidth()).toBeCloseTo(595.28);
});
