/**
 * Decides whether one payroll invoice of the trusted payroll office can be booked, and builds the
 * two journal entries when it can. Pure: no database, no clock. Every doubt becomes a reason and
 * the invoice goes to review; there is no fallback booking. Amounts are integer cents until the
 * entries are built.
 */
import type { JLine } from "../boekhouding";
import { normalizeVat, type AnnexRow, type ParsedAnnex } from "./annex";
import type { UblFacts } from "./ubl";

/** The only issuer this automation trusts (Sodiwe VZW). Not configurable. */
export const TRUSTED_SUPPLIER_VAT = "BE0413278990";
export const BOOKING_SOURCE = "loonfactuur";

export const ROLES = ["kost", "bv", "rsz", "netto", "beheerskost", "btw", "leverancier"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABEL: Record<Role, string> = {
  kost: "Loonkost (debet, Divers)", bv: "Bedrijfsvoorheffing (453)", rsz: "RSZ / sociale zekerheid (454)", netto: "Nettolonen (455)",
  beheerskost: "Beheerskost sociaal secretariaat (21% btw)", btw: "Aftrekbare btw (411)", leverancier: "Leverancier (centralisatierekening)",
};
/** One payroll-office code → one account of this company, confirmed by the owner with the account's name at that moment. */
export type MappingRow = { code: string; label: string; role: Role; account: string; accountName: string };
export type ChartAccount = { number: string; name: string; active: boolean };
export type Settings = { enabled: boolean; employerVat: string | null; mapping: MappingRow[] };

export type InvoiceFacts = {
  id: string; source: string; kind: string; supplierVat: string | null; invoiceNumber: string | null; invoiceDate: string | null;
  netCents: number; vatCents: number; totalCents: number; peppolMessageId: string | null;
};
export type Ledger = {
  /** Booked payroll invoices of this supplier: which period and annex each one used. */
  booked: { invoiceId: string; period: string; documentId: string | null }[];
  /** A purchase-journal entry for this invoice already exists outside this feature (by invoice id or number). */
  invoiceBookedElsewhere: boolean;
  /** Lines of another source in the payroll month, outside the bank, purchase and sales journals, that credit 453/454/455 or debit 618/62x. */
  otherPayrollLines: number;
  closedYears: string[]; lockedMonths: string[];
};
export type Reason = { code: string; message: string };
export type Evaluation =
  | { status: "klaar"; period: string; diversDate: string; aankoopDate: string; divers: JLine[]; aankoop: JLine[]; directDebit: boolean; supplierAccount: string }
  | { status: "te_controleren"; reasons: Reason[] };

const norm = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const sameName = (a: string, b: string) => norm(a) === norm(b);
const eur = (cents: number) => Math.round(cents) / 100;
export const centsOfNumber = (n: number) => Math.round(n * 100);
export const lastDayOf = (period: string) => { const [y = 0, m = 1] = period.split("-").map(Number); return `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));

const ROLE_ACCOUNT: Record<Role, RegExp> = { kost: /^(618|620|621|623)/, bv: /^453/, rsz: /^454/, netto: /^455/, beheerskost: /^61(?!8)/, btw: /^411/, leverancier: /^440/ };
const ALLOWED: Record<string, "debit" | "credit"> = {
  "divers:kost": "debit", "divers:bv": "credit", "divers:rsz": "credit", "divers:netto": "credit",
  "aankoop:rsz": "debit", "aankoop:bv": "debit", "aankoop:beheerskost": "debit", "aankoop:btw": "debit", "aankoop:leverancier": "credit",
};

/** The canonical supplier control account, chosen exactly like the database route fin_active_control_account. */
export function supplierControlAccount(chart: ChartAccount[]): string | null {
  const c = chart.filter((a) => a.active && a.number.startsWith("440")).map((a) => a.number).sort();
  return c.includes("440000") ? "440000" : c[0] ?? null;
}

/** Problems of the owner's mapping against today's chart of accounts. Empty = usable. Never repairs anything. */
export function mappingProblems(mapping: MappingRow[], chart: ChartAccount[]): Reason[] {
  const out: Reason[] = [];
  const add = (code: string, message: string) => out.push({ code, message });
  if (!mapping.length) add("mapping_ontbreekt", "Er is nog geen rekeningkoppeling bevestigd.");
  const seen = new Map<string, string>();
  const control = supplierControlAccount(chart);
  for (const row of mapping) {
    if (seen.has(row.code) && seen.get(row.code) !== row.account) add("mapping_tegenstrijdig", `Code ${row.code} is aan twee rekeningen gekoppeld.`);
    else if (seen.has(row.code)) add("mapping_dubbel", `Code ${row.code} staat twee keer in de koppeling.`);
    seen.set(row.code, row.account);
    const account = chart.find((a) => a.number === row.account);
    if (!account) { add("rekening_ontbreekt", `Rekening ${row.account} (code ${row.code}) bestaat niet in het rekeningschema.`); continue; }
    if (!account.active) add("rekening_inactief", `Rekening ${row.account} is niet actief.`);
    if (!sameName(account.name, row.accountName)) add("rekening_hernoemd", `Rekening ${row.account} heet nu "${account.name}", bevestigd was "${row.accountName}". Bevestig de koppeling opnieuw.`);
    if (!ROLE_ACCOUNT[row.role].test(row.account)) add("rekening_past_niet", `Rekening ${row.account} past niet bij de rol "${ROLE_LABEL[row.role]}" van code ${row.code}.`);
    if (row.role === "leverancier" && row.account !== control) add("leveranciersrekening", `De leveranciersrekening moet de centralisatierekening ${control ?? "(ontbreekt)"} zijn, niet ${row.account}.`);
  }
  return out;
}

const ANNEX_ISSUE: Record<string, string> = {
  correction: "De bijlage bevat een correctie of regularisatie.", unknown_line: "De bijlage bevat een regel die niet herkend wordt.",
  row_unreadable: "Een boekingsregel in de bijlage is niet eenduidig leesbaar.", row_not_positive: "De bijlage bevat een nul- of negatief bedrag.",
  header_ambiguous: "De bijlage noemt twee verschillende waarden voor hetzelfde gegeven.", header_unreadable: "Een gegeven bovenaan de bijlage is niet leesbaar.",
  total_unreadable: "Een totaalregel in de bijlage is niet leesbaar of komt twee keer voor.", line_after_total: "Er staan regels na het eindtotaal van een dagboek.",
  section_repeated: "Een dagboek komt twee keer voor in de bijlage.", department_outside_divers: "Er staat een afdeling buiten het Divers dagboek.",
};

export function evaluate(x: { invoice: InvoiceFacts; ubl: UblFacts | null; annex: ParsedAnnex | null; settings: Settings; chart: ChartAccount[]; ledger: Ledger; extraReasons?: Reason[] }): Evaluation {
  const reasons: Reason[] = [...(x.extraReasons ?? [])];
  const add = (code: string, message: string) => { if (!reasons.some((r) => r.code === code && r.message === message)) reasons.push({ code, message }); };
  const { invoice: inv, ubl, annex, settings, chart, ledger } = x;

  // 1. The document itself: the trusted issuer, an ordinary domestic EUR invoice that arrived once over Peppol.
  if (normalizeVat(inv.supplierVat) !== TRUSTED_SUPPLIER_VAT) add("andere_leverancier", "De factuur komt niet van het vertrouwde sociaal secretariaat (btw-nummer wijkt af).");
  if (inv.source !== "peppol" || !inv.peppolMessageId) add("geen_peppol", "De factuur is niet als Peppol-document ontvangen.");
  if (inv.kind !== "factuur") add("geen_factuur", "Het document is geen gewone factuur (creditnota of ander type).");
  if (!inv.invoiceNumber || !inv.invoiceDate) add("factuurgegevens", "Factuurnummer of factuurdatum ontbreekt.");
  const employer = normalizeVat(settings.employerVat);
  if (!employer) add("werkgever_onbekend", "Het eigen btw-nummer is niet bevestigd in de instellingen.");
  if (!ubl) add("ubl_ontbreekt", "Het originele Peppol-document is niet bewaard.");
  else {
    if (ubl.root !== "Invoice" || ubl.typeCode !== "380" || ubl.documentCount !== 1) add("geen_factuur", "Het Peppol-document is geen enkele gewone factuur (type 380).");
    if (ubl.currency !== "EUR" || ubl.otherCurrencies.length) add("munt", "De factuur is niet volledig in euro.");
    if (ubl.supplierVat !== TRUSTED_SUPPLIER_VAT) add("andere_leverancier", "Het btw-nummer van de afzender in het Peppol-document wijkt af.");
    if (ubl.supplierCountry !== "BE" || ubl.customerCountry !== "BE") add("niet_binnenlands", "De factuur is geen binnenlandse factuur.");
    if (employer && ubl.customerVat !== employer) add("ander_bedrijf", "De factuur is niet aan dit bedrijf gericht.");
    if (ubl.invoiceNumber !== inv.invoiceNumber || ubl.issueDate !== inv.invoiceDate) add("document_wijkt_af", "Factuurnummer of -datum verschilt van het Peppol-document.");
    if (ubl.exclCents !== inv.netCents || ubl.taxCents !== inv.vatCents || ubl.inclCents !== inv.totalCents) add("bedragen_wijken_af", "De bedragen van de factuur verschillen van het Peppol-document.");
    if (ubl.payableCents !== ubl.inclCents) add("te_betalen_wijkt_af", "Het te betalen bedrag verschilt van het factuurtotaal (voorschot of afronding).");
    if (ubl.subtotals.some((s) => s.percent !== 0 && s.percent !== 21)) add("gemengde_btw", "De factuur bevat een ander btw-tarief dan 0% en 21%.");
    if (ubl.subtotals.some((s) => s.category !== null && !["S", "E", "Z", "O"].includes(s.category))) add("btw_regeling", "De factuur gebruikt een afwijkende btw-regeling (verlegd of intracommunautair).");
  }

  // 2. The mapping and the chart, exactly as confirmed.
  for (const r of mappingProblems(settings.mapping, chart)) add(r.code, r.message);
  const control = supplierControlAccount(chart);
  if (!control) add("leveranciersrekening", "Er is geen actieve centralisatierekening leveranciers (440).");
  const byCode = new Map(settings.mapping.map((m) => [m.code, m]));

  // 3. The annex: identified, belonging to this invoice, and readable without a single doubt.
  let period: string | null = null;
  const divers: JLine[] = [], aankoop: JLine[] = [];
  if (!annex) add("bijlage_ontbreekt", "De boekhoudbijlage van het sociaal secretariaat ontbreekt. Uit de factuur alleen wordt geen loonboeking afgeleid.");
  else {
    for (const i of annex.issues) add(`bijlage_${i.code}`, `${ANNEX_ISSUE[i.code] ?? "De bijlage is niet eenduidig."}${i.page ? ` (pagina ${i.page})` : ""}`);
    if (!annex.documentId) add("bijlage_zonder_nummer", "De bijlage heeft geen documentnummer.");
    if (annex.supplierVat !== TRUSTED_SUPPLIER_VAT) add("bijlage_afzender", "De bijlage komt niet van het vertrouwde sociaal secretariaat.");
    if (employer && annex.employerVat !== employer) add("bijlage_ander_bedrijf", "De bijlage hoort bij een andere werkgever.");
    if (!annex.invoiceNumber || annex.invoiceNumber !== inv.invoiceNumber) add("bijlage_andere_factuur", "De bijlage verwijst niet naar deze factuur.");
    if (annex.invoiceDate && annex.invoiceDate !== inv.invoiceDate) add("bijlage_andere_factuur", "De factuurdatum op de bijlage verschilt van de factuur.");
    if (!annex.sections.includes("divers") || !annex.sections.includes("aankoop")) add("bijlage_onvolledig", "De bijlage bevat niet zowel het Divers dagboek als het Aankoopdagboek.");
    period = annex.period;
    if (!period) add("periode_onbekend", "De loonperiode staat niet eenduidig op de bijlage.");
    else if (inv.invoiceDate) {
      const gap = monthsBetween(period, inv.invoiceDate.slice(0, 7));
      if (gap < 0 || gap > 3) add("periode_onwaarschijnlijk", "De loonperiode ligt na de factuurdatum of meer dan drie maanden ervoor.");
    }

    const sums = { rsz: 0, bv: 0, beheerskost: 0, btw: 0, leverancier: 0 };
    const depts = new Map<string, { d: number; c: number }>();
    const line = (row: AnnexRow, m: MappingRow): JLine => ({
      account: m.account, debit: eur(row.debitCents), credit: eur(row.creditCents),
      description: row.department ? `Afd. ${row.department}${row.departmentName ? ` ${row.departmentName}` : ""} · ${row.label}` : row.label,
      ...(row.section === "aankoop" && m.role === "beheerskost" ? { vat_grid: "82" } : {}), ...(m.role === "btw" ? { vat_grid: "59" } : {}),
    });
    for (const row of annex.rows) {
      const m = byCode.get(row.code);
      if (!m) { add("code_niet_gekoppeld", `Code ${row.code} (${row.label}) uit de bijlage is niet gekoppeld aan een rekening.`); continue; }
      if (!sameName(m.label, row.label)) { add("omschrijving_wijkt_af", `Code ${row.code} heet op de bijlage "${row.label}", bevestigd was "${m.label}".`); continue; }
      const want = ALLOWED[`${row.section}:${m.role}`];
      const side = row.debitCents > 0 ? "debit" : "credit";
      if (!want || want !== side) { add("onverwachte_boekingszijde", `Code ${row.code} staat aan een onverwachte zijde of in een onverwacht dagboek.`); continue; }
      if (row.section === "divers") {
        if (!row.department) { add("regel_zonder_afdeling", "Een regel van het Divers dagboek hoort niet bij een afdeling."); continue; }
        const d = depts.get(row.department) ?? { d: 0, c: 0 };
        d.d += row.debitCents; d.c += row.creditCents; depts.set(row.department, d);
        divers.push(line(row, m));
      } else {
        sums[m.role as keyof typeof sums] += row.debitCents + row.creditCents;
        aankoop.push(line(row, m));
      }
    }
    // Divers: each department balances and agrees with its own total; the grand total is only compared, never added.
    let dTot = 0, cTot = 0;
    if (!depts.size) add("divers_leeg", "Het Divers dagboek bevat geen afdelingen.");
    for (const [code, d] of depts) {
      dTot += d.d; cTot += d.c;
      if (d.d !== d.c || d.d === 0) add("afdeling_niet_in_evenwicht", `Afdeling ${code} is niet in evenwicht.`);
      const t = annex.departmentTotals[code];
      if (!t || t.debitCents !== d.d || t.creditCents !== d.c) add("afdelingstotaal_wijkt_af", `Het totaal van afdeling ${code} ontbreekt of klopt niet met de regels.`);
    }
    for (const code of Object.keys(annex.departmentTotals)) if (!depts.has(code)) add("afdelingstotaal_wijkt_af", `Totaal van afdeling ${code} zonder regels.`);
    const g = annex.grandTotals.divers;
    if (!g || g.debitCents !== dTot || g.creditCents !== cTot) add("eindtotaal_wijkt_af", "Het eindtotaal van het Divers dagboek ontbreekt of klopt niet met de afdelingen.");
    // Aankoop: the three invoice lines, the VAT and the supplier total, each against the official document.
    const excl = sums.rsz + sums.bv + sums.beheerskost;
    if (!sums.rsz || !sums.bv || !sums.beheerskost) add("aankoop_onvolledig", "Het Aankoopdagboek mist RSZ, bedrijfsvoorheffing of beheerskost.");
    if (aankoop.filter((l) => l.credit > 0).length !== 1) add("aankoop_onvolledig", "Het Aankoopdagboek heeft niet precies één leveranciersregel.");
    if (excl + sums.btw !== sums.leverancier) add("aankoop_niet_in_evenwicht", "Het Aankoopdagboek is niet in evenwicht.");
    const ga = annex.grandTotals.aankoop;
    if (ga && (ga.debitCents !== excl + sums.btw || ga.creditCents !== sums.leverancier)) add("eindtotaal_wijkt_af", "Het eindtotaal van het Aankoopdagboek klopt niet met de regels.");
    if (excl !== inv.netCents || sums.btw !== inv.vatCents || sums.leverancier !== inv.totalCents) add("bijlage_factuur_verschil", "De bedragen van het Aankoopdagboek verschillen van de factuur (excl., btw of totaal).");
    if (Math.abs(sums.btw - Math.round(sums.beheerskost * 0.21)) > 1) add("btw_klopt_niet", "De btw is niet 21% van de beheerskost.");
    if (ubl) {
      const at21 = ubl.subtotals.filter((s) => s.percent === 21), at0 = ubl.subtotals.filter((s) => s.percent === 0);
      const sum = (l: { taxableCents: number; taxCents: number }[], k: "taxableCents" | "taxCents") => l.reduce((a, s) => a + s[k], 0);
      if (sum(at21, "taxableCents") !== sums.beheerskost || sum(at21, "taxCents") !== sums.btw || sum(at0, "taxableCents") !== sums.rsz + sums.bv || sum(at0, "taxCents") !== 0)
        add("btw_klopt_niet", "De btw-opsplitsing van het Peppol-document past niet bij de bijlage.");
      const want = [sums.rsz, sums.bv, sums.beheerskost].sort((a, b) => a - b), got = ubl.lines.map((l) => l.netCents).sort((a, b) => a - b);
      const fee = ubl.lines.filter((l) => l.percent === 21);
      if (ubl.lines.length !== 3 || want.some((v, i) => v !== got[i]) || fee.length !== 1 || fee[0]?.netCents !== sums.beheerskost || ubl.lines.some((l) => l.percent !== 21 && l.percent !== 0))
        add("factuurlijnen_wijken_af", "De factuur heeft niet de drie gewone lijnen (sociale bijdragen, bedrijfsvoorheffing, beheerskost) met de bedragen van de bijlage.");
    }
  }

  // 4. What is already in the books.
  if (ledger.booked.some((b) => b.invoiceId !== inv.id && b.period === period)) add("tweede_factuur_periode", "Voor deze loonperiode is al een loonfactuur geboekt. Een tweede factuur vraagt controle.");
  if (annex?.documentId && ledger.booked.some((b) => b.invoiceId !== inv.id && b.documentId === annex.documentId)) add("bijlage_al_gebruikt", "Deze bijlage is al bij een andere factuur geboekt.");
  if (ledger.invoiceBookedElsewhere) add("al_geboekt", "Deze factuur staat al in het aankoopdagboek.");
  if (ledger.otherPayrollLines > 0) add("bestaande_loonboeking", "In deze loonmaand staan al loonboekingen uit een andere bron. Dubbel boeken wordt niet geriskeerd.");
  const dates = [period ? lastDayOf(period) : null, inv.invoiceDate].filter((d): d is string => !!d);
  if (dates.some((d) => ledger.closedYears.includes(d.slice(0, 4)) || ledger.lockedMonths.includes(d.slice(0, 7)))) add("periode_afgesloten", "De loonmaand of de factuurmaand is afgesloten.");

  if (reasons.length || !period || !inv.invoiceDate || !control) return { status: "te_controleren", reasons: reasons.length ? reasons : [{ code: "onvolledig", message: "De gegevens zijn onvolledig." }] };
  return { status: "klaar", period, diversDate: lastDayOf(period), aankoopDate: inv.invoiceDate, divers, aankoop, directDebit: annex?.directDebit === true && (ubl?.paymentMeansCodes.some((c) => c === "49" || c === "59") ?? false), supplierAccount: control };
}
