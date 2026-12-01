import { describe, expect, it } from "vitest";
import { isBalanced } from "../boekhouding";
import { CHART, DEPARTMENTS, EMPLOYER_VAT, INVOICE, MAPPING, aggregateOf, invoicePdf, ublXml, type FixDept, type FixDoc, type FixUbl } from "@/test/payroll-booking-fixtures";
import { amountCents, normalizeVat, parseAnnex, periodOf, printedNumberMatches, shortInvoiceNumber } from "./annex";
import { extractAnnexPages } from "./annex-pdf.server";
import { SUGGESTED_ACCOUNTS, bankWindowEnd, evaluate, mappingProblems, suggestMapping, supplierControlAccount, type ChartAccount, type InvoiceFacts, type Ledger, type MappingRow, type Settings } from "./rules";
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
    expect(a).toMatchObject({ pageCount: 6, journalPages: [3, 4, 5, 6], pageSequences: [1, 2, 3, 4], invoiceNumber: "2031/000042", invoiceDate: "2031-04-05", period: "2031-03", employerLine: "123456 Fictief Bedrijf BV",
      invoicePage: { vats: ["BE0123456749", "BE0413278990"], printedNumber: "000042", invoiceDate: "2031-04-05", period: "2031-03", directDebit: true } });
    expect(a.departments.map((d) => d.code)).toEqual(["001", "002", "003"]);
    expect([a.rows.filter((r) => r.section === "divers").length, a.rows.filter((r) => r.section === "aankoop").length, a.sectionTotals.length]).toEqual([14, 17, 6]);
    expect(a.aggregate).toMatchObject({ page: 6, totals: { divers: { debitCents: 1240000, creditCents: 1240000 }, aankoop: { debitCents: 572150, creditCents: 572150 } } });
    expect(a.rows.some((r) => r.department === "totaal")).toBe(false);
  });
  it("het Aankoopdagboek zonder eigen kolomkop gebruikt de kolommen van het Divers dagboek op dezelfde pagina, alleen als de bedragen in dezelfde band staan", async () => {
    expect((await parse({ departments: dept(0, { aankoop: swap(DEPARTMENTS[0]!.aankoop, 3, { ...DEPARTMENTS[0]!.aankoop[3]!, dx: -30 }) }) })).issues).toEqual([expect.objectContaining({ code: "row_unreadable", page: 3, detail: "453000" })]);
    expect((await parse({ aankoopHeader: true, departments: dept(0, { aankoop: swap(DEPARTMENTS[0]!.aankoop, 3, { ...DEPARTMENTS[0]!.aankoop[3]!, dx: -30 }) }) })).issues).toEqual([]);
  });
  it("een bedrag dat over beide kolommen ligt of buiten een dagboek staat, wordt niet gelezen", async () => {
    expect((await parse({ departments: dept(0, { divers: swap(DEPARTMENTS[0]!.divers, 0, { ...DEPARTMENTS[0]!.divers[0]!, dx: 45 }) }) })).issues.map((i) => i.code)).toContain("row_unreadable");
    expect((await parse({ departments: dept(1, { diversTotal: null }) })).issues.map((i) => i.code)).toEqual(["section_order", "section_unclosed"]);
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
    for (const doc of [{ thousands: " " as const }, { aankoopHeader: true }, { splitPages: true }, { sequences: false }, { printedNumber: "42" }, { printedNumber: "2031/000042" }]) expect((await run({ doc })).status, JSON.stringify(doc)).toBe("klaar");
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
    ["journaalposten verwijzen naar het korte nummer in plaats van het volledige", { doc: { journalNumber: "000042" } }, "bijlage_andere_factuur"],
    ["journaalposten van een andere factuur", { doc: { journalNumber: "2031/000043" } }, "bijlage_andere_factuur"],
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
