import { describe, expect, it } from "vitest";
import { extractPages } from "../payroll/pdf-pages.server";
import { isBalanced } from "../boekhouding";
import { AANKOOP, CHART, DEPARTMENTS, EMPLOYER_VAT, INVOICE, MAPPING, annexPdf, ublXml, type FixAnnex, type FixUbl } from "@/test/payroll-booking-fixtures";
import { normalizeVat, parseAnnex, periodOf } from "./annex";
import { evaluate, mappingProblems, supplierControlAccount, type ChartAccount, type InvoiceFacts, type Ledger, type MappingRow, type Settings } from "./rules";
import { embeddedPdfs, ublFacts } from "./ubl";

// Alles hier is verzonnen: bedrijf, factuur, bedragen en rekeningschema.
const invoice: InvoiceFacts = { id: "inv-1", source: "peppol", kind: "factuur", supplierVat: "BE 0413.278.990", invoiceNumber: INVOICE.number, invoiceDate: INVOICE.date, netCents: 575000, vatCents: 3150, totalCents: 578150, peppolMessageId: "msg-1" };
const settings: Settings = { enabled: true, employerVat: EMPLOYER_VAT, mapping: MAPPING };
const ledger: Ledger = { booked: [], invoiceBookedElsewhere: false, otherPayrollLines: 0, closedYears: [], lockedMonths: [] };
const annexOf = async (o?: FixAnnex) => parseAnnex(await extractPages(await annexPdf(o)));
const run = async (o: { annex?: FixAnnex | null; ubl?: FixUbl | null; invoice?: Partial<InvoiceFacts>; settings?: Partial<Settings>; chart?: ChartAccount[]; ledger?: Partial<Ledger> } = {}) =>
  evaluate({ invoice: { ...invoice, ...o.invoice }, ubl: o.ubl === null ? null : ublFacts(ublXml(o.ubl ?? {})), annex: o.annex === null ? null : await annexOf(o.annex ?? {}),
    settings: { ...settings, ...o.settings }, chart: o.chart ?? CHART, ledger: { ...ledger, ...o.ledger } });
const codes = (e: Awaited<ReturnType<typeof run>>) => (e.status === "te_controleren" ? e.reasons.map((r) => r.code) : []);
const sum = (l: { debit: number; credit: number }[], k: "debit" | "credit") => Math.round(l.reduce((a, x) => a + x[k], 0) * 100) / 100;

describe("bijlage lezen", () => {
  it("leest kop, beide dagboeken, afdelingen en houdt 'Totaal (niet boeken)' apart", async () => {
    const a = await annexOf();
    expect(a.issues).toEqual([]);
    expect(a).toMatchObject({ supplierVat: "BE0413278990", employerVat: EMPLOYER_VAT, documentId: INVOICE.documentId, period: "2031-03", invoiceNumber: INVOICE.number, invoiceDate: INVOICE.date, sections: ["divers", "aankoop"] });
    expect(a.rows.filter((r) => r.section === "divers")).toHaveLength(14);
    expect(a.rows.filter((r) => r.section === "aankoop")).toHaveLength(AANKOOP.length);
    expect(a.rows.some((r) => /niet boeken|totaal/i.test(r.label))).toBe(false);
    expect(a.grandTotals).toEqual({ divers: { debitCents: 1240000, creditCents: 1240000 }, aankoop: { debitCents: 578150, creditCents: 578150 } });
    expect(a.departmentTotals["001"]).toEqual({ debitCents: 660000, creditCents: 660000 });
    expect(a.rows.find((r) => r.code === "455000" && r.department === "003")).toMatchObject({ creditCents: 130000, debitCents: 0, departmentName: "Bestuurder" });
  });
  it("loopt door over meerdere pagina's", async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...DEPARTMENTS[0]!, code: String(i + 10) }));
    const a = await annexOf({ departments: many, diversTotal: ["59.400,00", "59.400,00"] });
    expect(a.issues).toEqual([]);
    expect(Object.keys(a.departmentTotals)).toHaveLength(9);
    expect(a.rows.filter((r) => r.section === "aankoop")).toHaveLength(AANKOOP.length);
  });
  it("meldt elke twijfel in plaats van te raden", async () => {
    expect((await annexOf({ extraDivers: ["Regularisatie vorige maand"] })).issues.map((i) => i.code)).toEqual(expect.arrayContaining(["correction", "unknown_line"]));
    expect((await annexOf({ extraHeader: ["Loonperiode: 02/2031"] })).issues.map((i) => i.code)).toContain("header_ambiguous");
    expect((await annexOf({ departments: [{ code: "001", name: "A", total: null, rows: [{ code: "620300", label: "Bezoldigingen arbeiders", debit: "-50,00" }] }] })).issues.map((i) => i.code)).toContain("row_not_positive");
    expect((await annexOf({ period: "13/2031" })).period).toBeNull();
  });
  it("normaliseert btw-nummers en periodes strikt", () => {
    expect(normalizeVat("be 0413.278.990")).toBe("BE0413278990");
    expect(normalizeVat("NL123456789B01")).toBeNull();
    expect([periodOf("03/2031"), periodOf("2031-03"), periodOf("maart 2031"), periodOf("Q1 2031")]).toEqual(["2031-03", "2031-03", "2031-03", null]);
  });
});

describe("Peppol-document", () => {
  it("leest totalen, btw-opsplitsing, lijnen en partijen in centen", () => {
    const f = ublFacts(ublXml());
    expect(f).toMatchObject({ root: "Invoice", documentCount: 1, typeCode: "380", currency: "EUR", otherCurrencies: [], invoiceNumber: INVOICE.number, issueDate: INVOICE.date,
      supplierVat: "BE0413278990", customerVat: EMPLOYER_VAT, supplierCountry: "BE", customerCountry: "BE", exclCents: 575000, taxCents: 3150, inclCents: 578150, payableCents: 578150 });
    expect(f.lines).toEqual([{ netCents: 340000, percent: 0 }, { netCents: 220000, percent: 0 }, { netCents: 15000, percent: 21 }]);
    expect(f.subtotals.map((s) => [s.percent, s.taxableCents, s.taxCents])).toEqual([[0, 560000, 0], [21, 15000, 3150]]);
  });
  it("vindt elke ingesloten PDF", async () => { expect(embeddedPdfs(ublXml({ attachments: [await annexPdf(), await annexPdf()] }))).toHaveLength(2); });
});

describe("beslissing", () => {
  it("gewone factuur: twee dagboeken in evenwicht, afdelingen uitgesplitst, eindtotaal niet meegeboekt", async () => {
    const e = await run();
    if (e.status !== "klaar") throw new Error(JSON.stringify(e.reasons));
    expect(e).toMatchObject({ period: "2031-03", diversDate: "2031-03-31", aankoopDate: "2031-04-05", supplierAccount: "440110", directDebit: false });
    expect(isBalanced(e.divers).ok && isBalanced(e.aankoop).ok).toBe(true);
    expect([sum(e.divers, "debit"), sum(e.divers, "credit")]).toEqual([12400, 12400]); // niet 24.800: het eindtotaal telt niet mee
    expect(e.divers).toHaveLength(14);
    expect(e.divers.find((l) => l.account === "620300")).toMatchObject({ debit: 5000, credit: 0, description: "Afd. 001 Arbeiders · Bezoldigingen arbeiders" });
    const by = (acc: string, k: "debit" | "credit") => sum(e.aankoop.filter((l) => l.account === acc), k);
    expect([by("454000", "debit"), by("453110", "debit"), by("613500", "debit"), by("411000", "debit"), by("440110", "credit")]).toEqual([3400, 2200, 150, 31.5, 5781.5]);
    expect(e.aankoop.find((l) => l.account === "613500")?.vat_grid).toBe("82");
    expect(e.aankoop.find((l) => l.account === "411000")?.vat_grid).toBe("59");
    expect(e.aankoop.some((l) => l.account === "440000")).toBe(false); // de code van het loonkantoor is geen rekening van dit bedrijf
  });
  it("domiciliëring alleen als bijlage én Peppol-document het zeggen", async () => {
    expect(await run({ annex: { directDebit: true }, ubl: { paymentMeans: "59" } })).toMatchObject({ status: "klaar", directDebit: true });
    expect(await run({ annex: { directDebit: true } })).toMatchObject({ status: "klaar", directDebit: false });
  });
  it("zonder bijlage wordt niets uit de factuur alleen afgeleid", async () => { expect(codes(await run({ annex: null }))).toContain("bijlage_ontbreekt"); });
  it("zonder origineel Peppol-document of niet via Peppol: controle", async () => {
    expect(codes(await run({ ubl: null }))).toContain("ubl_ontbreekt");
    expect(codes(await run({ invoice: { source: "mail", peppolMessageId: null } }))).toContain("geen_peppol");
  });
  it("verkeerde afzender of ander bedrijf", async () => {
    expect(codes(await run({ invoice: { supplierVat: "BE0999999999" } }))).toContain("andere_leverancier");
    expect(codes(await run({ ubl: { supplierVat: "BE0999999999" } }))).toContain("andere_leverancier");
    expect(codes(await run({ ubl: { customerVat: "BE0111111111" } }))).toContain("ander_bedrijf");
    expect(codes(await run({ annex: { employer: "Iemand Anders BV BE 0111.111.111" } }))).toContain("bijlage_ander_bedrijf");
    expect(codes(await run({ annex: { supplier: "Ander Kantoor BE 0999.999.999" } }))).toContain("bijlage_afzender");
    expect(codes(await run({ annex: { invoiceNumber: "FICT-2031-0099" } }))).toContain("bijlage_andere_factuur");
  });
  it("creditnota, ander documenttype, vreemde munt of buitenland", async () => {
    expect(codes(await run({ invoice: { kind: "creditnota" }, ubl: { root: "CreditNote" } }))).toContain("geen_factuur");
    expect(codes(await run({ ubl: { typeCode: "384" } }))).toContain("geen_factuur");
    expect(codes(await run({ ubl: { currency: "USD" } }))).toContain("munt");
    expect(codes(await run({ ubl: { supplierCountry: "NL" } }))).toContain("niet_binnenlands");
  });
  it("correctie of onbekende regel in de bijlage", async () => {
    expect(codes(await run({ annex: { extraDivers: ["Correctie loon februari"] } }))).toEqual(expect.arrayContaining(["bijlage_correction", "bijlage_unknown_line"]));
  });
  it("gemengde btw of afwijkende regeling", async () => {
    const mixed = await run({ ubl: { subtotals: [{ taxable: "5600.00", tax: "0.00", percent: "0", category: "E" }, { taxable: "100.00", tax: "21.00", percent: "21" }, { taxable: "50.00", tax: "3.00", percent: "6" }] } });
    expect(codes(mixed)).toEqual(expect.arrayContaining(["gemengde_btw", "btw_klopt_niet"]));
    expect(codes(await run({ ubl: { subtotals: [{ taxable: "5600.00", tax: "0.00", percent: "0", category: "AE" }, { taxable: "150.00", tax: "31.50", percent: "21" }] } }))).toContain("btw_regeling");
  });
  it("bedragen die niet overeenkomen met factuur of Peppol-document", async () => {
    expect(codes(await run({ invoice: { totalCents: 578250 } }))).toEqual(expect.arrayContaining(["bedragen_wijken_af", "bijlage_factuur_verschil"]));
    expect(codes(await run({ annex: { aankoop: AANKOOP.map((r) => (r.code === "613500" ? { ...r, debit: "140,00" } : r)) } }))).toEqual(expect.arrayContaining(["aankoop_niet_in_evenwicht", "bijlage_factuur_verschil"]));
    expect(codes(await run({ ubl: { lines: [{ net: "5600.00", percent: "0" }, { net: "150.00", percent: "21" }] } }))).toContain("factuurlijnen_wijken_af");
    expect(codes(await run({ ubl: { payable: "5000.00" } }))).toContain("te_betalen_wijkt_af");
  });
  it("afdeling uit evenwicht, fout afdelingstotaal of eindtotaal dat de afdelingen dubbel telt", async () => {
    const d0 = DEPARTMENTS[0]!;
    expect(codes(await run({ annex: { departments: [{ ...d0, rows: d0.rows.map((r) => (r.code === "455000" ? { ...r, credit: "3.500,00" } : r)) }, ...DEPARTMENTS.slice(1)] } }))).toEqual(expect.arrayContaining(["afdeling_niet_in_evenwicht", "afdelingstotaal_wijkt_af"]));
    expect(codes(await run({ annex: { departments: [{ ...d0, total: null }, ...DEPARTMENTS.slice(1)] } }))).toContain("afdelingstotaal_wijkt_af");
    expect(codes(await run({ annex: { diversTotal: ["24.800,00", "24.800,00"] } }))).toContain("eindtotaal_wijkt_af");
    expect(codes(await run({ annex: { diversTotal: null } }))).toContain("eindtotaal_wijkt_af");
  });
  it("koppeling: onbekende code, andere omschrijving, hernoemde of ontbrekende rekening, tegenstrijdig, verkeerde zijde", async () => {
    expect(codes(await run({ settings: { mapping: MAPPING.filter((m) => m.code !== "623000") } }))).toContain("code_niet_gekoppeld");
    expect(codes(await run({ annex: { departments: [{ ...DEPARTMENTS[0]!, rows: DEPARTMENTS[0]!.rows.map((r) => (r.code === "621000" ? { ...r, label: "Aanvullende sociale bijdragen" } : r)) }, ...DEPARTMENTS.slice(1)] } }))).toContain("omschrijving_wijkt_af");
    expect(codes(await run({ chart: CHART.map((a) => (a.number === "621000" ? { ...a, name: "Iets anders" } : a)) }))).toContain("rekening_hernoemd");
    expect(codes(await run({ chart: CHART.filter((a) => a.number !== "613500") }))).toContain("rekening_ontbreekt");
    expect(codes(await run({ chart: CHART.map((a) => (a.number === "455000" ? { ...a, active: false } : a)) }))).toContain("rekening_inactief");
    const dup: MappingRow[] = [...MAPPING, { ...MAPPING[0]!, account: "620200", accountName: "Bezoldigingen bedienden" }];
    expect(mappingProblems(dup, CHART).map((r) => r.code)).toContain("mapping_tegenstrijdig");
    expect(codes(await run({ annex: { aankoop: [...AANKOOP.slice(0, -1), { code: "620300", label: "Bezoldigingen arbeiders", debit: "1,00" }, AANKOOP.at(-1)!] } }))).toContain("onverwachte_boekingszijde");
    expect(codes(await run({ settings: { mapping: [] } }))).toContain("mapping_ontbreekt");
  });
  it("een bestaande rekening 621200 wordt niet stilzwijgend gebruikt voor de werkgeversregel", async () => {
    const wrong = MAPPING.map((m) => (m.code === "621000" ? { ...m, account: "621200" } : m)); // naam hoort bij 621000, niet bij 621200
    expect(codes(await run({ settings: { mapping: wrong } }))).toContain("rekening_hernoemd");
  });
  it("leveranciersrekening volgt de bestaande centralisatierekening, niet een vast 440000", async () => {
    expect(supplierControlAccount(CHART)).toBe("440110");
    const with440: ChartAccount[] = [...CHART, { number: "440000", name: "Leveranciers", active: true }];
    expect(supplierControlAccount(with440)).toBe("440000");
    expect(codes(await run({ chart: with440 }))).toContain("leveranciersrekening");
  });
  it("tweede factuur voor dezelfde periode, hergebruikte bijlage, al geboekt, bestaande loonboeking, afgesloten periode", async () => {
    expect(codes(await run({ ledger: { booked: [{ invoiceId: "andere", period: "2031-03", documentId: "X" }] } }))).toContain("tweede_factuur_periode");
    expect(codes(await run({ ledger: { booked: [{ invoiceId: "andere", period: "2031-01", documentId: INVOICE.documentId }] } }))).toContain("bijlage_al_gebruikt");
    expect(codes(await run({ ledger: { invoiceBookedElsewhere: true } }))).toContain("al_geboekt");
    expect(codes(await run({ ledger: { otherPayrollLines: 2 } }))).toContain("bestaande_loonboeking");
    expect(codes(await run({ ledger: { closedYears: ["2031"] } }))).toContain("periode_afgesloten");
    expect(codes(await run({ ledger: { lockedMonths: ["2031-04"] } }))).toContain("periode_afgesloten");
  });
  it("loonperiode ontbreekt of is onwaarschijnlijk", async () => {
    expect(codes(await run({ annex: { period: null } }))).toContain("periode_onbekend");
    expect(codes(await run({ annex: { period: "05/2031" } }))).toContain("periode_onwaarschijnlijk");
    expect(codes(await run({ annex: { period: "10/2030" } }))).toContain("periode_onwaarschijnlijk");
  });
});
