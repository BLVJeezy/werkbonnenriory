/**
 * Decides whether one payroll invoice of the trusted payroll office can be booked, and builds the
 * two journal entries when it can. Pure: no database, no clock. Every doubt becomes a reason and
 * the invoice goes to review; there is no fallback booking. Amounts are integer cents until the
 * entries are built.
 */
import type { JLine } from "../boekhouding";
import { normalizeInvoiceNumber, normalizeVat, printedNumberMatches, type AnnexRow, type AnnexSection, type ParsedAnnex } from "./annex";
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
/** One line of the payroll office (code + description as printed) → one account of this company, confirmed by the owner with the account's name at that moment. */
export type MappingRow = { code: string; label: string; role: Role; account: string; accountName: string };
export type ChartAccount = { number: string; name: string; active: boolean };
export type Settings = { enabled: boolean; employerVat: string | null; mapping: MappingRow[]; unattended: boolean; unattendedFrom: string | null };

export type InvoiceFacts = {
  id: string; source: string; kind: string; supplierVat: string | null; invoiceNumber: string | null; invoiceDate: string | null;
  netCents: number; vatCents: number; totalCents: number; peppolMessageId: string | null;
};
export type Ledger = {
  /** Booked payroll invoices of this supplier: which period and which original PDF each one used. */
  booked: { invoiceId: string; period: string; annexSha256: string | null }[];
  /** A purchase-journal entry that is this invoice already exists (see sameInvoiceEntry: by invoice id, or by number together with the supplier or the amounts). */
  invoiceBookedElsewhere: boolean;
  /** Lines of another source in the payroll month, outside the bank, purchase and sales journals, that credit 453/454/455 or debit 618/62x. */
  otherPayrollLines: number;
  /** Bank-journal lines that debit a payroll cost account (618/620/621/623) from the first day of the payroll month up to the invoice date: wages or advances already booked as cost. */
  bankPayrollLines: number;
  /** Bank entries linked to this invoice that debit anything other than the supplier control account. */
  settlementConflicts: number;
  closedYears: string[]; lockedMonths: string[];
};
/**
 * Is a purchase-journal entry of another origin a booking of THIS invoice? The identity of a payroll invoice is its company,
 * the supplier's VAT number and its invoice number (upper case, no white space). A bare invoice number is not an identity:
 * another supplier may use the same number. The database function payroll_booking_same_invoice decides the same way.
 *  1. The entry's source is this purchase invoice → yes.
 *  2. Otherwise the reference must be exactly this invoice number, and one of:
 *     - the entry's source is another purchase invoice with a known VAT number → yes only when it is the same supplier;
 *     - the supplier's name stands in the entry's description or in the counterparty of the Finance document it came from;
 *     - the entry credits the supplier account for exactly the invoice total, or debits 453/454.
 * A manual entry with the same number but none of these is left alone. Not a complete duplicate check: an entry without
 * the invoice number as reference is never recognised.
 */
export type LedgerEntryFacts = {
  sourceRef: string | null; reference: string | null; description: string | null;
  /** The purchase invoice or Finance document the entry's source points at, when there is one. */
  linkedPurchase: { supplierVat: string | null; supplierName: string | null } | null; linkedCounterparty: string | null;
  lines: { account: string; debit: number; credit: number }[];
};
export const referenceKey = (v: string | null | undefined) => (v ?? "").replace(/\s/g, "").toUpperCase() || null;
const LEGAL_FORMS = new Set(["vzw", "bv", "nv", "bvba", "srl", "sa", "asbl", "cv", "cvba", "vof", "comm", "v"]);
const words = (v: string | null | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
/** Every distinguishing word of the supplier's name (legal forms and words under three letters aside) stands as a whole word in the text. */
export function supplierNamedIn(supplierName: string | null, text: string | null): boolean {
  const need = words(supplierName).filter((w) => w.length >= 3 && !LEGAL_FORMS.has(w)), hay = new Set(words(text));
  return need.length > 0 && need.every((w) => hay.has(w));
}
export function sameInvoiceEntry(e: LedgerEntryFacts, inv: { id: string; invoiceNumber: string | null; supplierVat: string | null; supplierName: string | null; totalCents: number }): boolean {
  if (e.sourceRef === inv.id) return true;
  const key = referenceKey(inv.invoiceNumber);
  if (!key || referenceKey(e.reference) !== key) return false;
  const linkedVat = normalizeVat(e.linkedPurchase?.supplierVat);
  if (linkedVat) return linkedVat === normalizeVat(inv.supplierVat);
  if ([e.description, e.linkedCounterparty, e.linkedPurchase?.supplierName ?? null].some((t) => supplierNamedIn(inv.supplierName, t))) return true;
  const supplierCredit = e.lines.filter((l) => l.account.startsWith("440")).reduce((n, l) => n + centsOfNumber(l.credit) - centsOfNumber(l.debit), 0);
  return (inv.totalCents > 0 && supplierCredit === inv.totalCents) || e.lines.some((l) => l.debit > 0 && /^45[34]/.test(l.account));
}

export type Reason = { code: string; message: string };
export type Evaluation =
  | { status: "klaar"; period: string; diversDate: string; aankoopDate: string; divers: JLine[]; aankoop: JLine[]; directDebit: boolean; supplierAccount: string }
  | { status: "te_controleren"; reasons: Reason[] };

const norm = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
export const sameName = (a: string, b: string) => norm(a) === norm(b);
const containsName = (text: string, name: string) => norm(name) !== "" && ` ${norm(text)} `.includes(` ${norm(name)} `);
const eur = (cents: number) => Math.round(cents) / 100;
export const centsOfNumber = (n: number) => Math.round(n * 100);
export const lastDayOf = (period: string) => { const [y = 0, m = 1] = period.split("-").map(Number); return `${period}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
/** Last day on which a bank line can still be wage cash for this payroll run: the invoice date, or the end of the payroll month when that is later. */
export const bankWindowEnd = (period: string, invoiceDate: string | null) => { const end = lastDayOf(period); return invoiceDate && invoiceDate > end ? invoiceDate : end; };

/** The account families a role may use. Nothing outside these is ever accepted, whatever the owner picks. */
export const ROLE_ACCOUNT: Record<Role, RegExp> = { kost: /^(618|620|621|623)/, bv: /^453/, rsz: /^454/, netto: /^455/, beheerskost: /^613/, btw: /^411/, leverancier: /^440/ };
export const PAYROLL_COST = /^(618|620|621|623)/;
const ALLOWED: Record<string, "debit" | "credit"> = {
  "divers:kost": "debit", "divers:bv": "credit", "divers:rsz": "credit", "divers:netto": "credit",
  "aankoop:rsz": "debit", "aankoop:bv": "debit", "aankoop:beheerskost": "debit", "aankoop:btw": "debit", "aankoop:leverancier": "credit",
};

/** The canonical supplier control account, chosen exactly like the database route fin_active_control_account. */
export function supplierControlAccount(chart: ChartAccount[]): string | null {
  const c = chart.filter((a) => a.active && a.number.startsWith("440")).map((a) => a.number).sort();
  return c.includes("440000") ? "440000" : c[0] ?? null;
}

/**
 * Proposal only, never saved by itself: the payroll office's code → this company's account as named
 * in its chart. `null` = the canonical supplier control account. The owner confirms every row;
 * 621200 of the payroll office is NOT this company's own 621200.
 */
export const SUGGESTED_ACCOUNTS: Record<string, { role: Role; account: string | null }> = {
  "618000": { role: "kost", account: "618001" }, "620020": { role: "kost", account: "620200" }, "620030": { role: "kost", account: "620300" },
  "621200": { role: "kost", account: "621210" }, "621300": { role: "kost", account: "621310" },
  "623030": { role: "kost", account: "623030" }, "623220": { role: "kost", account: "623220" }, "623230": { role: "kost", account: "623230" }, "623270": { role: "kost", account: "623270" },
  "613500": { role: "beheerskost", account: "613310" }, "453000": { role: "bv", account: "453110" }, "454000": { role: "rsz", account: "454000" },
  "455000": { role: "netto", account: "455000" }, "411000": { role: "btw", account: "411000" }, "440000": { role: "leverancier", account: null },
};
/** Rows the owner can take over into the form for lines seen on a checked document. A line without a known proposal, or whose account is not active in the chart, is listed as open. */
export function suggestMapping(seen: { code: string; label: string }[], chart: ChartAccount[]): { rows: MappingRow[]; open: { code: string; label: string }[] } {
  const rows: MappingRow[] = [], open: { code: string; label: string }[] = [];
  for (const s of seen) {
    if (rows.some((r) => r.code === s.code && sameName(r.label, s.label)) || open.some((r) => r.code === s.code && sameName(r.label, s.label))) continue;
    const p = SUGGESTED_ACCOUNTS[s.code];
    const number = p ? p.account ?? supplierControlAccount(chart) : null;
    const account = chart.find((a) => a.number === number && a.active);
    if (!p || !account) open.push(s); else rows.push({ code: s.code, label: s.label, role: p.role, account: account.number, accountName: account.name });
  }
  return { rows, open };
}

/** Problems of the owner's mapping against today's chart of accounts. Empty = usable. Never repairs anything. */
export function mappingProblems(mapping: MappingRow[], chart: ChartAccount[]): Reason[] {
  const out: Reason[] = [];
  const add = (code: string, message: string) => out.push({ code, message });
  if (!mapping.length) add("mapping_ontbreekt", "Er is nog geen rekeningkoppeling bevestigd.");
  const control = supplierControlAccount(chart);
  mapping.forEach((row, i) => {
    const earlier = mapping.slice(0, i).filter((m) => m.code === row.code);
    if (earlier.some((m) => sameName(m.label, row.label))) add("mapping_dubbel", `Code ${row.code} "${row.label}" staat twee keer in de koppeling.`);
    else if (earlier.some((m) => m.account !== row.account || m.role !== row.role)) add("mapping_tegenstrijdig", `Code ${row.code} is aan twee rekeningen of soorten gekoppeld.`);
    const account = chart.find((a) => a.number === row.account);
    if (!account) { add("rekening_ontbreekt", `Rekening ${row.account} (code ${row.code}) bestaat niet in het rekeningschema.`); return; }
    if (!account.active) add("rekening_inactief", `Rekening ${row.account} is niet actief.`);
    if (!sameName(account.name, row.accountName)) add("rekening_hernoemd", `Rekening ${row.account} heet nu "${account.name}", bevestigd was "${row.accountName}". Bevestig de koppeling opnieuw.`);
    if (!ROLE_ACCOUNT[row.role].test(row.account)) add("rekening_past_niet", `Rekening ${row.account} past niet bij de rol "${ROLE_LABEL[row.role]}" van code ${row.code}.`);
    if (row.role === "leverancier" && row.account !== control) add("leveranciersrekening", `De leveranciersrekening moet de centralisatierekening ${control ?? "(ontbreekt)"} zijn, niet ${row.account}.`);
  });
  return out;
}

const ANNEX_ISSUE: Record<string, string> = {
  correction: "Het document bevat een correctie, regularisatie of creditnota.", unknown_line: "Een dagboek bevat een regel die niet herkend wordt.",
  row_unreadable: "Een boekingsregel is niet eenduidig leesbaar (bedrag of kolom).", row_not_positive: "Een boekingsregel heeft een nul- of negatief bedrag.",
  header_ambiguous: "Het document noemt twee verschillende waarden voor hetzelfde gegeven.", header_unreadable: "Een gegeven in de kop is niet leesbaar.",
  total_unreadable: "Een totaalregel is niet leesbaar.", section_repeated: "Een dagboek komt twee keer voor bij dezelfde afdeling.",
  section_unclosed: "Een dagboek eindigt zonder totaalregel.", section_order: "Het Aankoopdagboek staat vóór het einde van het Divers dagboek.",
  section_without_department: "Een dagboek staat niet onder een afdeling.", department_repeated: "Een pagina noemt twee afdelingen.",
  department_unreadable: "Een afdeling is niet leesbaar.", department_ambiguous: "Dezelfde afdelingscode heeft twee namen.", department_missing: "Een pagina met journaalposten noemt geen afdeling.",
  page_after_aggregate: "Na de pagina 'Totaal (niet boeken)' volgen nog journaalposten.",
  journal_header_missing: "Een pagina met journaalposten mist werkgever, factuurnummer of periode.", journal_outside_journal_page: "Er staan dagboekgegevens buiten de pagina's met journaalposten.",
  first_page_not_invoice: "De eerste pagina is niet de factuur.", row_outside_section: "Er staat een boekingsregel buiten een dagboek.", columns_unreadable: "De kolommen Debet en Credit zijn niet leesbaar.",
  section_title_unreadable: "Naast de titel van een dagboek staat iets anders dan de kolomkoppen Debet en Credit.", vat_unlabelled: "De eerste pagina noemt een btw-nummer zonder duidelijk btw-label.", width_missing: "De breedte van de tekst is niet uitgelezen, waardoor de kolommen niet te controleren zijn.",
};
const SECTION_NAME: Record<AnnexSection, string> = { divers: "Divers dagboek", aankoop: "Aankoopdagboek" };

/** What an invoice line says it is, from its name alone. More than one meaning, or none, is `null`: never a guess. */
export type LineRole = "bv" | "rsz_werknemer" | "rsz_werkgever" | "fbz" | "rsz" | "beheerskost";
export function invoiceLineRole(name: string | null): LineRole | null {
  const n = ` ${norm(name ?? "")} `;
  const has = (re: RegExp) => re.test(n);
  const social = has(/ (rsz|onss|sociale zekerheid|sociale bijdragen?|sociale zekerheidsbijdragen?) /);
  const employee = has(/ (werknemers?|werknemersbijdragen?|persoonlijke bijdragen?) /), employer = has(/ (werkgevers?|werkgeversbijdragen?|patronale bijdragen?) /);
  const found: LineRole[] = [];
  if (has(/ bedrijfsvoorheffing /)) found.push("bv");
  if (has(/ (fbz|fonds voor bestaanszekerheid|bestaanszekerheid) /)) found.push("fbz");
  if (employee) found.push("rsz_werknemer");
  if (employer) found.push("rsz_werkgever");
  if (social && !employee && !employer) found.push("rsz");
  if (has(/ (beheerskost(en)?|beheersvergoeding|beheer|sociaal secretariaat|administratiekost(en)?|erelonen|ereloon) /)) found.push("beheerskost");
  return found.length === 1 ? found[0] ?? null : null;
}

/**
 * The invoice lines of the Peppol document against the purchase journal of the original PDF. Two shapes pass:
 *  - compact: one line social security, one line withholding tax, one line fee (21%);
 *  - detailed: social security split over several 0% lines, next to exactly one withholding-tax line and one fee line.
 * A 0% line is never payroll because it is 0%: in the detailed shape every line must say what it is by a known,
 * unique name, or by the exact description of a social-security line of the Aankoopdagboek, whose amount it must then
 * carry. Nothing is netted, rounded or guessed.
 */
export function invoiceLineProblems(ubl: UblFacts, a: { rsz: number; bv: number; beheerskost: number }, rszBuckets: Map<string, number>): Reason[] {
  const out: Reason[] = [];
  const add = (code: string, message: string) => { if (!out.some((r) => r.code === code)) out.push({ code, message }); };
  const shape = () => add("factuurlijnen_wijken_af", "De factuurlijnen zijn niet de gewone lijnen van een loonfactuur (sociale bijdragen, bedrijfsvoorheffing, beheerskost) met de bedragen van de journaalposten.");
  const lines = ubl.lines;
  // Nothing may move an amount outside the lines, and no line may be zero, negative or unreadable.
  if (lines.some((l) => !Number.isInteger(l.netCents) || l.netCents <= 0)) add("factuurlijn_bedrag", "Een factuurlijn heeft een nul-, negatief of onleesbaar bedrag.");
  const adj = ubl.adjustments;
  if (ubl.documentCharges > 0 || lines.some((l) => l.charges > 0) || [adj.allowanceCents, adj.chargeCents, adj.prepaidCents, adj.roundingCents].some((v) => v !== null && v !== 0))
    add("factuur_toeslag_korting", "De factuur bevat een korting, toeslag, voorschot of afronding buiten de gewone lijnen.");
  if (lines.some((l) => l.percent !== 0 && l.percent !== 21)) add("gemengde_btw", "Een factuurlijn heeft een ander btw-tarief dan 0% en 21%.");
  if (lines.some((l) => l.category !== null && !["S", "E", "Z", "O"].includes(l.category))) add("btw_regeling", "Een factuurlijn gebruikt een afwijkende btw-regeling (verlegd of intracommunautair).");
  const sum = lines.reduce((n, l) => n + l.netCents, 0);
  if (sum !== ubl.exclCents || ubl.lineExtensionCents !== sum) add("factuurlijnen_som", "De som van de factuurlijnen is niet het bedrag excl. btw van het Peppol-document.");

  const fee = lines.filter((l) => l.percent === 21), zero = lines.filter((l) => l.percent === 0);
  if (fee.length !== 1 || fee[0]?.netCents !== a.beheerskost || zero.length < 2) { shape(); return out; }
  const feeRole = invoiceLineRole(fee[0]?.name ?? null);
  if (feeRole && feeRole !== "beheerskost") add("factuurlijn_tegenstrijdig", "De lijn met 21% btw noemt zichzelf sociale bijdragen of bedrijfsvoorheffing.");

  if (zero.length === 2) {
    // Compact shape, as before: the two 0% amounts are exactly social security and withholding tax. A name that says otherwise is not ignored.
    const got = zero.map((l) => l.netCents).sort((p, q) => p - q), want = [a.rsz, a.bv].sort((p, q) => p - q);
    if (got[0] !== want[0] || got[1] !== want[1]) { shape(); return out; }
    for (const l of zero) {
      const role = invoiceLineRole(l.name);
      if (role === "beheerskost" || (role === "bv" && l.netCents !== a.bv) || (role && role !== "bv" && l.netCents !== a.rsz))
        add("factuurlijn_tegenstrijdig", "De naam van een factuurlijn past niet bij het bedrag dat ze volgens de journaalposten draagt.");
    }
    return out;
  }

  // Detailed shape. Every line has its own name; no name twice.
  const names = lines.map((l) => norm(l.name ?? ""));
  if (names.some((n) => !n)) add("factuurlijn_onbekend", "Een factuurlijn heeft geen naam.");
  if (new Set(names).size !== names.length) add("factuurlijn_dubbel", "Twee factuurlijnen dragen dezelfde naam.");
  // What a 0% line is: a known name, or the exact description of a social-security line of the Aankoopdagboek (confirmed in the mapping).
  // A line that carries a journal description must also carry that journal amount. An unknown name is never payroll because it is 0%.
  let bucketMismatch = false;
  const roles: (string | null)[] = zero.map((l) => {
    const named = invoiceLineRole(l.name), key = norm(l.name ?? ""), bucket = rszBuckets.get(key);
    if (bucket === undefined) return named;
    if (named === "bv" || named === "beheerskost") return null;
    if (bucket !== l.netCents) bucketMismatch = true;
    return named ?? `journaal:${key}`;
  });
  if (roles.some((r) => r === null)) add("factuurlijn_onbekend", "Een factuurlijn met 0% btw is niet herkend als sociale bijdragen of bedrijfsvoorheffing.");
  if (roles.some((r) => r === "beheerskost")) add("factuurlijn_tegenstrijdig", "Een lijn met 0% btw noemt zichzelf beheerskost.");
  const kinds = roles.filter((r): r is string => r !== null && r !== "bv" && r !== "beheerskost");
  // Two lines that name the same kind of contribution are a duplicate.
  if (new Set(kinds).size !== kinds.length) add("factuurlijn_dubbel", "Twee factuurlijnen dragen dezelfde soort sociale bijdrage.");
  const bvLines = zero.filter((_l, i) => roles[i] === "bv");
  if (bvLines.length !== 1 || bvLines[0]?.netCents !== a.bv) add("factuurlijn_bv", "De factuur heeft niet precies één lijn bedrijfsvoorheffing met het bedrag van de journaalposten.");
  const rszSum = zero.filter((_l, i) => roles[i] !== "bv" && roles[i] !== "beheerskost" && roles[i] !== null).reduce((n, l) => n + l.netCents, 0);
  if (kinds.length < 2 || rszSum !== a.rsz || bucketMismatch) add("factuurlijn_rsz", "De lijnen sociale bijdragen van de factuur passen niet bij de bedragen van de journaalposten (som, of het bedrag van een lijn met dezelfde omschrijving).");
  return out;
}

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
    if (ubl.attachmentMimes.length !== 1 || ubl.attachmentMimes[0] !== "application/pdf" || ubl.externalAttachments > 0)
      add("afwijkende_bijlagen", "Het Peppol-document bevat niet precies één ingesloten PDF van het sociaal secretariaat (geen, meerdere, een ander bestandstype of een verwijzing naar elders).");
  }

  // 2. The mapping and the chart, exactly as confirmed.
  for (const r of mappingProblems(settings.mapping, chart)) add(r.code, r.message);
  const control = supplierControlAccount(chart);
  if (!control) add("leveranciersrekening", "Er is geen actieve centralisatierekening leveranciers (440).");
  const mapped = (code: string, label: string) => settings.mapping.find((m) => m.code === code && sameName(m.label, label));

  // 3. The original PDF: identified as this invoice of this employer, and readable without a single doubt.
  let period: string | null = null;
  const divers: JLine[] = [], aankoop: JLine[] = [];
  if (!annex) add("bijlage_ontbreekt", "De originele PDF met de journaalposten van het sociaal secretariaat zit niet in het Peppol-document. Uit de factuur alleen wordt geen loonboeking afgeleid.");
  else {
    for (const i of annex.issues) add(`bijlage_${i.code}`, `${ANNEX_ISSUE[i.code] ?? "Het document is niet eenduidig."}${i.page ? ` (pagina ${i.page})` : ""}`);
    const full = normalizeInvoiceNumber(inv.invoiceNumber);
    // Page 1: the supplier's own invoice, for this employer, with the same number, date and period as the journal pages.
    const first = annex.invoicePage;
    if (!first) add("bijlage_eerste_pagina", "De eerste pagina van de PDF is niet de factuur van het sociaal secretariaat.");
    else {
      if (first.vats.length !== 2 || !first.vats.includes(TRUSTED_SUPPLIER_VAT)) add("bijlage_afzender", "De eerste pagina noemt niet precies het btw-nummer van het sociaal secretariaat en dat van de werkgever.");
      else if (employer && !first.vats.includes(employer)) add("bijlage_ander_bedrijf", "De eerste pagina hoort bij een andere werkgever.");
      // A short printed number is only an alias next to proof: the journal pages and the Peppol document carry the same full number, and page 1 carries the invoice date whose year the number starts with.
      const printed = printedNumberMatches(first.printedNumber, inv.invoiceNumber, inv.invoiceDate);
      const proven = !!full && normalizeInvoiceNumber(annex.invoiceNumber) === full && normalizeInvoiceNumber(ubl?.invoiceNumber) === full && first.invoiceDate === inv.invoiceDate && annex.invoiceDate === inv.invoiceDate;
      if (!printed || (printed !== "exact" && !proven)) add("bijlage_andere_factuur", "Het factuurnummer op de eerste pagina is niet dat van deze factuur.");
      if (first.invoiceDate !== inv.invoiceDate) add("bijlage_andere_factuur", "De factuurdatum op de eerste pagina verschilt van de factuur.");
      if (!first.period || first.period !== annex.period) add("periode_onbekend", "De loonperiode op de eerste pagina ontbreekt of verschilt van de journaalposten.");
    }
    // Journal pages: the full invoice number, exactly; a short number is only accepted on page 1 next to this full one.
    if (!annex.invoiceNumber || !full || normalizeInvoiceNumber(annex.invoiceNumber) !== full) add("bijlage_andere_factuur", "De journaalposten verwijzen niet naar het volledige nummer van deze factuur.");
    if (annex.invoiceDate !== inv.invoiceDate) add("bijlage_andere_factuur", "De factuurdatum bij de journaalposten verschilt van de factuur.");
    if (!annex.employerLine || !ubl?.customerName || !containsName(annex.employerLine, ubl.customerName)) add("bijlage_ander_bedrijf", "De werkgever bij de journaalposten is niet de bestemmeling van het Peppol-document.");
    if (!annex.aggregate || !annex.departments.length) add("bijlage_onvolledig", "De PDF bevat niet zowel afdelingspagina's als de pagina 'Totaal (niet boeken)'.");
    const sequences = annex.pageSequences.filter((s): s is number => s !== null);
    if (sequences.length && (sequences.length !== annex.pageSequences.length || sequences.some((s, i) => i > 0 && s !== (sequences[i - 1] ?? 0) + 1))) add("bijlage_paginavolgorde", "De paginavolgorde van de journaalposten is niet aaneensluitend.");
    period = annex.period;
    if (!period) add("periode_onbekend", "De loonperiode staat niet eenduidig bij de journaalposten.");
    else if (inv.invoiceDate) {
      const gap = monthsBetween(period, inv.invoiceDate.slice(0, 7));
      if (gap < 0 || gap > 3) add("periode_onwaarschijnlijk", "De loonperiode ligt na de factuurdatum of meer dan drie maanden ervoor.");
    }

    // Rows: only confirmed lines, on the expected side of the expected journal.
    type Sum = { d: number; c: number };
    const perSection = new Map<string, Sum>(), perCode = new Map<string, Sum>();
    const roles = { divers: { bv: 0, rsz: 0 }, aankoop: { rsz: 0, bv: 0, beheerskost: 0, btw: 0, leverancier: 0 } };
    const bump = (map: Map<string, Sum>, key: string, row: AnnexRow) => { const s = map.get(key) ?? { d: 0, c: 0 }; s.d += row.debitCents; s.c += row.creditCents; map.set(key, s); };
    const purchase = new Map<string, { m: MappingRow; cents: number; labels: string[] }>();
    /** Social-security amounts of the Aankoopdagboek per description as printed, all departments added up: what a split invoice line may be reconciled with. */
    const rszBuckets = new Map<string, number>();
    for (const row of annex.rows) {
      bump(perSection, `${row.department}:${row.section}`, row); bump(perCode, `${row.section}:${row.code}:${norm(row.label)}`, row);
      const m = mapped(row.code, row.label);
      if (!m) { add(settings.mapping.some((k) => k.code === row.code) ? "omschrijving_wijkt_af" : "code_niet_gekoppeld", `Code ${row.code} "${row.label}" uit de journaalposten is niet bevestigd in de koppeling.`); continue; }
      const want = ALLOWED[`${row.section}:${m.role}`];
      if (!want || want !== (row.debitCents > 0 ? "debit" : "credit")) { add("onverwachte_boekingszijde", `Code ${row.code} staat aan een onverwachte zijde of in een onverwacht dagboek.`); continue; }
      const cents = row.debitCents + row.creditCents;
      if (row.section === "divers") {
        if (m.role === "bv" || m.role === "rsz") roles.divers[m.role] += cents;
        divers.push({ account: m.account, debit: eur(row.debitCents), credit: eur(row.creditCents), description: `Afd. ${row.department} ${row.departmentName} · ${row.label}` });
      } else {
        roles.aankoop[m.role as keyof typeof roles.aankoop] += cents;
        if (m.role === "rsz") rszBuckets.set(norm(row.label), (rszBuckets.get(norm(row.label)) ?? 0) + cents);
        const key = `${m.account}:${m.role}`, p = purchase.get(key) ?? { m, cents: 0, labels: [] };
        p.cents += cents; if (!p.labels.some((l) => sameName(l, row.label))) p.labels.push(row.label); purchase.set(key, p);
      }
    }
    // The purchase journal is booked once for the whole invoice: one line per account, the departments added up.
    for (const p of purchase.values()) aankoop.push({ account: p.m.account, debit: p.m.role === "leverancier" ? 0 : eur(p.cents), credit: p.m.role === "leverancier" ? eur(p.cents) : 0,
      description: p.labels.join(" + "), ...(p.m.role === "beheerskost" ? { vat_grid: "82" } : {}), ...(p.m.role === "btw" ? { vat_grid: "59" } : {}) });

    // Every department: both journals present, in balance, and equal to their own "Totaal".
    const grand: Record<AnnexSection, Sum> = { divers: { d: 0, c: 0 }, aankoop: { d: 0, c: 0 } };
    for (const dept of annex.departments) for (const section of ["divers", "aankoop"] as const) {
      const s = perSection.get(`${dept.code}:${section}`), t = annex.sectionTotals.filter((x) => x.department === dept.code && x.section === section);
      if (!s) { if (section === "divers" || t.length) add("afdeling_onvolledig", `Afdeling ${dept.code} heeft geen regels in het ${SECTION_NAME[section]}.`); continue; }
      grand[section].d += s.d; grand[section].c += s.c;
      if (s.d !== s.c || s.d === 0) add("afdeling_niet_in_evenwicht", `Afdeling ${dept.code} is niet in evenwicht in het ${SECTION_NAME[section]}.`);
      if (t.length !== 1 || t[0]?.debitCents !== s.d || t[0]?.creditCents !== s.c) add("afdelingstotaal_wijkt_af", `Het totaal van afdeling ${dept.code} in het ${SECTION_NAME[section]} ontbreekt of klopt niet met de regels.`);
    }
    if (annex.rows.some((r) => !annex.departments.some((d) => d.code === r.department))) add("regel_zonder_afdeling", "Een regel hoort niet bij een afdeling.");
    // "Totaal (niet boeken)": compared line by line and in total with the departments, never booked.
    if (annex.aggregate) {
      const agg = new Map<string, Sum>();
      for (const row of annex.aggregate.rows) bump(agg, `${row.section}:${row.code}:${norm(row.label)}`, row);
      const same = agg.size === perCode.size && [...perCode].every(([k, v]) => agg.get(k)?.d === v.d && agg.get(k)?.c === v.c);
      if (!same) add("eindtotaal_wijkt_af", "De regels op de pagina 'Totaal (niet boeken)' zijn niet de som van de afdelingen.");
      for (const section of ["divers", "aankoop"] as const) {
        const t = annex.aggregate.totals[section];
        if (!t || t.debitCents !== grand[section].d || t.creditCents !== grand[section].c) add("eindtotaal_wijkt_af", `Het eindtotaal van het ${SECTION_NAME[section]} ontbreekt of klopt niet met de afdelingen.`);
      }
      if (annex.aggregate.page !== annex.journalPages[annex.journalPages.length - 1]) add("bijlage_page_after_aggregate", "De pagina 'Totaal (niet boeken)' is niet de laatste pagina met journaalposten.");
    }
    if (!divers.length) add("divers_leeg", "Het Divers dagboek bevat geen regels.");

    // Purchase journal against the official document.
    const a = roles.aankoop, excl = a.rsz + a.bv + a.beheerskost;
    if (!a.rsz || !a.bv || !a.beheerskost) add("aankoop_onvolledig", "Het Aankoopdagboek mist sociale bijdragen, bedrijfsvoorheffing of beheerskost.");
    if (excl + a.btw !== a.leverancier) add("aankoop_niet_in_evenwicht", "Het Aankoopdagboek is niet in evenwicht.");
    if (excl !== inv.netCents || a.btw !== inv.vatCents || a.leverancier !== inv.totalCents) add("bijlage_factuur_verschil", "De bedragen van het Aankoopdagboek verschillen van de factuur (excl., btw of totaal).");
    if (Math.abs(a.btw - Math.round(a.beheerskost * 0.21)) > 1) add("btw_klopt_niet", "De btw is niet 21% van de beheerskost.");
    // What Divers sets aside as payable to the tax office and social security is exactly what this invoice collects.
    if (roles.divers.bv !== a.bv) add("bv_verschil", "De bedrijfsvoorheffing in het Divers dagboek (credit 453) is niet gelijk aan die in het Aankoopdagboek (debet 453).");
    if (roles.divers.rsz !== a.rsz) add("rsz_verschil", "De sociale bijdragen in het Divers dagboek (credit 454) zijn niet gelijk aan die in het Aankoopdagboek (debet 454).");
    if (ubl) {
      const at21 = ubl.subtotals.filter((s) => s.percent === 21), at0 = ubl.subtotals.filter((s) => s.percent === 0);
      const sum = (l: { taxableCents: number; taxCents: number }[], k: "taxableCents" | "taxCents") => l.reduce((n, s) => n + s[k], 0);
      if (sum(at21, "taxableCents") !== a.beheerskost || sum(at21, "taxCents") !== a.btw || sum(at0, "taxableCents") !== a.rsz + a.bv || sum(at0, "taxCents") !== 0)
        add("btw_klopt_niet", "De btw-opsplitsing van het Peppol-document past niet bij de journaalposten.");
      for (const r of invoiceLineProblems(ubl, a, rszBuckets)) add(r.code, r.message);
    }
  }

  // 4. What is already in the books.
  if (ledger.booked.some((b) => b.invoiceId !== inv.id && b.period === period)) add("tweede_factuur_periode", "Voor deze loonperiode is al een loonfactuur geboekt. Een tweede factuur vraagt controle.");
  if (ledger.invoiceBookedElsewhere) add("al_geboekt", "Deze factuur staat al in het aankoopdagboek.");
  if (ledger.otherPayrollLines > 0) add("bestaande_loonboeking", "In deze loonmaand staan al loonboekingen uit een andere bron. Dubbel boeken wordt niet geriskeerd.");
  if (ledger.bankPayrollLines > 0) add("bank_loonkost", "In het bankdagboek zijn in deze loonperiode al lonen of voorschotten rechtstreeks als loonkost geboekt. De bank wordt niet aangeraakt; dit vraagt controle.");
  if (ledger.settlementConflicts > 0) add("bankkoppeling_onduidelijk", "Aan deze factuur hangt al een bankboeking die niet alleen de leveranciersrekening raakt.");
  const dates = [period ? lastDayOf(period) : null, inv.invoiceDate].filter((d): d is string => !!d);
  if (dates.some((d) => ledger.closedYears.includes(d.slice(0, 4)) || ledger.lockedMonths.includes(d.slice(0, 7)))) add("periode_afgesloten", "De loonmaand of de factuurmaand is afgesloten.");

  if (reasons.length || !period || !inv.invoiceDate || !control) return { status: "te_controleren", reasons: reasons.length ? reasons : [{ code: "onvolledig", message: "De gegevens zijn onvolledig." }] };
  return { status: "klaar", period, diversDate: lastDayOf(period), aankoopDate: inv.invoiceDate, divers, aankoop, directDebit: annex?.invoicePage?.directDebit === true && (ubl?.paymentMeansCodes.some((c) => c === "49" || c === "59") ?? false), supplierAccount: control };
}
