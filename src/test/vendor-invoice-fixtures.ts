/** A fictional Lovable-style invoice drawn as a real PDF. No real invoice was opened to make this. */
import { PDFDocument, StandardFonts } from "pdf-lib";

export type InvoiceOpts = {
  number?: string; issued?: string; vendor?: string; billName?: string; billVat?: string | null; symbol?: string;
  rows?: [string, string, string, string][]; subtotal?: string; taxLine?: [string, string] | null; total?: string; due?: string; paid?: string | null;
  reverse?: boolean; title?: string;
};
export async function vendorInvoicePdf(o: InvoiceOpts = {}): Promise<Uint8Array> {
  const s = o.symbol ?? "€";
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  let y = 800;
  const t = (text: string, x = 40) => page.drawText(text, { x, y, size: 9, font });
  const line = (...cells: [string, number][]) => { cells.forEach(([text, x]) => t(text, x)); y -= 14; };
  line([o.title ?? "Invoice", 40]);
  line(["Invoice number", 40], [o.number ?? "TESTABCD-0007", 140]);
  line(["Date of issue", 40], [o.issued ?? "November 3, 2026", 140]);
  line(["Date due", 40], ["November 3, 2026", 140]);
  y -= 8;
  line([o.vendor ?? "Lovable Labs Incorporated", 40], ["Bill to", 320]);
  line(["Fictional Street 1", 40], [o.billName ?? "Fictief Bedrijf BV", 320]);
  line(["Example City, United States", 40], ["Voorbeeldstraat 1, 3740 Bilzen, Belgium", 320]);
  if (o.billVat !== null) line(["", 40], [`BE VAT ${o.billVat ?? "BE0123456749"}`, 320]);
  y -= 8;
  line([`${s}25.00 due November 3, 2026`, 40]);
  y -= 8;
  line(["Description", 40], ["Qty", 320], ["Unit price", 380], ["Amount", 480]);
  for (const [d, q, u, a] of o.rows ?? [["Pro plan", "1", `${s}25.00`, `${s}25.00`]]) line([d, 40], [q, 320], [u, 380], [a, 480]);
  y -= 6;
  line(["Subtotal", 380], [o.subtotal ?? `${s}25.00`, 480]);
  if (o.taxLine) line([o.taxLine[0], 380], [o.taxLine[1], 480]);
  line(["Total", 380], [o.total ?? `${s}25.00`, 480]);
  if (o.paid !== null) line(["Amount paid", 380], [o.paid ?? `${s}25.00`, 480]);
  line(["Amount due", 380], [o.due ?? `${s}0.00`, 480]);
  y -= 8;
  if (o.reverse !== false) line(["Tax to be paid on reverse charge basis", 40]);
  return doc.save();
}
