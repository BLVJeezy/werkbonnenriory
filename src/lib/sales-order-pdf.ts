import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { embedBrandLogo, logoBox } from './brand-logo';
import { appendTermsPdf } from './terms-pdf';
import type { CompanyProfile } from './company-profile';
import { ORDER_STATUS, type SalesOrder } from './sales-orders';
const money = (n: number) => `EUR ${n.toFixed(2)}`;
/** A sales order deliberately has no invoice due date, payment reference or work-order data. */
export async function createSalesOrderPdf(order: SalesOrder, profile: CompanyProfile, companyName: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await embedBrandLogo(doc, profile);
  let page = doc.addPage([595.28, 841.89]), y = 795;
  const clean = (s: string) => [...s].map(c => { try { font.encodeText(c); return c; } catch { return '?'; } }).join('');
  const line = (text: string, size = 10, strong = false) => {
    if (y < 60) { page = doc.addPage([595.28, 841.89]); y = 795; }
    page.drawText(clean(text), { x: 48, y, size, font: strong ? bold : font, color: rgb(.12,.18,.2) }); y -= size + 7;
  };
  const wrapped = (text: string) => {
    for (const block of text.split(/\r?\n/)) {
      let current = '';
      for (const word of clean(block).split(' ')) {
        const next = current ? `${current} ${word}` : word;
        if (font.widthOfTextAtSize(next,10) > 490 && current) { line(current); current = word; } else current = next;
      }
      line(current);
    }
  };
  if (logo) { const box = logoBox(logo, 120); page.drawImage(logo, { x: 48, y: y-box.height, ...box }); y -= box.height+15; }
  line(profile.ownBrand?.name || companyName,14,true);
  line([profile.street, profile.houseNumber, profile.postalCode, profile.city].filter(Boolean).join(' '));
  line(profile.email); y -= 15;
  line('BESTELBON',22,true); line(order.number,14,true);
  line(`Besteldatum: ${order.order_date} | ${ORDER_STATUS[order.status]}`); y -= 10;
  line('KLANT',10,true); line(order.customer.name,12,true);
  line([order.customer.street, order.customer.houseNumber].filter(Boolean).join(' '));
  line([order.customer.postalCode, order.customer.city].filter(Boolean).join(' ')); y -= 15;
  for (const l of order.lines) {
    wrapped(l.description);
    line(`${l.quantity} ${l.unit} x ${money(l.unitPrice)} | ${l.vatRate}% btw | ${money(l.amount)}`); y -= 8;
  }
  line(`Subtotaal: ${money(order.net)}`); line(`Btw: ${money(order.vat)}`); line(`Totaal: ${money(order.total)}`,14,true);
  if (order.note) { y -= 10; wrapped(order.note); }
  y -= 10; line('Dit is een bestelbon, geen factuur.');
  await appendTermsPdf(doc, profile.ownBrand);
  return doc.save();
}
