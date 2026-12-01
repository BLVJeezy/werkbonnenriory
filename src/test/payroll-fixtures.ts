/** Entirely fictional payroll documents, drawn as real PDFs so the tests go through the real text extraction. */
import { PDFDocument, StandardFonts } from "pdf-lib";

export type FixRow = { ids: string[]; name: string; nameLine2?: string; amount: string; memo: string; iban: string; street: string; bic: string; city: string };
// Fictional people; the IBANs are well-formed test numbers that belong to nobody we know.
export const ROWS: FixRow[] = [
  { ids: ["000101", "0007"], name: "Testpersoon Één", amount: "2.134,56", memo: "/A/ Betaling loon", iban: "BE68 5390 0754 7034", street: "Voorbeeldstraat 1", bic: "GKCCBEBB", city: "3740 Bilzen" },
  { ids: ["000102", "0008"], name: "Testpersoon Twee-Van Den Zeer Lange", nameLine2: "Achternaam", amount: "987,00", memo: "/A/ Betaling loon", iban: "NL91 ABNA 0417 1643 00", street: "Proefweg 22 bus 3", bic: "ABNANL2A", city: "6211 AB Maastricht" },
  { ids: ["000103", "0009"], name: "Testpersoon Drie", amount: "1.050,10", memo: "+++090/9337/55493+++", iban: "BE71 0961 2345 6769", street: "Fictielaan 5", bic: "GKCCBEBB", city: "3500 Hasselt" },
];
export const TOTAL = "4.171,66";
export type Cols = { ids: number; name: number; amount: number; memo: number; address: number };
export const COLS: Cols = { ids: 30, name: 110, amount: 330, memo: 420, address: 300 };

export async function orderListPdf(opts: { rows?: FixRow[]; cols?: Cols; perPage?: number; total?: string | null; count?: number | null; runId?: string | null; title?: string; printStamp?: boolean } = {}): Promise<Uint8Array> {
  const rows = opts.rows ?? ROWS, c = opts.cols ?? COLS, perPage = opts.perPage ?? 12;
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pageCount = Math.max(1, Math.ceil(rows.length / perPage));
  for (let p = 0; p < pageCount; p++) {
    const page = doc.addPage([595, 842]);
    const t = (s: string, x: number, y: number) => page.drawText(s, { x, y, size: 8, font });
    let y = 800;
    t(opts.title ?? "OPDRACHTENLIJST", 240, y); y -= 20;
    t("Opdrachtgever:", 30, y); t("000123 Fictief Bedrijf BV", 110, y); y -= 12;
    if (opts.runId !== null) { t("Nr.uitbetaling:", 30, y); t(opts.runId ?? "2026110042", 110, y); } y -= 12;
    t("IBAN-nummer:", 30, y); t("BE32 1234 5678 9002", 110, y); t("BIC", 300, y); t("GEBABEBB", 330, y); y -= 20;
    t("Nr.", c.ids, y); t("Naam begunstigde", c.name, y); t("Bedrag EUR", c.amount, y); t("Mededeling", c.memo, y); y -= 10;
    t("IBAN-nr.", c.ids, y); t("Adres begunstigde", c.address, y); t("Opmerking", c.memo, y); y -= 10;
    t("BIC", c.ids, y); t("Lokaliteit begunstigde", c.address, y); y -= 16;
    for (const r of rows.slice(p * perPage, (p + 1) * perPage)) {
      r.ids.forEach((id, i) => t(id, c.ids + i * 36, y)); t(r.name, c.name, y); t(r.amount, c.amount, y); t("EUR", c.amount + 45, y); t(r.memo, c.memo, y); y -= 10;
      if (r.nameLine2) { t(r.nameLine2, c.name, y); y -= 10; }
      t(r.iban, c.ids, y); t(r.street, c.address, y); y -= 10;
      t(r.bic, c.ids, y); t(r.city, c.address, y); y -= 14;
    }
    if (p === pageCount - 1 && opts.total !== null) {
      t("Totaal bedrag:", 230, y - 6); t(opts.total ?? TOTAL, 330, y - 6); t("EUR", 375, y - 6);
      if (opts.count !== null) t(`(${String(opts.count ?? rows.length).padStart(5, "0")} Posten)`, 420, y - 6);
    }
    if (opts.printStamp !== false) t(`Pagina: ${p + 1}   01/12/2026 08:15`, 440, 30);
  }
  return doc.save();
}

export type SlipPage = { employerNo?: string | null; workerNo?: string | null; period?: string | null; heading?: string; extra?: string[] };
export const slip = (workerNo: string, period = "01/11/2026 - 30/11/2026", employerNo = "000123"): SlipPage => ({ employerNo, workerNo, period });

export async function payslipPdf(pages: SlipPage[], meta = true): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (meta) { doc.setTitle("Batch loonbrieven alle medewerkers"); doc.setAuthor("Fictief Sociaal Secretariaat"); }
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const s of pages) {
    const page = doc.addPage([595, 842]);
    const t = (str: string, x: number, y: number) => page.drawText(str, { x, y, size: 9, font });
    t(s.heading ?? "LOONBRIEF", 250, 800);
    if (s.period) t(`Periode ${s.period}`, 30, 770);
    if (s.employerNo && s.workerNo) { t(`Nr.Wg. ${s.employerNo}`, 30, 755); t(`Nr.Wn. ${s.workerNo}`, 160, 755); }
    else if (s.workerNo) t(`Nr.Wn. ${s.workerNo}`, 160, 755);
    t("Testpersoon Fictief", 30, 735); t("Voorbeeldstraat 1, 3740 Bilzen", 30, 723);
    (s.extra ?? []).forEach((line, i) => t(line, 30, 690 - i * 12));
  }
  return doc.save();
}
