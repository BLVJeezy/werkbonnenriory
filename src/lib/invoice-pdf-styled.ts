import { invoiceBalance } from '@/lib/invoice-balance';
import type { PDFDocument } from "pdf-lib";
import QRCode from "qrcode";
import { companyStreetLine, DEFAULT_COMPANY_PROFILE } from "./company-profile";
import { invoiceTaxGroups } from "./contract-billing";
import { groupInvoiceLines } from "./invoice";
import type { InvoicePdfData } from "./invoice-pdf";
import { invoicePaymentReference } from "./invoice-payment-reference";
import { invoiceVatNotices } from "./invoice-vat-notices";
import { splitLineText } from "./line-text";
import type { PdfTheme } from "./pdf-theme";
import { buildSepaQr } from "./sepa-qr";
import { creditSummary } from "./credit-note-document";
import { serviceLabel, serviceOrderText, serviceText } from "./service-date";

const W = 595.28, H = 841.89, M = 48;
const date = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("nl-BE", { day: "2-digit", month: "2-digit", year: "numeric" });
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Factuur of creditnota in de eigen huisstijl van een bedrijf: briefhoofding met logo, afzender en klant naast elkaar,
 * tabel, totaalbalk en betaalvak. Zelfde gegevens en regels als de standaardfactuur; alleen de opmaak verschilt.
 */
export async function drawStyledInvoice(doc: PDFDocument, d: InvoicePdfData, t: PdfTheme): Promise<void> {
  const { font, bold, italic, pr, money } = t;
  const profile = d.company.profile ?? DEFAULT_COMPANY_PROFILE;
  const own = profile.ownBrand;
  const wrap = (text: string, size: number, width: number, f = font) => {
    const out: string[] = [];
    for (const block of text.split(/\r?\n/)) {
      let cur = "";
      for (const w of pr(block).split(" ")) { const n = cur ? `${cur} ${w}` : w; if (f.widthOfTextAtSize(n, size) > width && cur) { out.push(cur); cur = w; } else cur = n; }
      out.push(cur);
    }
    return out;
  };
  let page = doc.addPage([W, H]);
  let y = t.chrome(page, true);
  const ensure = (h: number) => { if (y - h < 64) { page = doc.addPage([W, H]); y = t.chrome(page, false); } };
  const left = (s: string, x: number, yy: number, size: number, f = font, color = t.text) => page.drawText(pr(s), { x, y: yy, size, font: f, color });
  const right = (s: string, x: number, yy: number, size: number, f = font, color = t.text) => page.drawText(pr(s), { x: x - f.widthOfTextAtSize(pr(s), size), y: yy, size, font: f, color });

  const raw = (d.title ?? "FACTUUR").trim();
  const title = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
  const isInvoice = title === "Factuur";
  y = t.titleBlock(page, title, [[`${title}nummer`, d.number], [isInvoice ? "Factuurdatum" : "Datum", date(d.issueDate)], ...(d.service ? [[serviceLabel(d.service), serviceText(d.service)] as [string, string]] : []), ...(d.total >= 0 && d.credit === undefined ? [["Vervaldatum", date(d.dueDate)] as [string, string]] : [])]);
  const credit = d.total < 0 || d.credit !== undefined ? creditSummary(d.total, d.credit) : null;

  // Afzender en klant naast elkaar
  const colW = 230, cx = 314;
  left("VAN", M, y, 9, bold, t.bar);
  left(`${title.toUpperCase()} AAN`, cx, y, 9, bold, t.bar);
  const trade = own?.style?.tradeName || d.company.name;
  const from = [
    trade !== d.company.name ? d.company.name : "",
    companyStreetLine(profile),
    [`${profile.postalCode} ${profile.city}`.trim(), /^BE/i.test(d.company.vat) ? "België" : ""].filter(Boolean).join(", "),
    d.company.vat ? `BTW: ${d.company.vat}` : "",
    own?.style?.rpr ? `RPR: ${own.style.rpr}` : "",
    profile.email,
  ].filter(Boolean);
  const c = d.customer;
  const to = [
    c.street ? `${c.street} ${c.houseNumber ?? ""}`.trim() : c.address ?? "",
    [c.postalCode, c.city].filter(Boolean).join(" "),
    c.vatNumber ? `BTW: ${c.vatNumber}` : "",
    c.siteAddress ? `Werfadres: ${c.siteAddress}` : "",
  ].filter(Boolean).flatMap((l) => wrap(l, 9, colW));
  const toName = wrap(c.name, 11, colW, bold);
  let fromEnd = y - 34;
  left(trade, M, y - 18, 13, bold, t.ink);
  from.flatMap((l) => wrap(l, 9, colW)).forEach((l, i, all) => { page.drawText(l, { x: M, y: y - 34 - i * 13, size: 9, font, color: t.text }); if (i === all.length - 1) fromEnd = y - 34 - i * 13; });
  toName.forEach((l, i) => page.drawText(l, { x: cx, y: y - 18 - i * 14, size: 11, font: bold, color: t.ink }));
  const toTop = y - 34 - (toName.length - 1) * 14;
  to.forEach((l, i) => page.drawText(l, { x: cx, y: toTop - i * 13, size: 9, font, color: t.text }));
  y = Math.min(fromEnd, toTop - Math.max(0, to.length - 1) * 13) - 42;

  // Eigen herkenbaar blok; geen referentie tussen klantnaam, adres en btw-nummer.
  const perOrder = d.service ? serviceOrderText(d.service) : "";
  const referenceLines = [d.reference ?? `Betreft werkbon #${d.workOrderNumber}`, perOrder].filter(Boolean).flatMap((s) => wrap(s, 10.5, W - 2 * M - 24, bold));
  const referenceHeight = 30 + referenceLines.length * 14;
  ensure(referenceHeight + 40);
  page.drawRectangle({ x: M, y: y - referenceHeight, width: W - 2 * M, height: referenceHeight, color: t.panel });
  page.drawRectangle({ x: M, y: y - referenceHeight, width: 3, height: referenceHeight, color: t.accent });
  left("REFERENTIE", M + 12, y - 14, 8, bold, t.muted);
  referenceLines.forEach((line, index) => page.drawText(line, { x: M + 12, y: y - 30 - index * 14, size: 10.5, font: bold, color: t.ink }));
  y -= referenceHeight + 28;

  // Tabel
  const cols = { desc: M + 12, qty: W - M - 215, price: W - M - 110, amt: W - M - 12 };
  const head = () => {
    page.drawRectangle({ x: M, y: y - 10, width: W - 2 * M, height: 28, color: t.bar });
    left("Omschrijving", cols.desc, y, 8.5, bold, t.white);
    right("Aantal", cols.qty, y, 8.5, bold, t.white);
    right("Eenheidsprijs", cols.price, y, 8.5, bold, t.white);
    right("Bedrag", cols.amt, y, 8.5, bold, t.white);
    y -= 29;
  };
  head();
  let row = 0;
  for (const sec of groupInvoiceLines(d.lines)) {
    if (sec.title) {
      const ts = wrap(sec.title, 10, cols.qty - cols.desc - 50, bold);
      const th = ts.length * 14 + 12;
      ensure(th);
      ts.forEach((s, j) => page.drawText(s, { x: cols.desc, y: y - j * 14, size: 10, font: bold, color: t.ink }));
      right(money(sec.subtotal), cols.amt, y, 10, bold, t.ink);
      y -= th;
    }
    for (const l of sec.lines) {
      const x = cols.desc + (sec.title ? 12 : 0);
      const w = cols.qty - 50 - x;
      const { title: name, detail } = splitLineText(l.description);
      const meta = [l.vatRate !== undefined && own?.vatExempt !== true ? `btw ${l.vatRate}%` : "", l.discount ? `korting ${l.discount}%` : ""].filter(Boolean).join(" · ");
      const tl = wrap(name, 10, w, bold);
      const dl = detail ? wrap(detail, 8.5, w) : [];
      const h = tl.length * 13 + (meta ? 11 : 0) + (dl.length ? 3 + dl.length * 11 : 0) + 17;
      ensure(h);
      if (row++ % 2 === 1) page.drawRectangle({ x: M, y: y - h + 19, width: W - 2 * M, height: h, color: t.soft });
      tl.forEach((s, j) => page.drawText(s, { x, y: y - j * 13, size: 10, font: bold, color: t.text }));
      let ty = y - tl.length * 13;
      if (meta) { left(meta, x, ty, 8, font, t.muted); ty -= 11; }
      dl.forEach((s, j) => page.drawText(s, { x, y: ty - 3 - j * 11, size: 8.5, font, color: t.muted }));
      right(`${l.quantity.toLocaleString("nl-BE")}${l.unit && l.unit !== "st" ? ` ${l.unit}` : ""}`, cols.qty, y, 10);
      if (!sec.hidePrice) { right(money(l.originalUnitPrice ?? l.unitPrice), cols.price, y, 10); right(money(l.amount), cols.amt, y, 10); }
      y -= h;
    }
  }
  if (!d.lines.length) { left("Geen aanrekenbare posten.", cols.desc, y, 10, font, t.muted); y -= 24; }
  page.drawLine({ start: { x: M, y: y + 18 }, end: { x: W - M, y: y + 18 }, thickness: 0.65, color: t.line });

  // Totalen
  y -= 6;
  const exempt = own?.vatExempt === true;
  const tx = W - M - 232;
  const tot = (label: string, value: string) => { ensure(18); left(label, tx, y, 9.5); right(value, cols.amt, y, 9.5); y -= 17; };
  ensure(110);
  tot(exempt ? "Subtotaal" : "Subtotaal excl. btw", money(d.net));
  if (exempt) tot("BTW (vrijgesteld)", money(0));
  else if (d.lines.some((l) => l.vatRate !== undefined)) for (const g of invoiceTaxGroups(d.lines, d.vatRate)) tot(`BTW ${g.rate}%`, money(g.vat));
  else tot(`BTW ${d.vatRate}%`, money(d.vat));
  const open = invoiceBalance(d.total, d.paidAmount);
  const partly = d.total > 0 && d.paidAmount > 0.005 && open > 0.005;
  if (partly) { tot(exempt ? "Totaal" : "Totaal incl. btw", money(d.total)); tot("Reeds betaald", `- ${money(d.paidAmount)}`); }
  ensure(52);
  page.drawRectangle({ x: tx - 12, y: y - 28, width: W - M - tx + 12, height: 40, color: t.bar });
  left(partly ? "Nog te betalen" : credit ? "Creditbedrag" : open <= 0.005 ? "Totaal" : "Totaal te betalen", tx, y - 12, 10.5, bold, t.white);
  right(money(partly ? open : d.total), cols.amt, y - 14, 15, bold, t.white);
  y -= 50;

  if (d.note?.trim()) {
    const nl = wrap(d.note.trim(), 9.5, W - 2 * M);
    ensure(20 + nl.length * 13);
    left("UITLEG", M, y, 9, bold, t.bar);
    y -= 15;
    for (const line of nl) { ensure(13); page.drawText(line, { x: M, y, size: 9.5, font, color: t.text }); y -= 13; }
    y -= 6;
  }
  for (const notice of invoiceVatNotices(d)) {
    const lines = wrap(notice.text, 8.5, W - 2 * M, italic);
    ensure(18 + lines.length * 12);
    if (!exempt) { left(notice.title, M, y, 9, bold, t.ink); y -= 14; }
    for (const line of lines) { ensure(12); page.drawText(line, { x: M, y, size: 8.5, font: italic, color: t.muted }); y -= 12; }
    y -= 6;
  }

  // Betaalgegevens
  const reference = invoicePaymentReference(d.number);
  const due = !credit && d.total > 0 && open > 0.005;
  const qr = due && d.company.iban
    ? await doc.embedPng(await QRCode.toDataURL(buildSepaQr({ serviceName: d.company.name, iban: d.company.iban, bic: d.company.bic, amount: open, reference: d.number }), { width: 320, margin: 2, errorCorrectionLevel: "M" }))
    : null;
  const rows: [string, string][] = due
    ? ([["IBAN", d.company.iban ?? ""], ["BIC", d.company.bic ?? ""], ["Begunstigde", d.company.name], ["Mededeling", reference], ["Te betalen vóór", date(d.dueDate)], ...(partly ? [["Bedrag", money(open)]] : [])] as [string, string][]).filter(([, v]) => v)
    : credit
      // Geen betaalgegevens en geen belofte van terugbetaling: alleen het creditbedrag en wat werkelijk geregistreerd is.
      ? [...credit.rows.map(([label, value]) => [label, pr(value)] as [string, string]), ["", credit.closing]]
      : [["Reeds betaald", money(d.paidAmount)], ["Mededeling", reference]];
  const boxH = Math.max(36 + rows.length * 14, qr ? 100 : 0);
  ensure(boxH + 16);
  y -= 4;
  page.drawRectangle({ x: M, y: y - boxH, width: W - 2 * M, height: boxH, color: t.panel });
  left(credit ? "VERREKENING" : "BETAALGEGEVENS", M + 14, y - 20, 9, bold, t.bar);
  rows.forEach(([label, value], i) => {
    if (!label) { left(value, M + 14, y - 38 - i * 14, 9, font, t.text); return; }
    left(label, M + 14, y - 38 - i * 14, 9, font, t.muted); left(value, M + (due ? 128 : credit ? 230 : 170), y - 38 - i * 14, 9, bold, t.ink);
  });
  if (qr) page.drawImage(qr, { x: W - M - 94, y: y - boxH + (boxH - 80) / 2, width: 80, height: 80 });
  y -= boxH + 22;

  const thanks = own?.style?.thanks, slogan = own?.style?.slogan;
  // De slotgroet staat alleen onderaan als er plaats is; ze krijgt nooit een eigen pagina.
  if ((thanks || slogan) && y - 24 >= 58) {
    const mid = (s: string, size: number, f: typeof font, color: typeof t.ink) => { const v = pr(s); page.drawText(v, { x: (W - f.widthOfTextAtSize(v, size)) / 2, y, size, font: f, color }); };
    if (thanks) { mid(thanks, 12, italic, t.ink); y -= 19; }
    if (slogan) { mid(slogan, 10, font, t.accent); y -= 16; }
  }
}
