/**
 * Waar hoort een bankverrichting bij? Volgorde van bewijs:
 *  1. de verwijzing in de mededeling (gestructureerd of factuurnummer) met één eigenaar;
 *  2. voor kaartuitbetalingen uitsluitend de werkbon: zelfde betaaldag als de terminal, zelfde (bruto) bedrag, één kandidaat;
 *  3. voor overschrijvingen zonder verwijzing: dezelfde naam én exact het openstaande bedrag.
 * Een gelijk bedrag alleen is nooit een voorstel. Tegenstrijdig of meerduidig bewijs gaat naar handmatige controle.
 */
import { bankLinkState, overpaymentPlan, type BankLinkStatus } from "./bank-link-status";
import { docExpectsOutgoing } from "./bank-split";
import { cardTransactionDate, isCardText, referencedDocs, sameName } from "./payment-evidence";

export type MatchTx = { id: string; tx_date: string; amount: number; gross?: number | null; counterparty?: string | null; description?: string | null; review_only?: boolean | null; allocated_amount?: number | null };
/** `rest` = wat er met de bank nog af te letteren is: open saldo, of bij een al betaalde verkoopfactuur de nog niet gekoppelde bankkant. */
export type MatchDoc = { id: string; number?: string | null; counterparty?: string | null; direction: string; doc_type?: string | null; paid: boolean; rest: number; link?: BankLinkStatus };
export type BookedDifference = { entry_id: string; amount: number; description?: string | null };
export type MatchBasis = "referentie" | "nummer" | "werkbon" | "naam" | "verschil" | "teveel";
export type Match<D extends MatchDoc = MatchDoc> = {
  /** auto: hard en volledig bewijs; voorstel: onderbouwd, de gebruiker bevestigt; nakijken: geen of tegenstrijdig bewijs. */
  verdict: "auto" | "voorstel" | "nakijken";
  docs: D[]; amounts: number[]; basis?: MatchBasis; label: string;
  /** De mededeling bevat geen verwijzing en geen herkenbare naam; er is ook niets tegenstrijdigs. */
  noEvidence?: boolean;
};
type FinInvoice = { id: string; number?: string | null; counterparty?: string | null; direction: string; doc_type?: string | null; status: string; paid_amount?: number | null; fin_invoice_lines: { ex_vat: number; vat: number }[] };
/** Boekhouddocumenten zoals de beoordeling ze nodig heeft; één plaats die bepaalt wat er nog met de bank af te letteren is. */
export function toMatchDocs<I extends FinInvoice>(invoices: I[], links: Map<string, BankLinkStatus>): (MatchDoc & { row: I & { link?: BankLinkStatus; credited?: number } })[] {
  return invoices.filter((i) => i.doc_type === "factuur" || i.doc_type === "creditnota").map((i) => {
    const paid = i.status === "betaald", link = paid && i.doc_type === "factuur" ? links.get(i.id) : undefined;
    const total = Math.abs(i.fin_invoice_lines.reduce((sum, l) => sum + Number(l.ex_vat) + Number(l.vat), 0));
    return { id: i.id, number: i.number ?? null, counterparty: i.counterparty ?? null, direction: i.direction, doc_type: i.doc_type ?? null, paid,
      rest: paid ? link?.bank_rest ?? 0 : Math.max(0, r2(total - Number(i.paid_amount ?? 0))), ...(link ? { link } : {}), row: link ? { ...i, link, credited: link.credited } : i };
  });
}
const r2 = (n: number) => Math.round(n * 100) / 100;
const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
const eur = (n: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
const beDate = (iso: string) => iso.split("-").reverse().join("/");
const review = (label: string, noEvidence = false): Match<never> => ({ verdict: "nakijken", docs: [], amounts: [], label, ...(noEvidence ? { noEvidence } : {}) });
export const isCardTx = (t: MatchTx) => t.amount > 0 && (t.gross != null || isCardText(t.counterparty, t.description));
const effective = (t: MatchTx) => r2(t.gross ?? Math.abs(t.amount));
/** Alleen een nog volledig vrije verrichting die niet ter controle klaargezet is, mag vanzelf geboekt worden. */
const mayAuto = (t: MatchTx) => !t.review_only && !t.allocated_amount;

function cardMatch<D extends MatchDoc>(t: MatchTx, docs: D[], others: MatchTx[], booked: BookedDifference[]): Match<D> {
  const day = cardTransactionDate(t.description);
  if (!day) return review("Kaartuitbetaling zonder betaaldag in de mededeling: kies zelf de juiste factuur");
  if (t.gross == null && /europabank|\bUID\b|\bCOMM\b|bruto/i.test(`${t.counterparty ?? ""} ${t.description ?? ""}`)) return review("Kaartuitbetaling waarvan bruto en commissie niet kloppen met het ontvangen bedrag");
  const eff = effective(t);
  const cards = docs.flatMap((d) => d.link && d.paid && d.direction === "verkoop" && d.doc_type !== "creditnota" && d.link.card_paid > 0.004 && d.link.card_dates.length === 1 && bankLinkState(d.link) === "bank_open" ? [{ d, s: d.link }] : []);
  const today = cards.filter((x) => x.s.card_dates[0] === day);
  const wb = (s: BankLinkStatus) => `werkbon${s.wb_numbers ? ` ${s.wb_numbers}` : ""} van ${beDate(day)}`;
  // Alleen als de bank-rest het hele kaartdeel nog dekt; anders hangt er al een andere ontvangst aan of is de factuur lager.
  const fits = today.filter((x) => x.s.card_paid <= x.s.bank_rest + 0.004);
  const exact = fits.filter((x) => same(x.s.card_paid, eff));
  if (exact.length > 1) return review(`Meerdere werkbonnen met ${eur(eff)} op ${beDate(day)}: kies zelf (${exact.map((x) => x.d.number).join(", ")})`);
  const hit = exact[0];
  if (hit) {
    if (others.some((o) => o.id !== t.id && isCardTx(o) && same(effective(o), eff) && cardTransactionDate(o.description) === day)) return review(`Meerdere kaartontvangsten van ${eur(eff)} op ${beDate(day)} voor één werkbon: kies zelf`);
    const whole = hit.s.bank_linked < 0.005 && same(hit.s.bank_rest, eff) && same(hit.s.customer_paid, eff);
    return { verdict: whole && mayAuto(t) ? "auto" : "voorstel", docs: [hit.d], amounts: [eff], basis: "werkbon", label: `Kaart ${eur(eff)} · ${wb(hit.s)}${whole ? "" : " · rest van deze factuur"}` };
  }
  // Meer op de kaart dan de factuur: exact het kaartbedrag van één werkbon, het meerdere wordt niet vanzelf verwerkt.
  const over = today.filter((x) => same(x.s.card_paid, eff) && overpaymentPlan(x.s, t.amount, t.gross));
  const o = over.length === 1 ? over[0] : undefined;
  if (o) return { verdict: "voorstel", docs: [o.d], amounts: [r2(o.s.bank_rest)], basis: "teveel", label: `Kaart ${eur(eff)} · ${wb(o.s)} · ${eur(r2(eff - o.s.bank_rest))} meer dan de factuur: apart na te kijken` };
  // Tekort dat al geboekt is én waarvan de boeking deze factuur noemt. Nooit een nieuw verschil.
  const short = fits.filter((x) => x.s.card_paid > eff && same(x.s.card_paid, x.s.bank_rest) && booked.some((b) => same(b.amount, x.s.card_paid - eff) && referencedDocs(b.description, [x.d]).kind === "document"));
  const sh = t.gross == null && short.length === 1 ? short[0] : undefined;
  if (sh) return { verdict: "voorstel", docs: [sh.d], amounts: [eff], basis: "verschil", label: `Kaart ${eur(eff)} · ${wb(sh.s)} · verschil ${eur(r2(sh.s.card_paid - eff))} is al geboekt` };
  // Eén uitbetaling voor meerdere kaartbetalingen van dezelfde dag: alleen bij precies één sluitende combinatie.
  if ((t.gross != null || Number(/\bAANT\.?\s*(\d+)/i.exec(t.description ?? "")?.[1] ?? 1) > 1) && fits.length >= 2 && fits.length <= 14) {
    const hits: typeof fits[] = [];
    const walk = (from: number, chosen: typeof fits, sum: number) => {
      if (hits.length > 1 || chosen.length > 5) return;
      if (chosen.length >= 2 && same(sum, eff)) { hits.push(chosen); return; }
      for (let k = from; k < fits.length; k++) { const p = fits[k]; if (p && sum + p.s.card_paid <= eff + 0.005) walk(k + 1, [...chosen, p], r2(sum + p.s.card_paid)); }
    };
    walk(0, [], 0);
    const only = hits.length === 1 ? hits[0] : undefined;
    if (only) return { verdict: "voorstel", docs: only.map((x) => x.d), amounts: only.map((x) => r2(x.s.card_paid)), basis: "werkbon", label: `Kaart ${eur(eff)} bruto · ${only.length} werkbonnen van ${beDate(day)}` };
    if (hits.length > 1) return review(`Meerdere combinaties van werkbonnen geven ${eur(eff)}: kies zelf`);
  }
  const elders = cards.filter((x) => same(x.s.card_paid, eff));
  return review(elders.length ? `Geen werkbon met ${eur(eff)} op ${beDate(day)}; wel op een andere dag (${elders.map((x) => x.d.number).join(", ")}): controleer zelf` : `Geen werkbon met een kaartbetaling van ${eur(eff)} op ${beDate(day)}`);
}

/** Beoordeelt één verrichting. `docs` bevat alle documenten, ook betaalde, zodat een verwijzing altijd boven een bedrag gaat. */
export function matchBankTx<D extends MatchDoc>(t: MatchTx, docs: D[], others: MatchTx[] = [], booked: BookedDifference[] = []): Match<D> {
  if (isCardTx(t)) return cardMatch(t, docs, others, booked);
  const amount = Math.abs(t.amount);
  const text = `${t.counterparty ?? ""} ${t.description ?? ""}`;
  const fitting = docs.filter((d) => (t.amount < 0) === docExpectsOutgoing(d));
  const ref = referencedDocs(t.description, fitting);
  if (ref.kind === "tegenstrijdig") return review("De mededeling verwijst naar meerdere of tegenstrijdige facturen: kies zelf");
  // Uitgaand bevat de mededeling vaak de eigen referentie van de leverancier; die kennen we niet altijd.
  if (ref.kind === "onbekend" && t.amount > 0) return review("De gestructureerde mededeling hoort bij geen factuur in deze boekhouding");
  if (ref.kind === "document") {
    const basis: MatchBasis = ref.structured ? "referentie" : "nummer";
    const numbers = ref.docs.map((d) => d.number).join(", ");
    const open = ref.docs.filter((d) => d.rest > 0.004);
    if (!open.length) return review(`De mededeling hoort bij ${numbers}, maar daar is niets meer af te letteren`);
    if (open.some((d) => d.link && d.paid && bankLinkState(d.link) !== "bank_open")) return review(`De bankkoppeling van ${numbers} is niet eenduidig`);
    const sum = r2(open.reduce((a, d) => a + d.rest, 0));
    const why = `${ref.structured ? "Gestructureerde mededeling" : "Factuurnummer"} van ${numbers}`;
    const d = open[0];
    if (ref.docs.length === 1 && d) {
      if (same(sum, amount)) {
        const twice = others.some((o) => o.id !== t.id && !isCardTx(o) && Math.sign(o.amount) === Math.sign(t.amount) && (() => { const r = referencedDocs(o.description, [d]); return r.kind === "document"; })());
        return { verdict: !twice && mayAuto(t) && !(d.link && d.link.bank_linked > 0.004) ? "auto" : "voorstel", docs: [d], amounts: [amount], basis, label: twice ? `${why} · er is nog een ontvangst met deze verwijzing` : why };
      }
      if (amount < sum) return { verdict: "voorstel", docs: [d], amounts: [amount], basis, label: `${why} · deelbetaling, ${eur(r2(sum - amount))} blijft open` };
      return { verdict: "voorstel", docs: [d], amounts: [r2(sum)], basis, label: `${why} · ${eur(r2(amount - sum))} meer dan openstaat, blijft te verwerken` };
    }
    if (open.length === ref.docs.length && same(sum, amount)) return { verdict: "voorstel", docs: open, amounts: open.map((x) => r2(x.rest)), basis, label: why };
    return review(`De mededeling noemt ${numbers}, maar het bedrag sluit niet: verdeel zelf`);
  }
  const named = fitting.filter((d) => d.rest > 0.004 && same(d.rest, amount) && sameName(text, d.counterparty));
  const d = named[0];
  if (named.length === 1 && d) {
    const rivals = fitting.filter((x) => x.rest > 0.004 && same(x.rest, amount)).length > 1
      || others.some((o) => o.id !== t.id && Math.sign(o.amount) === Math.sign(t.amount) && same(Math.abs(o.amount), amount) && sameName(`${o.counterparty ?? ""} ${o.description ?? ""}`, d.counterparty));
    // Een al betaalde verkoopfactuur of een aankoopcreditnota vraagt zonder verwijzing altijd een bevestiging.
    const confirm = (d.paid && d.direction === "verkoop") || d.doc_type === "creditnota";
    return { verdict: !rivals && !confirm && mayAuto(t) ? "auto" : "voorstel", docs: [d], amounts: [amount], basis: "naam", label: `Zelfde naam en exact ${eur(amount)}` };
  }
  return review(named.length ? `Meerdere documenten van dezelfde naam met ${eur(amount)}: kies zelf` : "Geen verwijzing of naam die met exact dit bedrag bij een openstaand document past", !named.length && ref.kind === "geen" || ref.kind === "onbekend");
}
