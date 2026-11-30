import { addMonths, depreciationSchedule, monthKey, r2, type DeprRow, type Investment } from "./finance";

/**
 * Afschrijving regelen tijdens de controle van een aankoopfactuur.
 * Enkel de factuurlijn zelf (haar grootboekrekening) bepaalt of dit kan: nooit de leverancier of de prijs.
 * Per categorie: aankooprekening (activa) → afschrijvingskost (debet) / cumulatieve afschrijving (credit).
 * Enkel deze drie in het rekeningschema nagekeken combinaties; elke andere rekening (ook waarborg 288000) krijgt geen aanbod.
 * months = voorgestelde levensduur; null = geen vaste termijn, de beheerder vult ze zelf in.
 */
export type DeprRule = { asset: string; cost: string; accumulated: string; label: string; months: number | null; residual: number };
const RULES: DeprRule[] = [
  { asset: "230000", cost: "630220", accumulated: "230009", label: "Installaties, machines en uitrusting", months: null, residual: 0 },
  { asset: "240020", cost: "630235", accumulated: "240029", label: "Kantoormaterieel", months: 36, residual: 0 },
  { asset: "241000", cost: "630240", accumulated: "241009", label: "Vervoermaterieel", months: null, residual: 0 },
];

export const depreciationRuleFor = (account: string | null | undefined): DeprRule | null =>
  RULES.find((r) => r.asset === (account ?? "").trim()) ?? null;

/** A line booked on the cumulative-depreciation account is a mistake: returns the purchase account it should be on. */
export const purchaseAccountForAccumulated = (account: string | null | undefined): string | null =>
  RULES.find((r) => r.accumulated === (account ?? "").trim())?.asset ?? null;

export type DeprDraft = { on: boolean; name: string; start: string; confirmed: boolean; life: string; residual: string };

export const defaultDepreciationDraft = (rule: DeprRule, name: string, invoiceDate: string | null): DeprDraft =>
  ({ on: false, name: name.trim(), start: (invoiceDate ?? "").slice(0, 10), confirmed: false, life: rule.months == null ? "" : String(rule.months), residual: String(rule.residual) });

const DAY = 86400000;
const dayT = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));

export type ParsedDraft = { errors: string[]; name: string; start: string; life: number; residual: number; investment: Investment };

export function parseDepreciationDraft(d: DeprDraft, amount: number): ParsedDraft {
  const errors: string[] = [];
  const lifeText = d.life.trim();
  const life = lifeText ? Number(lifeText) : NaN, residual = Number(d.residual.replace(",", ".") || "0"), name = d.name.trim();
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(d.start) && !Number.isNaN(dayT(d.start));
  if (!(amount > 0)) errors.push("het bedrag van de lijn moet positief zijn");
  if (!name) errors.push("geef de investering een naam");
  if (!validDate) errors.push("vul de datum van ingebruikname in");
  else if (!d.confirmed) errors.push("bevestig de datum van ingebruikname");
  if (!lifeText) errors.push("vul zelf de levensduur in maanden in");
  else if (!Number.isInteger(life) || life < 1 || life > 600) errors.push("levensduur moet 1 tot 600 maanden zijn");
  if (!(residual >= 0) || residual >= amount) errors.push("restwaarde moet 0 of meer zijn en kleiner dan het bedrag");
  return { errors, name, start: d.start, life, residual, investment: {
    capitalizable_amount: amount, purchase_amount: amount, start_date: validDate ? d.start : null, useful_life_months: Number.isInteger(life) && life > 0 ? life : null,
    residual_value: residual >= 0 ? residual : 0, opening_accumulated: 0, opening_cutoff: null, is_land: false, disposal_date: null,
  } };
}

export type DeprPreview = { rows: DeprRow[]; totalDays: number; perDay: number; daysElapsed: number; elapsedAmount: number; lastMonth: string | null };

/** Per calendar day from the day of first use; daysElapsed counts up to and including today, never further. */
export function depreciationPreview(i: Investment, today: string): DeprPreview {
  const rows = depreciationSchedule(i);
  const cost = i.capitalizable_amount ?? i.purchase_amount ?? 0;
  if (!rows.length || !i.start_date || !i.useful_life_months) return { rows: [], totalDays: 0, perDay: 0, daysElapsed: 0, elapsedAmount: 0, lastMonth: null };
  const start = i.start_date.slice(0, 10), startT = dayT(start);
  const endT = dayT(addMonths(monthKey(start), i.useful_life_months)) + (startT - dayT(monthKey(start)));
  const totalDays = Math.round((endT - startT) / DAY);
  const base = cost - i.residual_value;
  const daysElapsed = Math.max(0, Math.min(totalDays, Math.round((dayT(today) - startT) / DAY) + 1));
  return { rows, totalDays, perDay: base / totalDays, daysElapsed, elapsedAmount: r2((base * daysElapsed) / totalDays), lastMonth: rows.at(-1)?.month ?? null };
}

export type LedgerState = {
  /** Accounts debited by the purchase-journal entry of this very invoice (empty = purchase not in the journal). */
  purchaseDebits: Set<string>;
  /** Existing depreciation entries, as "<investment>:<month>". */
  bookedRefs: Set<string>;
  /** Years that came in through a year-end closing. */
  closedYears: Set<string>;
};

export type PostingPlan = {
  /** Fully elapsed months that may be booked now. Empty whenever a blocker exists. */
  post: DeprRow[];
  /** Fully elapsed, unbooked months of this year that wait on a blocker. */
  waiting: DeprRow[];
  booked: DeprRow[];
  /** Earlier or closed years: never rebooked from here. */
  historic: DeprRow[];
  /** The month that is still running: not booked until it is over. */
  running: DeprRow | null;
  blockers: string[];
};

/**
 * Which months may go to the journal right now. Only months that are completely over, in the current
 * year, not yet booked and not in a closed year — and only when the purchase itself is already in the
 * purchase journal on the asset account and both depreciation accounts are active.
 */
export function depreciationPostingPlan(x: {
  investmentId: string; rows: DeprRow[]; today: string; rule: DeprRule | null; activeAccounts: Set<string>; ledger: LedgerState;
}): PostingPlan {
  const thisMonth = monthKey(x.today), thisYear = x.today.slice(0, 4);
  const booked: DeprRow[] = [], historic: DeprRow[] = [], candidates: DeprRow[] = [];
  let running: DeprRow | null = null;
  for (const r of x.rows) {
    if (x.ledger.bookedRefs.has(`${x.investmentId}:${r.month}`)) { booked.push(r); continue; }
    if (r.depreciation <= 0 || r.month > thisMonth) continue;
    if (r.month === thisMonth) { running = r; continue; }
    const year = r.month.slice(0, 4);
    if (year < thisYear || x.ledger.closedYears.has(year)) historic.push(r); else candidates.push(r);
  }
  const blockers: string[] = [];
  if (!x.rule) blockers.push("Voor de rekening van deze lijn zijn geen vaste afschrijvingsrekeningen ingesteld.");
  else {
    const missing = [x.rule.cost, x.rule.accumulated].filter((a) => !x.activeAccounts.has(a));
    if (missing.length) blockers.push(`Rekening ${missing.join(" en ")} ontbreekt of is niet actief in het rekeningschema.`);
    if (!x.ledger.purchaseDebits.has(x.rule.asset)) blockers.push(`De aankoop zelf staat nog niet in het aankoopdagboek op ${x.rule.asset}. Zolang die boeking ontbreekt, wordt er geen afschrijving geboekt.`);
  }
  return { post: blockers.length ? [] : candidates, waiting: blockers.length ? candidates : [], booked, historic, running, blockers };
}

export type DeprStore = {
  /** Existing admin-checked fin_capitalize_purchase_line; returns the plan id. */
  capitalize(a: { purchaseId: string; lineIndex: number; assetAccount: string; life: number; start: string; name: string; residual: number }): Promise<string>;
  investment(id: string): Promise<(Investment & { id: string; name: string; company_id: string }) | null>;
  ledger(purchaseId: string, investmentId: string, companyId: string): Promise<LedgerState>;
  /** Existing fin_post_entry route, source "afschrijving", one entry per "<investment>:<month>". */
  post(e: { companyId: string; date: string; description: string; reference: string; sourceRef: string; lines: { account: string; debit: number; credit: number }[] }): Promise<void>;
};

/** Books the fully elapsed months of one linked plan through the existing journal route; nothing when a blocker exists. */
export async function postElapsedDepreciation(store: DeprStore, x: { purchaseId: string; investmentId: string; rule: DeprRule | null; activeAccounts: Set<string>; today: string }): Promise<{ posted: number; plan: PostingPlan | null }> {
  const inv = await store.investment(x.investmentId);
  if (!inv) return { posted: 0, plan: null };
  const ledger = await store.ledger(x.purchaseId, inv.id, inv.company_id);
  const plan = depreciationPostingPlan({ investmentId: inv.id, rows: depreciationSchedule(inv), today: x.today, rule: x.rule, activeAccounts: x.activeAccounts, ledger });
  let posted = 0;
  if (x.rule) for (const r of plan.post) {
    await store.post({ companyId: inv.company_id, date: r.month, description: `Afschrijving ${inv.name}`, reference: inv.name, sourceRef: `${inv.id}:${r.month}`,
      lines: [{ account: x.rule.cost, debit: r.depreciation, credit: 0 }, { account: x.rule.accumulated, debit: 0, credit: r.depreciation }] });
    posted++;
  }
  return { posted, plan };
}

export type ArrangeResult = { created: number; posted: number; notes: string[] };

/** Validation for every ticked line, run before anything is saved. */
export function depreciationDraftErrors(lines: { account?: string | null; amount: number; description?: string }[], drafts: Record<number, DeprDraft>, linked: number[]): string[] {
  const out: string[] = [];
  for (const [k, d] of Object.entries(drafts)) {
    const i = Number(k), l = lines[i];
    if (!d.on || !l || linked.includes(i) || !depreciationRuleFor(l.account)) continue;
    const e = parseDepreciationDraft(d, Number(l.amount)).errors;
    if (e.length) out.push(`Afschrijving lijn ${i + 1}: ${e.join(", ")}`);
  }
  return out;
}

/**
 * After the invoice is saved: link a plan to every ticked line that has none yet, then book what may be booked.
 * A line that already has a plan is never touched; a failed booking leaves the plan in place and is reported.
 */
export async function arrangePurchaseDepreciation(store: DeprStore, x: {
  purchaseId: string; lines: { account?: string | null; amount: number; description?: string }[]; drafts: Record<number, DeprDraft>; linked: number[]; activeAccounts: Set<string>; today: string;
}): Promise<ArrangeResult> {
  const out: ArrangeResult = { created: 0, posted: 0, notes: [] };
  for (const [k, d] of Object.entries(x.drafts)) {
    const i = Number(k), l = x.lines[i], rule = depreciationRuleFor(l?.account);
    if (!d.on || !l || !rule || x.linked.includes(i)) continue;
    const p = parseDepreciationDraft(d, Number(l.amount));
    if (p.errors.length) throw new Error(`Afschrijving lijn ${i + 1}: ${p.errors.join(", ")}`);
    const id = await store.capitalize({ purchaseId: x.purchaseId, lineIndex: i, assetAccount: rule.asset, life: p.life, start: p.start, name: p.name, residual: p.residual });
    out.created++;
    try {
      const r = await postElapsedDepreciation(store, { purchaseId: x.purchaseId, investmentId: id, rule, activeAccounts: x.activeAccounts, today: x.today });
      out.posted += r.posted;
      if (r.plan?.blockers.length) out.notes.push(`${p.name}: plan klaar, nog niets geboekt. ${r.plan.blockers.join(" ")}`);
    } catch (e) { out.notes.push(`${p.name}: plan klaar, boeken mislukt (${e instanceof Error ? e.message : "onbekende fout"}).`); }
  }
  return out;
}
