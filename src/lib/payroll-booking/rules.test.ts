import { describe, expect, it } from "vitest";
import { isBalanced } from "../boekhouding";
import { CHART, DEPARTMENTS, DETAILED_LINES, EMPLOYER_VAT, INVOICE, MAPPING, aggregateOf, invoicePdf, ublXml, type FixDept, type FixDoc, type FixUbl, type FixUblLine } from "@/test/payroll-booking-fixtures";
import { amountCents, normalizeVat, parseAnnex, periodOf, printedNumberMatches, shortInvoiceNumber } from "./annex";
import { extractAnnexPages } from "./annex-pdf.server";
import { SUGGESTED_ACCOUNTS, bankWindowEnd, evaluate, invoiceLineRole, sameInvoiceEntry, supplierNamedIn, type LedgerEntryFacts, mappingProblems, suggestMapping, supplierControlAccount, type ChartAccount, type InvoiceFacts, type Ledger, type MappingRow, type Settings } from "./rules";
import { embeddedPdfs, ublFacts } from "./ubl";

// Alles hier is verzonnen: bedrijf, factuur, bedragen en rekeningschema. De PDF wordt echt gegenereerd en echt uitgelezen.
const invoice: InvoiceFacts = { id: "inv-1", source: "peppol", kind: "factuur", supplierVat: "BE 0413.278.990", invoiceNumber: INVOICE.number, invoiceDate: INVOICE.date, netCents: 569000, vatCents: 3150, totalCents: 572150, peppolMessageId: "msg-1" };
const settings: Settings = { enabled: true, employerVat: EMPLOYER_VAT, mapping: MAPPING, unattended: false, unattendedFrom: null };
const ledger: Ledger = { booked: [], invoiceBookedElsewhere: false, otherPayrollLines: 0, bankPayrollLines: 0, settlementConflicts: 0, closedYears: [], lockedMonths: [] };
const parse = async (o: FixDoc = {}) => parseAnnex(await extractAnnexPages(await invoicePdf(o)));
type Opt = { doc?: FixDoc | null; ubl?: FixUbl | null; invoice?: Partial<InvoiceFacts>; settings?: Partial<Settings>; chart?: ChartAccount[]; ledger?: Partial<Ledger> };
const run = async (o: Opt = {}) => {
  const pdf = o.doc === null ? null : await invoicePdf(o.doc ?? {});
  return evaluate({ invoice: { ...invoice, ...o.invoice }, ubl: o.ubl === null ? null : ublFacts(ublXml({ ...(pdf ? { attachments: [pdf] } : {}), ...o.ubl })),
    annex: pdf ? parseAnnex(await extractAnnexPages(pdf)) : null, settings: { ...settings, ...o.settings }, chart: o.chart ?? CHART, ledger: { ...ledger, ...o.ledger } });
};
const codes = (e: Awaited<ReturnType<typeof run>>) => (e.status === "te_controleren" ? e.reasons.map((r) => r.code) : []);
const dept = (i: number, patch: Partial<FixDept>): FixDept[] => DEPARTMENTS.map((d, n) => (n === i ? { ...d, ...patch } : d));
const swap = <T,>(list: T[], i: number, value: T) => list.map((v, n) => (n === i ? value : v));

describe("hulpfuncties", () => {
  it("bedragen: Belgische schrijfwijzen, hele centen, niets anders", () => {
    expect([amountCents("1.234,56"), amountCents("1 234,56"), amountCents("1\u00a0234,56"), amountCents("0,05"), amountCents("12,00-"), amountCents("-12,00"), amountCents("1234567,89")]).toEqual([123456, 123456, 123456, 5, -1200, -1200, 123456789]);
    expect(["1234.56", "1,234.56", "12,5", "1.23,45", "-12,00-", "12", "abc", "1.2345,67"].map(amountCents)).toEqual(Array(8).fill(null));
  });
  it("btw-nummer en loonperiode", () => {
    expect([normalizeVat("BE 0413.278.990"), normalizeVat("0413278990"), normalizeVat("NL123"), normalizeVat("BE0413278990 ")]).toEqual(["BE0413278990", "BE0413278990", null, "BE0413278990"]);
    expect([periodOf("maart 2031"), periodOf("Maart  2031"), periodOf("03/2031"), periodOf("13/2031"), periodOf("maand 2031"), periodOf("maart 2031 extra")]).toEqual(["2031-03", "2031-03", "2031-03", null, null, null]);
  });
  it("kort factuurnummer: alleen de laatste cijfergroep zonder voorloopnullen, nooit een deel", () => {
    expect([shortInvoiceNumber("2031/000042"), shortInvoiceNumber("F-2031-0100"), shortInvoiceNumber("ABC")]).toEqual(["42", "100", null]);
    expect(["2031/000042", "2031 / 000042", "000042", "42", "0042"].map((p) => printedNumberMatches(p, "2031/000042"))).toEqual(["exact", "exact", "alias", "alias", "alias"]);
    expect(["2031", "2", "142", "0000420", "2031/00042", "2031/000043", "42A", "", "0"].map((p) => printedNumberMatches(p, "2031/000042"))).toEqual(Array(9).fill(null));
    expect(printedNumberMatches("42", null)).toBeNull();
  });
  it("bankvenster loopt tot de factuurdatum, of tot het einde van de loonmaand als die later valt", () => {
    expect([bankWindowEnd("2031-03", "2031-04-05"), bankWindowEnd("2031-03", "2031-03-28"), bankWindowEnd("2031-02", null)]).toEqual(["2031-04-05", "2031-03-31", "2031-02-28"]);
  });
});

describe("uitlezen van de gegenereerde PDF", () => {
  it("leest factuurpagina, afdelingspagina's en de pagina 'Totaal (niet boeken)' zonder één twijfel", async () => {
    const a = await parse({ directDebit: true });
    expect(a.issues).toEqual([]);
    expect(a).toMatchObject({ pageCount: 6, journalPages: [3, 4, 5, 6], pageSequences: [1, 2, 3, 4], invoiceNumber: "2031005147", invoiceDate: "2031-04-05", period: "2031-03", employerLine: "123456 Fictief Bedrijf BV",
      invoicePage: { vats: ["BE0123456749", "BE0413278990"], printedNumber: "005147", invoiceDate: "2031-04-05", period: "2031-03", directDebit: true } });
    expect(a.departments.map((d) => d.code)).toEqual(["001", "002", "003"]);
    expect([a.rows.filter((r) => r.section === "divers").length, a.rows.filter((r) => r.section === "aankoop").length, a.sectionTotals.length]).toEqual([14, 17, 6]);
    expect(a.aggregate).toMatchObject({ page: 6, totals: { divers: { debitCents: 1240000, creditCents: 1240000 }, aankoop: { debitCents: 572150, creditCents: 572150 } } });
    expect(a.rows.some((r) => r.department === "totaal")).toBe(false);
  });
  it("het Aankoopdagboek zonder eigen kolomkop gebruikt de kolommen van het Divers dagboek op dezelfde pagina, alleen als de bedragen in dezelfde band staan", async () => {
    expect((await parse({ departments: dept(0, { aankoop: swap(DEPARTMENTS[0]!.aankoop, 3, { ...DEPARTMENTS[0]!.aankoop[3]!, dx: -30 }) }) })).issues).toEqual([expect.objectContaining({ code: "row_unreadable", page: 3, detail: "453000" })]);
    // Ook met een eigen kolomkop: op één pagina eindigen alle bedragen van een kolom op dezelfde rechterrand.
    expect((await parse({ aankoopHeader: true, departments: dept(0, { aankoop: swap(DEPARTMENTS[0]!.aankoop, 3, { ...DEPARTMENTS[0]!.aankoop[3]!, dx: -30 }) }) })).issues).toEqual([expect.objectContaining({ code: "row_unreadable", page: 3, detail: "453000" })]);
  });
  it("een bedrag dat over beide kolommen ligt of buiten een dagboek staat, wordt niet gelezen", async () => {
    expect((await parse({ departments: dept(0, { divers: swap(DEPARTMENTS[0]!.divers, 0, { ...DEPARTMENTS[0]!.divers[0]!, dx: 45 }) }) })).issues.map((i) => i.code)).toContain("row_unreadable");
    expect((await parse({ departments: dept(1, { diversTotal: null }) })).issues.map((i) => i.code)).toEqual(["section_order", "section_unclosed"]);
  });
});

describe("gemeten indeling (fictieve waarden)", () => {
  const issues = async (o: FixDoc) => (await parse(o)).issues.map((i) => i.code);
  it("titel en kolomkoppen staan op dezelfde regel; het Aankoopdagboek heeft geen koppen en gebruikt dezelfde rechterranden", async () => {
    const pages = await extractAnnexPages(await invoicePdf());
    const journal = pages[2]!.items;
    const at = (str: string) => journal.find((i) => i.str === str)!;
    // De fixture heeft echt de gemeten vorm: drie losse tekstitems op één basislijn, rekening en omschrijving in één item.
    expect([at("Divers dagboek").y, at("Debet").y, at("Credit").y]).toEqual(Array(3).fill(at("Divers dagboek").y));
    expect([Math.round(at("Divers dagboek").x), Math.round(at("Debet").x), Math.round(at("Credit").x)]).toEqual([56, 401, 497]);
    expect(journal.filter((i) => i.str === "Debet" || i.str === "Credit")).toHaveLength(2);
    expect(at("620030 Bezoldigingen arbeiders").x).toBeCloseTo(66, 0);
    const edges = journal.filter((i) => /^[\d.]+,\d{2}$/.test(i.str)).map((i) => Math.round((i.x + (i.w ?? 0)) * 2) / 2);
    expect([...new Set(edges)].sort()).toEqual([428.5, 526]);
    const a = parseAnnex(pages);
    expect(a.issues).toEqual([]);
    expect(a.rows.filter((r) => r.page === 3).map((r) => [r.section, r.code, r.debitCents, r.creditCents])).toEqual([
      ["divers", "620030", 500000, 0], ["divers", "621200", 150000, 0], ["divers", "623030", 10000, 0], ["divers", "453000", 0, 90000], ["divers", "454000", 0, 215000], ["divers", "455000", 0, 355000],
      ["aankoop", "454000", 65000, 0], ["aankoop", "454000", 144000, 0], ["aankoop", "454000", 6000, 0], ["aankoop", "453000", 90000, 0], ["aankoop", "613500", 9000, 0], ["aankoop", "411000", 1890, 0], ["aankoop", "440000", 0, 315890],
    ]);
  });
  it("naast de titel mag alleen Debet en Credit staan; verschoven koppen of een verplaatste kolom worden niet gelezen", async () => {
    expect(await issues({ titleExtra: "Vervolg" })).toContain("section_title_unreadable");
    expect((await run({ doc: { titleExtra: "Vervolg" } })).status).toBe("te_controleren");
    // Koppen 40 punten opgeschoven op dezelfde regel: geen enkel bedrag staat nog onder zijn kop.
    const shifted = await parse({ headingsDx: 40 });
    expect(shifted.rows).toEqual([]);
    expect(new Set(shifted.issues.map((i) => i.code))).toEqual(new Set(["row_unreadable", "total_unreadable"]));
    // Koppen 96 punten opgeschoven: de debetbedragen zouden onder "Credit" kunnen lijken te staan; nooit van kolom wisselen.
    expect((await parse({ headingsDx: -96 })).rows.filter((r) => r.debitCents > 0)).toEqual([]);
    // Eén bedrag 6 punten naast de rechterrand van zijn kolom: nog onder de kop, maar niet meer uitgelijnd.
    for (const section of ["divers", "aankoop"] as const) {
      const rows = DEPARTMENTS[0]![section];
      expect((await parse({ departments: dept(0, { [section]: swap(rows, 1, { ...rows[1]!, dx: 6 }) }) })).issues).toEqual([expect.objectContaining({ code: "row_unreadable", page: 3 })]);
    }
    // Een debetbedrag in de creditkolom: het dagboek is niet meer in evenwicht.
    const d = DEPARTMENTS[0]!.divers;
    expect((await run({ doc: { departments: dept(0, { divers: swap(d, 2, { ...d[2]!, dx: 97.5 }) }) } })).status).toBe("te_controleren");
  });
  it("pagina 1: de waarden staan één regel onder NUMMER / DATUM / LOONPERIODE, in dezelfde smalle kolommen; de dossierregel eronder en tekst links of rechts tellen niet", async () => {
    const pages = await extractAnnexPages(await invoicePdf());
    const first = pages[0]!.items, label = first.find((i) => i.str === "NUMMER")!;
    expect(first.filter((i) => Math.abs(i.y - label.y) < 1).map((i) => [i.str, Math.round(i.x)])).toEqual(expect.arrayContaining([["Erkend sociaal secretariaat nr. 000", 30], ["NUMMER", 337], ["DATUM", 401], ["LOONPERIODE", 479], ["1/6", 565]]));
    expect(first.filter((i) => Math.abs(label.y - i.y - 14) < 1).map((i) => [i.str, Math.round(i.x)])).toEqual(expect.arrayContaining([["005147", 341], ["05/04/2031", 395], ["maart 2031", 480]]));
    expect(first.filter((i) => Math.abs(label.y - i.y - 28) < 1).map((i) => i.str)).toEqual(expect.arrayContaining(["123456", "01/01/2030", "januari 2030"]));
    expect(parseAnnex(pages).invoicePage).toEqual({ vats: ["BE0123456749", "BE0413278990"], printedNumber: "005147", invoiceDate: "2031-04-05", period: "2031-03", directDebit: false });
    expect(await issues({ headerValuesDy: 24 })).toEqual(["header_unreadable"]); // de waarden staan te ver onder de labels; de dossierregel wordt niet in hun plaats gelezen
    expect(await issues({ secondTriplet: true })).toEqual(["header_ambiguous"]);
    expect(await issues({ printedNumberDx: 30 })).toEqual(["header_unreadable"]); // nummer buiten zijn kolom
    expect(await issues({ date: "5 april 2031", journalDate: "05/04/2031" })).toEqual(["header_unreadable"]);
    for (const doc of [{ headerValuesDy: 24 }, { secondTriplet: true }, { printedNumberDx: 30 }]) expect((await run({ doc })).status).toBe("te_controleren");
  });
  it("btw-nummers op pagina 1 tellen alleen met een btw-label en landcode, in de vorm (BE)-0XXX.XXX.XXX", async () => {
    expect(await issues({ unlabelledVat: "(BE)-0888.888.833" })).toEqual(["vat_unlabelled"]);
    expect(await issues({ unlabelledVat: "(BE)-0413.278.990 RPR Nergenshuizen" })).toEqual([]); // herhaling van een gelabeld nummer
    expect((await parse({ vatLabel: "Dossier" })).invoicePage?.vats).toEqual([]);
    expect((await parse({ firstPageVats: ["0413.278.990", "0123.456.749"] })).invoicePage?.vats).toEqual([]); // zonder landcode
    expect(codes(await run({ doc: { vatLabel: "Dossier" } }))).toEqual(expect.arrayContaining(["bijlage_afzender", "bijlage_vat_unlabelled"]));
    expect(codes(await run({ doc: { unlabelledVat: "(BE)-0888.888.833" } }))).toContain("bijlage_vat_unlabelled");
  });
  it("zescijferig nummer op pagina 1 = volgnummer van het tiencijferige nummer (jaar + zes cijfers), enkel met het jaar van de factuurdatum", async () => {
    const full = "2031005147", date = "2031-04-05";
    expect(printedNumberMatches("005147", full, date)).toBe("year_serial");
    expect(printedNumberMatches(full, full, date)).toBe("exact");
    expect(["5147", "05147", "0005147", "005148", "105147", "1005147", "31005147", "2031", "002031005147", "005147A"].map((p) => printedNumberMatches(p, full, date))).toEqual(Array(10).fill(null));
    expect([printedNumberMatches("005147", full, "2032-01-03"), printedNumberMatches("005147", full, null), printedNumberMatches("005147", full), printedNumberMatches("005147", "20310051470", date), printedNumberMatches("005147", "203100514", date)]).toEqual(Array(5).fill(null));
    // In de volledige controle: alleen als journaalposten én Peppol-document exact hetzelfde volledige nummer dragen.
    expect((await run()).status).toBe("klaar");
    expect(codes(await run({ doc: { journalNumber: "2030005147" } }))).toContain("bijlage_andere_factuur");
    expect(codes(await run({ doc: { printedNumber: "5147" } }))).toContain("bijlage_andere_factuur");
    expect(codes(await run({ doc: { printedNumber: "005148" } }))).toContain("bijlage_andere_factuur");
    // Nummer begint met een ander jaar dan de factuurdatum: geen korte vorm.
    const other = "2030005147";
    expect(codes(await run({ doc: { number: other }, ubl: { number: other }, invoice: { invoiceNumber: other } }))).toContain("bijlage_andere_factuur");
    expect((await run({ doc: { number: other, printedNumber: other }, ubl: { number: other }, invoice: { invoiceNumber: other } })).status).toBe("klaar");
  });
});

describe("gewone loonfactuur", () => {
  it("levert beide dagboeken in evenwicht; de totaalpagina wordt nooit meegeteld; de leverancier volgt de centralisatierekening", async () => {
    const e = await run({ doc: { directDebit: true }, ubl: { paymentMeans: "49" } });
    if (e.status !== "klaar") throw new Error(JSON.stringify(e.reasons));
    expect(e).toMatchObject({ period: "2031-03", diversDate: "2031-03-31", aankoopDate: "2031-04-05", directDebit: true, supplierAccount: "440110" });
    expect([isBalanced(e.divers).ok, isBalanced(e.aankoop).ok]).toEqual([true, true]);
    expect(e.divers.reduce((n, l) => n + l.debit, 0)).toBe(12400);
    expect(e.divers).toHaveLength(14);
    expect(e.aankoop).toEqual([
      { account: "454000", debit: 3340, credit: 0, description: "RSZ werknemersbijdragen + RSZ werkgeversbijdragen + Fonds voor bestaanszekerheid" },
      { account: "453110", debit: 2200, credit: 0, description: "Bedrijfsvoorheffing" }, { account: "613310", debit: 150, credit: 0, description: "Beheerskost", vat_grid: "82" },
      { account: "411000", debit: 31.5, credit: 0, description: "Btw 21%", vat_grid: "59" }, { account: "440110", debit: 0, credit: 5721.5, description: "Leveranciers" },
    ]);
    // De code van het sociaal secretariaat 621200 komt op de eigen 621210, nooit op de eigen 621200.
    expect(e.divers.some((l) => l.account === "621200")).toBe(false);
    expect(e.divers.filter((l) => l.account === "621210")).toHaveLength(2);
  });
  it("andere geldige weergaven: spaties als duizendtal, eigen kolomkop, dagboek op een vervolgpagina met herhaalde kop, geen paginanummers, kort of volledig nummer op pagina 1", async () => {
    for (const doc of [{ thousands: " " as const }, { aankoopHeader: true }, { splitPages: true }, { sequences: false }, { printedNumber: "2031005147" }, { headings: "own-line" as const }, { headings: "own-line" as const, aankoopHeader: true }, { splitRowItems: true }, { vatLabelAbove: true }, { vatLabel: "BTW-nr." }, { headerDx: -40 }]) expect((await run({ doc })).status, JSON.stringify(doc)).toBe("klaar");
  });
  it("nummer met scheidingsteken: pagina 1 mag de laatste cijfergroep dragen, zolang journaalposten en Peppol-document het volledige nummer dragen", async () => {
    const full = "2031/000042";
    for (const printedNumber of ["42", "000042", full]) expect((await run({ doc: { number: full, printedNumber }, ubl: { number: full }, invoice: { invoiceNumber: full } })).status, printedNumber).toBe("klaar");
  });
  it("domiciliëring alleen als pagina 1 én het Peppol-document het zeggen", async () => {
    expect(await run({ doc: { directDebit: true } })).toMatchObject({ status: "klaar", directDebit: false });
    expect(await run({ ubl: { paymentMeans: "49" } })).toMatchObject({ status: "klaar", directDebit: false });
  });
});

describe("gaat naar controle, zonder terugvaloptie", () => {
  const cases: [string, Opt, string][] = [
    ["geen ingesloten PDF (alleen Peppol-factuur)", { doc: null }, "bijlage_ontbreekt"],
    ["geen Peppol-origineel", { ubl: null }, "ubl_ontbreekt"],
    ["creditnota", { ubl: { root: "CreditNote", typeCode: "381" }, invoice: { kind: "creditnota" } }, "geen_factuur"],
    ["andere afzender", { ubl: { supplierVat: "BE0999999922" } }, "andere_leverancier"],
    ["ander bedrijf als bestemmeling", { ubl: { customerVat: "BE0888888833" } }, "ander_bedrijf"],
    ["andere naam van de bestemmeling dan bij de journaalposten", { ubl: { customerName: "Ander Bedrijf NV" } }, "bijlage_ander_bedrijf"],
    ["gemengde btw", { ubl: { subtotals: [{ taxable: "5540.00", tax: "0.00", percent: "0" }, { taxable: "150.00", tax: "9.00", percent: "6" }] } }, "gemengde_btw"],
    ["vreemde munt", { ubl: { currency: "USD" } }, "munt"],
    ["voorschot verrekend", { ubl: { payable: "5000.00" } }, "te_betalen_wijkt_af"],
    ["niet via Peppol", { invoice: { source: "mail" } }, "geen_peppol"],
    ["extra bijlage van een ander type", { ubl: { extraReferences: `<cac:AdditionalDocumentReference><cbc:ID>x</cbc:ID><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="text/csv" filename="x.csv">YQ==</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>` } }, "afwijkende_bijlagen"],
    ["verwijzing naar een bestand elders", { ubl: { extraReferences: `<cac:AdditionalDocumentReference><cbc:ID>x</cbc:ID><cac:Attachment><cac:ExternalReference><cbc:URI>https://voorbeeld.invalid/x.pdf</cbc:URI></cac:ExternalReference></cac:Attachment></cac:AdditionalDocumentReference>` } }, "afwijkende_bijlagen"],
    ["pagina 1 is geen factuur van deze afzender", { doc: { firstPageVats: ["BE 0999.999.922", "BE 0123.456.749"] } }, "bijlage_afzender"],
    ["pagina 1 noemt een derde btw-nummer", { doc: { firstPageVats: ["BE 0413.278.990", "BE 0123.456.749", "BE 0888.888.833"] } }, "bijlage_afzender"],
    ["pagina 1 hoort bij een andere werkgever", { doc: { firstPageVats: ["BE 0413.278.990", "BE 0888.888.833"] } }, "bijlage_ander_bedrijf"],
    ["pagina 1 draagt een ander nummer (geen deel-overeenkomst)", { doc: { printedNumber: "2031" } }, "bijlage_andere_factuur"],
    ["pagina 1 draagt een andere datum", { doc: { date: "06/04/2031", journalDate: "05/04/2031" } }, "bijlage_andere_factuur"],
    ["pagina 1 noemt een andere loonperiode", { doc: { firstPagePeriod: "februari 2031" } }, "periode_onbekend"],
    ["pagina 1 is een creditnota", { doc: { firstPageTitle: "CREDITNOTA" } }, "bijlage_correction"],
    ["PDF begint meteen met journaalposten", { doc: { omitFirstPage: true } }, "bijlage_eerste_pagina"],
    ["PDF begint meteen met journaalposten (uitlezing)", { doc: { omitFirstPage: true } }, "bijlage_first_page_not_invoice"],
    ["journaalposten verwijzen naar het korte nummer in plaats van het volledige", { doc: { journalNumber: "005147" } }, "bijlage_andere_factuur"],
    ["journaalposten van een andere factuur", { doc: { journalNumber: "2031005148" } }, "bijlage_andere_factuur"],
    ["journaalposten met een andere factuurdatum", { doc: { journalDate: "04/04/2031" } }, "bijlage_andere_factuur"],
    ["journaalposten van een andere werkgever", { doc: { employerLine: "Werkgever: 654321 Ander Bedrijf NV" } }, "bijlage_ander_bedrijf"],
    ["loonperiode na de factuurdatum", { doc: { period: "mei 2031" } }, "periode_onwaarschijnlijk"],
    ["onleesbare loonperiode", { doc: { period: "lente 2031" } }, "periode_onbekend"],
    ["onbekende regel in een dagboek", { doc: { extraDiversLine: "Zie ook bijlage twee" } }, "bijlage_unknown_line"],
    ["correctieregel", { doc: { extraDiversLine: "Correctie vorige maand" } }, "bijlage_correction"],
    ["negatief bedrag", { doc: { departments: dept(0, { divers: swap(DEPARTMENTS[0]!.divers, 2, { code: "623030", label: "Werkkledij", debit: "-100,00" }) }) } }, "bijlage_row_not_positive"],
    ["afdelingstotaal klopt niet met de regels", { doc: { departments: dept(1, { diversTotal: ["3.800,00", "3.799,00"] }) } }, "afdelingstotaal_wijkt_af"],
    ["afdeling niet in evenwicht", { doc: { departments: dept(1, { divers: swap(DEPARTMENTS[1]!.divers, 4, { code: "455000", label: "Nettolonen", credit: "2.000,00" }) }) } }, "afdeling_niet_in_evenwicht"],
    ["regel op de totaalpagina is niet de som van de afdelingen", { doc: { aggregate: { divers: swap(aggregateOf(DEPARTMENTS).divers, 0, { code: "620030", label: "Bezoldigingen arbeiders", debit: "5.100,00" }) } } }, "eindtotaal_wijkt_af"],
    ["eindtotaal klopt niet", { doc: { aggregate: { aankoopTotal: ["5.721,50", "5.700,00"] } } }, "eindtotaal_wijkt_af"],
    ["totaalpagina ontbreekt", { doc: { aggregate: null } }, "bijlage_onvolledig"],
    ["journaalposten na de totaalpagina", { doc: { journalPageAfterAggregate: true } }, "bijlage_page_after_aggregate"],
    ["paginavolgorde niet aaneensluitend", { doc: { skipSequence: true } }, "bijlage_paginavolgorde"],
    ["omschrijving van een code wijkt af van de bevestigde", { doc: { departments: dept(0, { divers: swap(DEPARTMENTS[0]!.divers, 1, { code: "621200", label: "Aanvullende sociale bijdragen", debit: "1.500,00" }) }) } }, "omschrijving_wijkt_af"],
    ["onbekende code", { doc: { departments: dept(0, { divers: swap(DEPARTMENTS[0]!.divers, 2, { code: "623999", label: "Diversen", debit: "100,00" }) }) } }, "code_niet_gekoppeld"],
    ["kost aan de creditzijde", { doc: { departments: dept(0, { divers: swap(DEPARTMENTS[0]!.divers, 2, { code: "623030", label: "Werkkledij", credit: "100,00" }) }) } }, "onverwachte_boekingszijde"],
    ["bestaande loonboeking uit een andere bron", { ledger: { otherPayrollLines: 2 } }, "bestaande_loonboeking"],
    ["lonen of voorschotten al als kost geboekt in het bankdagboek", { ledger: { bankPayrollLines: 1 } }, "bank_loonkost"],
    ["bankboeking aan de factuur die niet alleen de leverancier raakt", { ledger: { settlementConflicts: 1 } }, "bankkoppeling_onduidelijk"],
    ["tweede factuur voor dezelfde loonperiode", { ledger: { booked: [{ invoiceId: "andere", period: "2031-03", annexSha256: null }] } }, "tweede_factuur_periode"],
    ["factuur al in het aankoopdagboek", { ledger: { invoiceBookedElsewhere: true } }, "al_geboekt"],
    ["afgesloten jaar", { ledger: { closedYears: ["2031"] } }, "periode_afgesloten"],
    ["afgesloten kostenmaand", { ledger: { lockedMonths: ["2031-04"] } }, "periode_afgesloten"],
    ["eigen btw-nummer niet bevestigd", { settings: { employerVat: null } }, "werkgever_onbekend"],
    ["geen koppeling", { settings: { mapping: [] } }, "mapping_ontbreekt"],
  ];
  it.each(cases)("%s", async (_name, opt, code) => {
    const e = await run(opt);
    expect(e.status).toBe("te_controleren");
    expect(codes(e)).toContain(code);
  });

  it("453 en 454 moeten exact gelijk zijn tussen Divers (credit) en Aankoop (debet), ook als elke pagina op zich klopt", async () => {
    const a = DEPARTMENTS[0]!.aankoop;
    const shifted = swap(swap(a, 0, { ...a[0]!, debit: "750,00" }), 3, { ...a[3]!, debit: "800,00" }); // samen nog steeds 3.158,90
    const e = await run({ doc: { departments: dept(0, { aankoop: shifted }) }, ubl: { lines: [{ net: "3440.00", percent: "0" }, { net: "2100.00", percent: "0" }, { net: "150.00", percent: "21" }] } });
    expect(codes(e).sort()).toEqual(["bv_verschil", "rsz_verschil"]);
  });
  it("bedragen van het Aankoopdagboek tegen factuur en Peppol-document", async () => {
    const a = DEPARTMENTS[2]!.aankoop;
    const doc = { departments: dept(2, { aankoop: swap(swap(swap(a, 1, { ...a[1]!, debit: "30,00" }), 2, { ...a[2]!, debit: "6,30" }), 3, { ...a[3]!, credit: "736,30" }) }) };
    expect(codes(await run({ doc }))).toEqual(expect.arrayContaining(["bijlage_factuur_verschil", "btw_klopt_niet", "factuurlijnen_wijken_af"]));
    expect(codes(await run({ invoice: { totalCents: 572151 } }))).toEqual(expect.arrayContaining(["bedragen_wijken_af", "bijlage_factuur_verschil"]));
  });
});

describe("factuurlijnen van het Peppol-document: compact (3 lijnen) en gedetailleerd (sociale bijdragen gesplitst)", () => {
  const D = DETAILED_LINES;
  const line = (i: number, patch: Partial<FixUblLine>) => swap(D, i, { ...D[i]!, ...patch });
  it("namen van lijnen: alleen een eenduidige, bekende betekenis telt", () => {
    expect(["Bedrijfsvoorheffing", "RSZ werknemersbijdragen", "Werkgeversbijdragen RSZ", "Fonds voor bestaanszekerheid", "FBZ", "RSZ", "Sociale bijdragen", "Beheerskost", "Bijdrage sociaal secretariaat"].map(invoiceLineRole))
      .toEqual(["bv", "rsz_werknemer", "rsz_werkgever", "fbz", "fbz", "rsz", "rsz", "beheerskost", "beheerskost"]);
    expect(["Lijn 1", "", null, "Diverse kosten", "RSZ en bedrijfsvoorheffing", "RSZ werknemers en werkgevers", "Verwijlintresten", "Fictief Bedrijf BV"].map(invoiceLineRole)).toEqual(Array(8).fill(null));
  });
  it("compact en gedetailleerd geven exact dezelfde boeking", async () => {
    const compact = await run(), detailed = await run({ ubl: { lines: D } });
    expect(compact.status).toBe("klaar");
    expect(detailed).toEqual(compact);
    // Ook vier lijnen: één lijn RSZ en het sectorfonds apart.
    const four = await run({ ubl: { lines: [{ net: "3280.00", percent: "0", name: "RSZ" }, D[2]!, D[3]!, D[4]!] } });
    expect(four).toEqual(compact);
  });
  it("een lijn met de exacte omschrijving van een regel uit het Aankoopdagboek telt, maar alleen met het bedrag van die regel", async () => {
    const relabel = (rows: FixDept["aankoop"]) => rows.map((r) => (r.label === "Fonds voor bestaanszekerheid" ? { ...r, label: "Sectorfonds 124" } : r));
    const doc = { departments: dept(0, { aankoop: relabel(DEPARTMENTS[0]!.aankoop) }) };
    const mapping: MappingRow[] = [...MAPPING, { code: "454000", label: "Sectorfonds 124", role: "rsz", account: "454000", accountName: "Rijksdienst voor sociale zekerheid" }];
    expect((await run({ doc, settings: { mapping }, ubl: { lines: line(2, { name: "Sectorfonds 124" }) } })).status).toBe("klaar");
    expect(codes(await run({ doc, settings: { mapping }, ubl: { lines: line(2, { name: "Sectorfonds 125" }) } }))).toContain("factuurlijn_onbekend");
    const moved = swap(line(2, { name: "Sectorfonds 124", net: "70.00" }), 0, { ...D[0]!, net: "1030.00" });
    expect(codes(await run({ doc, settings: { mapping }, ubl: { lines: moved } }))).toEqual(["factuurlijn_rsz"]);
  });
  const hostile: [string, FixUbl, string[]][] = [
    ["0%-lijn met een onbekende naam is geen loon omdat ze 0% is", { lines: line(2, { name: "Diverse kosten" }) }, ["factuurlijn_onbekend"]],
    ["lijn zonder naam", { lines: line(2, { name: "" }) }, ["factuurlijn_onbekend"]],
    ["twee lijnen met dezelfde naam", { lines: [{ ...D[0]!, net: "520.00" }, { ...D[0]!, net: "520.00" }, ...D.slice(1)] }, ["factuurlijn_dubbel"]],
    ["twee lijnen van dezelfde soort onder een andere naam", { lines: [{ ...D[0]!, net: "520.00" }, { ...D[0]!, net: "520.00", name: "Werknemersbijdragen sociale zekerheid" }, ...D.slice(1)] }, ["factuurlijn_dubbel", "factuurlijn_rsz"]],
    ["verborgen negatieve lijn die door een andere lijn wordt opgeheven", { lines: [...line(0, { net: "1050.00" }), { net: "-10.00", percent: "0", name: "Correctie" }] }, ["factuurlijn_bedrag", "factuurlijn_onbekend", "factuurlijn_rsz"]],
    ["nullijn", { lines: [...D, { net: "0.00", percent: "0", name: "RSZ" }] }, ["factuurlijn_bedrag"]],
    ["toeslag op een lijn", { lines: line(0, { extra: "<cac:AllowanceCharge><cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:Amount currencyID=\"EUR\">5.00</cbc:Amount></cac:AllowanceCharge>" }) }, ["factuur_toeslag_korting"]],
    ["korting en even grote toeslag op het document", { documentExtra: "<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID=\"EUR\">5.00</cbc:Amount></cac:AllowanceCharge><cac:AllowanceCharge><cbc:ChargeIndicator>true</cbc:ChargeIndicator><cbc:Amount currencyID=\"EUR\">5.00</cbc:Amount></cac:AllowanceCharge>", lines: D }, ["factuur_toeslag_korting"]],
    ["afronding of voorschot in de totalen", { moneyExtra: "<cbc:PrepaidAmount currencyID=\"EUR\">0.00</cbc:PrepaidAmount><cbc:PayableRoundingAmount currencyID=\"EUR\">0.01</cbc:PayableRoundingAmount>", lines: D }, ["factuur_toeslag_korting"]],
    ["onleesbare toeslag in de totalen", { moneyExtra: "<cbc:ChargeTotalAmount currencyID=\"EUR\">geen</cbc:ChargeTotalAmount>", lines: D }, ["factuur_toeslag_korting"]],
    ["som van de lijnen is niet het vermelde totaal van de lijnen", { lineExtension: "5680.00", lines: D }, ["factuurlijnen_som"]],
    ["twee lijnen bedrijfsvoorheffing", { lines: [...D.slice(0, 3), { ...D[3]!, net: "1100.00" }, { ...D[3]!, net: "1100.00", name: "Bedrijfsvoorheffing bestuurder" }, D[4]!] }, ["factuurlijn_bv"]],
    ["bedrag verschoven van sociale bijdragen naar bedrijfsvoorheffing", { lines: swap(line(0, { net: "1030.00" }), 3, { ...D[3]!, net: "2210.00" }) }, ["factuurlijn_bv", "factuurlijn_rsz"]],
    ["verdeling van de sociale bijdragen wijkt af van de journaalposten", { lines: swap(line(0, { net: "1050.00" }), 1, { ...D[1]!, net: "2230.00" }) }, ["factuurlijn_rsz"]],
    ["0%-lijn die zich beheerskost noemt", { lines: line(2, { name: "Beheerskost dossier" }) }, ["factuurlijn_rsz", "factuurlijn_tegenstrijdig"]],
    ["21%-lijn die zich bedrijfsvoorheffing noemt", { lines: line(4, { name: "Bedrijfsvoorheffing extra" }) }, ["factuurlijn_tegenstrijdig"]],
    ["verlegde btw op een lijn", { lines: line(1, { category: "AE" }) }, ["btw_regeling"]],
    ["compacte vorm: naam spreekt het bedrag tegen", { lines: [{ net: "3340.00", percent: "0", name: "Bedrijfsvoorheffing" }, { net: "2200.00", percent: "0", name: "RSZ" }, { net: "150.00", percent: "21" }] }, ["factuurlijn_tegenstrijdig"]],
  ];
  it.each(hostile)("%s", async (_name, ubl, want) => {
    const e = await run({ ubl });
    expect(e.status).toBe("te_controleren");
    expect(codes(e)).toEqual(expect.arrayContaining(want));
    expect(codes(e).every((c) => c.startsWith("factuur") || c === "btw_regeling")).toBe(true); // alleen de factuurlijnen zijn de reden
  });
  it("gemengde factuur: een tweede dienst tegen 21% of een ander tarief", async () => {
    const extra = await run({ ubl: { lines: [...D, { net: "50.00", percent: "21", name: "Opleiding" }], excl: "5740.00", tax: "42.00", incl: "5782.00",
      subtotals: [{ taxable: "5540.00", tax: "0.00", percent: "0", category: "E" }, { taxable: "200.00", tax: "42.00", percent: "21", category: "S" }] }, invoice: { netCents: 574000, vatCents: 4200, totalCents: 578200 } });
    expect(codes(extra)).toEqual(expect.arrayContaining(["factuurlijnen_wijken_af", "bijlage_factuur_verschil"]));
    expect(codes(await run({ ubl: { lines: line(2, { percent: "6" }) } }))).toEqual(expect.arrayContaining(["gemengde_btw"]));
  });
  it("één 0%-lijn of geen 21%-lijn is geen gewone loonfactuur", async () => {
    expect(codes(await run({ ubl: { lines: [{ net: "5540.00", percent: "0", name: "RSZ en bedrijfsvoorheffing" }, D[4]!] } }))).toEqual(["factuurlijnen_wijken_af"]);
    expect(codes(await run({ ubl: { lines: D.slice(0, 4), lineExtension: "5540.00" } }))).toEqual(expect.arrayContaining(["factuurlijnen_wijken_af", "factuurlijnen_som"]));
  });
});

describe("staat deze factuur al in het aankoopdagboek? (zelfde regel als de databank)", () => {
  const inv = { id: "inv-1", invoiceNumber: "2031005147", supplierVat: "BE0413278990", supplierName: "Fictief Loonkantoor VZW", totalCents: 572150 };
  const entry = (patch: Partial<LedgerEntryFacts>): LedgerEntryFacts => ({ sourceRef: null, reference: "2031005147", description: "met de hand", linkedPurchase: null, linkedCounterparty: null,
    lines: [{ account: "613310", debit: 10, credit: 0 }, { account: "440110", debit: 0, credit: 10 }], ...patch });
  const full = [{ account: "613310", debit: 5721.5, credit: 0 }, { account: "440110", debit: 0, credit: 5721.5 }];
  it("ja: uitdrukkelijke koppeling, of het nummer samen met dezelfde leverancier of de bedragen", () => {
    expect([
      sameInvoiceEntry(entry({ sourceRef: "inv-1", reference: "iets anders" }), inv),
      sameInvoiceEntry(entry({ reference: " 2031 005147 ", lines: full }), inv),
      sameInvoiceEntry(entry({ lines: [{ account: "453110", debit: 5, credit: 0 }, { account: "440110", debit: 0, credit: 5 }] }), inv),
      sameInvoiceEntry(entry({ description: "Factuur FICTIEF loonkantoor maart" }), inv),
      sameInvoiceEntry(entry({ sourceRef: "fin-1", linkedCounterparty: "Loonkantoor Fictief" }), inv),
      sameInvoiceEntry(entry({ sourceRef: "p-2", linkedPurchase: { supplierVat: "BE 0413.278.990", supplierName: "Onbekend" } }), inv),
      sameInvoiceEntry(entry({ sourceRef: "p-3", linkedPurchase: { supplierVat: null, supplierName: "Fictief Loonkantoor" } }), inv),
    ]).toEqual(Array(7).fill(true));
  });
  it("nee: alleen hetzelfde nummer, een andere leverancier, een ander nummer of een deel ervan", () => {
    expect([
      sameInvoiceEntry(entry({}), inv),
      sameInvoiceEntry(entry({ sourceRef: "fin-2", linkedCounterparty: "Andere Leverancier NV", description: "Factuur Andere Leverancier NV" }), inv),
      sameInvoiceEntry(entry({ sourceRef: "p-4", linkedPurchase: { supplierVat: "BE0999999922", supplierName: "Fictief Loonkantoor" }, lines: full, description: "Fictief Loonkantoor" }), inv),
      sameInvoiceEntry(entry({ reference: "005147", lines: full }), inv),
      sameInvoiceEntry(entry({ reference: "20310051471", lines: full }), inv),
      sameInvoiceEntry(entry({ reference: null, lines: full, description: "Fictief Loonkantoor" }), inv),
      sameInvoiceEntry(entry({ lines: full }), { ...inv, invoiceNumber: null }),
      sameInvoiceEntry(entry({ lines: [{ account: "613310", debit: 5721.49, credit: 0 }, { account: "440110", debit: 0, credit: 5721.49 }] }), inv),
    ]).toEqual(Array(8).fill(false));
  });
  it("naam van de leverancier: hele woorden, rechtsvormen tellen niet, een lege of te korte naam herkent niets", () => {
    expect([supplierNamedIn("Fictief Loonkantoor VZW", "factuur loonkantoor fictief bv"), supplierNamedIn("Fictief Loonkantoor VZW", "Loonkantoor"), supplierNamedIn("Fictief Loonkantoor VZW", "Fictieve loonkantoren"),
      supplierNamedIn("VZW", "vzw"), supplierNamedIn(null, "iets"), supplierNamedIn("AB NV", "ab nv")]).toEqual([true, false, false, false, false, false]);
  });
});

describe("rekeningkoppeling", () => {
  it("voorstel volgt de namen in het rekeningschema en is niets meer dan een voorstel", async () => {
    const a = await parse();
    const seen = a.rows.map((r) => ({ code: r.code, label: r.label }));
    const { rows, open } = suggestMapping(seen, CHART);
    const key = (r: MappingRow) => `${r.code}|${r.label}|${r.role}|${r.account}|${r.accountName}`;
    expect(rows.map(key).sort()).toEqual(MAPPING.map(key).sort());
    expect(open).toEqual([]);
    expect(SUGGESTED_ACCOUNTS).toMatchObject({ "618000": { account: "618001" }, "620020": { account: "620200" }, "620030": { account: "620300" }, "621200": { account: "621210" }, "621300": { account: "621310" },
      "623030": { account: "623030" }, "623220": { account: "623220" }, "623230": { account: "623230" }, "623270": { account: "623270" }, "613500": { account: "613310" }, "453000": { account: "453110" },
      "454000": { account: "454000" }, "455000": { account: "455000" }, "411000": { account: "411000" }, "440000": { account: null } });
  });
  it("ontbreekt de voorgestelde rekening, dan blijft de regel open: nooit de eigen 621200 of een andere rekening als uitweg", () => {
    const chart = CHART.filter((a) => a.number !== "621210");
    expect(suggestMapping([{ code: "621200", label: "Werkgeversbijdragen RSZ" }, { code: "699999", label: "Onbekend" }], chart)).toEqual({ rows: [], open: [{ code: "621200", label: "Werkgeversbijdragen RSZ" }, { code: "699999", label: "Onbekend" }] });
    expect(suggestMapping([{ code: "440000", label: "Leveranciers" }], [...CHART, { number: "440000", name: "Leveranciers oud", active: true }]).rows[0]).toMatchObject({ account: "440000" });
  });
  it("een soort aanvaardt alleen haar eigen rekeningfamilie; namen en centralisatierekening worden bewaakt", () => {
    const edit = (code: string, label: string, patch: Partial<MappingRow>) => MAPPING.map((m) => (m.code === code && m.label === label ? { ...m, ...patch } : m));
    const problems = (mapping: MappingRow[], chart = CHART) => mappingProblems(mapping, chart).map((r) => r.code);
    expect(problems(MAPPING)).toEqual([]);
    expect(problems(edit("613500", "Beheerskost", { account: "610000", accountName: "Huur" }))).toEqual(["rekening_past_niet"]);
    expect(problems(edit("620030", "Bezoldigingen arbeiders", { account: "613310", accountName: "Sociaal secretariaat" }))).toEqual(["rekening_past_niet"]);
    expect(problems(edit("454000", "RSZ werkgeversbijdragen", { account: "455000", accountName: "Te betalen nettolonen" }))).toEqual(expect.arrayContaining(["mapping_tegenstrijdig", "rekening_past_niet"]));
    expect(problems([...MAPPING, MAPPING[0]!])).toEqual(["mapping_dubbel"]);
    expect(problems(MAPPING, CHART.map((a) => (a.number === "621210" ? { ...a, name: "Iets anders" } : a)))).toEqual(["rekening_hernoemd"]);
    expect(problems(MAPPING, CHART.map((a) => (a.number === "453110" ? { ...a, active: false } : a)))).toEqual(["rekening_inactief"]);
    expect(problems(MAPPING, [...CHART, { number: "440000", name: "Leveranciers oud", active: true }])).toEqual(["leveranciersrekening"]);
    expect([supplierControlAccount(CHART), supplierControlAccount([])]).toEqual(["440110", null]);
  });
});

describe("Peppol-document", () => {
  it("leest partijen, bedragen en bijlagen; alleen ingesloten PDF's tellen als bron", async () => {
    const pdf = await invoicePdf();
    const f = ublFacts(ublXml({ attachments: [pdf], customerName: "Fictief &amp; Zoon BV" }));
    expect(f).toMatchObject({ root: "Invoice", typeCode: "380", documentCount: 1, currency: "EUR", invoiceNumber: INVOICE.number, supplierVat: "BE0413278990", customerVat: EMPLOYER_VAT, customerName: "Fictief & Zoon BV",
      exclCents: 569000, taxCents: 3150, inclCents: 572150, payableCents: 572150, attachmentMimes: ["application/pdf"], externalAttachments: 0 });
    expect(embeddedPdfs(ublXml({ attachments: [pdf, pdf] }))).toHaveLength(2);
    expect(embeddedPdfs(ublXml())).toHaveLength(0);
  });
});
