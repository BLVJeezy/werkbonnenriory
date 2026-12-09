/**
 * Stap B4 — referenties van de huidige uitvoer.
 *
 * Elke documentsoort en mail waarin vaste Riory-gegevens staan (adres, btw-nummer, mailadres,
 * website, naam) wordt hier met verzonnen gegevens aangemaakt en vergeleken met de bewaarde
 * referentie in src/test/references. Mails en elektronische facturen: teken voor teken. Pdf's:
 * alle tekst met plaats en lettergrootte, per pagina.
 *
 * De referenties zijn vastgelegd VÓÓR de vaste teksten naar de bedrijfsgegevens verwijzen. Een
 * verschil betekent dat een document voor Riory verandert: dat is nooit een reden om de referentie
 * te vernieuwen zonder uitdrukkelijk akkoord van de eigenaar.
 * Vernieuwen (alleen na akkoord): UPDATE_COMPANY_REFERENCES=1 bunx vitest run src/test/company-text-references.test.ts
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { purchaseUbl } from "@/lib/accountant-package";
import { supplierFooterLine } from "@/lib/company-id";
import { companyProfile, loadCompanyProfile } from "@/lib/company-profile";
import { createContractPdf, type ContractPdfData } from "@/lib/contract-pdf";
import type { InvoiceCustomer, InvoiceLine } from "@/lib/invoice";
import { createInvoicePdf, type InvoicePdfData } from "@/lib/invoice-pdf";
import { invoiceUbl } from "@/lib/invoice-ubl";
import { brandedMailHtml } from "@/lib/mail-html";
import { createReminderPdf } from "@/lib/payment-reminder-pdf";
import { buildReminder, type ReminderInvoice } from "@/lib/payment-reminders";
import { peppolTestInvoiceData, peppolTestInvoiceUbl } from "@/lib/peppol-test-invoice";
import { createQuotePdf, type QuotePdfData } from "@/lib/quote-pdf";
import { werkbonMailData } from "@/lib/werkbon-mail";
import { createWerkbonPdf, werkbonPdfMessage } from "@/lib/werkbon-pdf";

const DIR = "src/test/references";
const UPDATE = process.env["UPDATE_COMPANY_REFERENCES"] === "1";

function compare(name: string, actual: string) {
  const file = join(DIR, name);
  if (UPDATE) writeFileSync(file, actual);
  expect(existsSync(file), `referentie ${name} ontbreekt`).toBe(true);
  expect(actual).toBe(readFileSync(file, "utf8"));
}

/** Alle tekst van een pdf met plaats (x, y) en lettergrootte, per pagina. Lange pagina's met enkel de
 *  algemene voorwaarden worden als controlegetal bewaard (elk gewijzigd teken geeft een ander getal),
 *  met daaronder leesbaar de regels waarin bedrijfsgegevens staan. */
async function pdfLayout(bytes: Uint8Array): Promise<string> {
  const { getDocumentProxy } = await import("unpdf");
  const doc = await getDocumentProxy(new Uint8Array(bytes));
  const out: string[] = [`paginas=${doc.numPages}`];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const lines: string[] = [];
    for (const item of content.items) {
      if (!("str" in item) || !item.str) continue;
      const t = item.transform as number[];
      lines.push(`${(t[4] ?? 0).toFixed(1)}\t${(t[5] ?? 0).toFixed(1)}\t${Math.hypot(t[0] ?? 0, t[1] ?? 0).toFixed(1)}\t${item.str}`);
    }
    const text = lines.join("\n");
    if (lines.length <= 60) out.push(`--- pagina ${n}`, text);
    else out.push(`--- pagina ${n}: ${lines.length} tekstdelen, sha256 ${createHash("sha256").update(text).digest("hex")}`, ...lines.filter((l) => /Natveld|0840|riory|Bilzen/i.test(l)));
  }
  return `${out.join("\n")}\n`;
}

// Uitsluitend verzonnen gegevens.
const company = { name: "Riory bv", vat: "BE0840931404", iban: "BE68539007547034", bic: "GKCCBEBB" };
const customer: InvoiceCustomer = { name: "Testklant Voorbeeld", address: "Voorbeeldstraat 12, 3500 Hasselt", siteAddress: null, vatNumber: null, email: "klant@example.test", street: "Voorbeeldstraat", houseNumber: "12", postalCode: "3500", city: "Hasselt" };
const businessCustomer: InvoiceCustomer = { ...customer, name: "Voorbeeld Bouw bv", vatNumber: "BE0123456749" };
const lines: InvoiceLine[] = [
  { description: "Ontstopping afvoer keuken", quantity: 1.5, unit: "uur", unitPrice: 90, amount: 135, vatRate: 6 },
  { description: "Verplaatsing heen en terug", quantity: 40, unit: "km", unitPrice: 1, amount: 40, vatRate: 6 },
];
const invoice: InvoicePdfData = { number: "F2026-0999", issueDate: "2026-11-02", dueDate: "2026-11-16", workOrderNumber: 4242, customer, lines, vatRate: 6, net: 175, vat: 10.5, total: 185.5, paidAmount: 0, company, terms: null };
const creditNote: InvoicePdfData = { ...invoice, number: "F2026-1000", title: "CREDITNOTA", reference: "Creditnota bij factuur F2026-0999", lines: lines.map((l) => ({ ...l, amount: -l.amount, unitPrice: -l.unitPrice })), net: -175, vat: -10.5, total: -185.5 };
const quote: QuotePdfData = { number: "OFF-2026-0999", issueDate: "2026-11-02", validUntil: "2026-12-02", customer, lines, vatRate: 6, net: 175, vat: 10.5, total: 185.5, company, terms: null, intro: "Zoals besproken ontvangt u hierbij onze offerte." };
const contract: ContractPdfData = {
  number: "2026/00999", name: "Onderhoud regenput", date: "2026-11-02", startDate: "2027-01-15", repeatEvery: 12, repeatUnit: "maand", description: "Jaarlijkse reiniging.",
  company: { name: "Riory BV", vat: "BE0840931404", address: "Natveld 47, 3740 Bilzen", kmRate: 1 },
  customer: { name: "Testklant Voorbeeld", address: "Voorbeeldstraat 12, 3500 Hasselt", vatNumber: null, email: "klant@example.test" },
  lines: [{ description: "Reiniging regenput", quantity: 1, unit: "St", unitPrice: 150, discount: 0, vatRate: 6 }],
};
const werkbon = werkbonMailData({ number: 4242, customer_name: "Testklant Voorbeeld", address: "Voorbeeldstraat 12", description: "Afvoer ontstopt en gecontroleerd", signed_at: "2026-11-02T09:30:00Z", signed_name: "Testklant Voorbeeld", distance_km: 20, warranty: false, vat_number: null }, "Ontstopping", 5400, [{ name: "Buis", quantity: 2, unit: "m" }]);
const reminderInvoice = (c: InvoiceCustomer): ReminderInvoice => ({ id: "00000000-0000-4000-8000-000000000999", number: "F2026-0999", issue_date: "2026-09-01", due_date: "2026-09-15", total: 185.5, paid_amount: 0, kind: "factuur", customer: c, lines: [{ description: "Ontstopping afvoer keuken" }], pdf_sent_at: "2026-09-01T10:00:00Z" });
const reminder = (stage: 1 | 2 | 3, debtorKind: "consumer" | "business") => buildReminder({
  invoice: reminderInvoice(debtorKind === "business" ? businessCustomer : customer), creditAmount: 0, stage, debtorKind, today: "2026-11-02", termsAccepted: true, undisputed: true,
  history: stage === 1 ? [] : [1, 2].slice(0, stage - 1).map((s) => ({ stage: s, status: "accepted", sent_at: s === 1 ? "2026-09-21T09:00:00Z" : "2026-10-12T09:00:00Z", document: { debtorKind } })),
  companyName: company.name, companyVat: company.vat, iban: company.iban,
});

describe("B4 — huidige uitvoer met vaste Riory-gegevens blijft exact gelijk", () => {
  it("werkbon-pdf", async () => compare("werkbon.pdf.txt", await pdfLayout(await createWerkbonPdf(werkbon))));
  it("werkbonmail", () => {
    const m = werkbonPdfMessage(werkbon, "klant@example.test", "PDF", "https://werkbonnen.riory.be/document/voorbeeld", { url: "https://werkbonnen.riory.be/werkbon-tekenen/voorbeeld", code: "123456" });
    compare("werkbon.mail.json", `${JSON.stringify({ ...m, attachments: m.attachments.map((a) => a.name) }, null, 2)}\n`);
  });
  it("factuur-pdf", async () => compare("factuur.pdf.txt", await pdfLayout(await createInvoicePdf(invoice))));
  it("creditnota-pdf", async () => compare("creditnota.pdf.txt", await pdfLayout(await createInvoicePdf(creditNote))));
  it("offerte-pdf", async () => compare("offerte.pdf.txt", await pdfLayout(await createQuotePdf(quote))));
  it("contract-pdf met het adres uit de instellingen", async () => compare("contract.pdf.txt", await pdfLayout(await createContractPdf(contract))));
  it("contract-pdf zonder adres (reservewaarde)", async () => compare("contract-reserve.pdf.txt", await pdfLayout(await createContractPdf({ ...contract, company: { name: "", vat: "" } }))));
  it("betalingsherinnering 1 (bedrijf): tekst en pdf", async () => {
    const d = reminder(1, "business");
    compare("herinnering-1.txt", `${d.subject}\n\n${d.body}\n`);
    compare("herinnering-1.pdf.txt", await pdfLayout(await createReminderPdf(d)));
  });
  it("ingebrekestelling (particulier): tekst en pdf", async () => {
    const d = reminder(3, "consumer");
    compare("herinnering-3.txt", `${d.subject}\n\n${d.body}\n`);
    compare("herinnering-3.pdf.txt", await pdfLayout(await createReminderPdf(d)));
  });
  it("klantmail in huisstijl, met het standaard contactadres en met een ander contactadres", () => {
    const text = "Beste klant,\n\nHierbij uw document.\nhttps://werkbonnen.riory.be/document/voorbeeld\n\nMet vriendelijke groeten,\nRiory";
    compare("klantmail.html", brandedMailHtml(text));
    compare("klantmail-factuur.html", brandedMailHtml(text, "boekhouding@riory.be"));
  });
  it("voettekst op facturen, offertes en contracten", () => {
    compare("voettekst.txt", `${supplierFooterLine({ name: "Riory bv", vat: "BE0840931404" })}\n${supplierFooterLine({ name: "Riory BV", vat: "BE0840931404" })}\n`);
  });
  it("elektronische factuur en creditnota (Peppol)", () => {
    compare("factuur.ubl.xml", invoiceUbl(invoice, { senderId: "0208:0840931404", receiverId: null, pdfBase64: "UERG" }));
    compare("factuur-bedrijf.ubl.xml", invoiceUbl({ ...invoice, customer: businessCustomer, vatRate: 0, vat: 0, total: 175, lines: lines.map((l) => ({ ...l, vatRate: 0 })) }, { senderId: "0208:0840931404", receiverId: "0208:0123456749", pdfBase64: "UERG" }));
    compare("creditnota.ubl.xml", invoiceUbl(creditNote, { senderId: "0208:0840931404", receiverId: null, pdfBase64: "UERG", creditNote: true }));
  });
  it("aankoopfactuur voor de boekhouder (Riory als koper)", () => {
    compare("aankoop.ubl.xml", purchaseUbl({ supplier_name: "Voorbeeld Leverancier nv", supplier_vat: "BE0123456749", supplier_iban: "BE71096123456769", invoice_number: "VL-2026-77", invoice_date: "2026-11-02", due_date: "2026-12-02", kind: "factuur", net: 100, vat: 21, total: 121, payment_ref: null, lines: [{ description: "Materiaal", quantity: 1, unitPrice: 100, amount: 100, vatRate: 21, vat: 21 }] }, { name: "Riory BV", vat: "BE0840931404" }));
  });
  it("Peppol-testfactuur", () => {
    const data = peppolTestInvoiceData(company, "2026-11-02");
    compare("peppol-test.json", `${JSON.stringify(data, null, 2)}\n`);
    compare("peppol-test.ubl.xml", peppolTestInvoiceUbl(data, "0208:0840931404", "0208:0840931404", "UERG"));
  });
});

// Tegenproef: de vergelijking hierboven mag niet slagen omdat er niets is aangesloten.
const moved = companyProfile({ company_street: "Proefstraat", company_house_number: "9", company_postal_code: "9999", company_city: "Proefstad", company_email: "proef@example.test", company_website: "www.example.test" });
const withMoved = { ...company, profile: moved };

describe("B4 — aangesloten documenten volgen de bedrijfsgegevens", () => {
  it("pdf's tonen het gewijzigde adres, mailadres en de website, en nergens nog de oude", async () => {
    const pdfs = [
      await createWerkbonPdf(werkbon, [], moved),
      await createInvoicePdf({ ...invoice, company: withMoved }),
      await createQuotePdf({ ...quote, company: withMoved }),
      await createContractPdf({ ...contract, company: { ...contract.company, profile: moved } }),
    ];
    for (const bytes of pdfs) {
      const first = (await pdfLayout(bytes)).split("--- pagina 2")[0] ?? "";
      expect(first).toContain("Proefstraat 9, 9999 Proefstad");
      expect(first).toContain("proef@example.test");
      expect(first).toContain("www.example.test");
      expect(first).not.toMatch(/info@riory\.be|www\.riory\.be/);
    }
    // Het contract houdt het adres dat de aanroeper meegeeft in het partijenblok; alleen de voettekst volgt.
    for (const bytes of pdfs.slice(0, 3)) expect((await pdfLayout(bytes)).split("--- pagina 2")[0]).not.toContain("Natveld");
  });

  it("elektronische facturen en herinneringen volgen mee", () => {
    const xml = invoiceUbl({ ...invoice, company: withMoved }, { senderId: "0208:0840931404", receiverId: null, pdfBase64: "UERG" });
    expect(xml).toContain("<cbc:StreetName>Proefstraat 9</cbc:StreetName><cbc:CityName>Proefstad</cbc:CityName><cbc:PostalZone>9999</cbc:PostalZone>");
    expect(xml).not.toContain("Natveld");
    const purchase = purchaseUbl({ supplier_name: "Voorbeeld Leverancier nv", supplier_vat: "BE0123456749", supplier_iban: null, invoice_number: "VL-1", invoice_date: "2026-11-02", due_date: null, kind: "factuur", net: 100, vat: 21, total: 121, lines: [] }, { name: "Riory BV", vat: "BE0840931404", profile: moved });
    expect(purchase).toContain("Proefstraat 9");
    expect(purchase).not.toContain("Natveld");
    const d = buildReminder({ invoice: reminderInvoice(customer), creditAmount: 0, stage: 1, debtorKind: "consumer", today: "2026-11-02", termsAccepted: true, undisputed: true, history: [], companyName: company.name, companyVat: company.vat, iban: company.iban, companyProfile: moved });
    expect(d.body).toContain("Proefstraat 9, 9999 Proefstad");
    expect(d.body).toContain("proef@example.test");
    expect(d.body).not.toMatch(/Natveld|info@riory\.be|www\.riory\.be/);
  });

  it("een leeg veld of een mislukte lezing valt terug op de huidige Riory-waarden", async () => {
    const current = companyProfile(null);
    expect(companyProfile({ company_street: "  ", company_email: null })).toEqual(current);
    const failing = { from: () => { throw new Error("geen verbinding"); } };
    expect(await loadCompanyProfile(failing)).toEqual(current);
    const empty = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) };
    expect(await loadCompanyProfile(empty)).toEqual(current);
  });

  it("de aangesloten opmaakbestanden bevatten het adres niet meer als vaste tekst", () => {
    for (const f of ["company-id.ts", "werkbon-pdf.ts", "invoice-ubl.ts", "accountant-package.ts", "payment-reminders.ts"]) {
      expect(readFileSync(join("src/lib", f), "utf8"), f).not.toMatch(/Natveld/);
    }
  });
});
