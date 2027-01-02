/**
 * "Betaald door de klant" en "afgeletterd met de bank" zijn twee verschillende dingen.
 * De bedragen komen uit de database (fin_bank_link_status): daar wordt de bankkoppeling afgeleid uit
 * werkelijke bankboekingen, nooit uit een betaald-markering of een betaling op de werkbon.
 */
export type BankLinkStatus = {
  invoice_id: string; local_invoice_id: string | null; total: number; credited: number; customer_paid: number;
  bank_linked: number; bank_rest: number; bank_over: number; cent_diff: number; uncertain: boolean; historic: boolean;
  wb_paid: number | null; wb_method: string | null; wb_paid_at: string | null;
  /** Deel dat volgens de werkbon(nen) met de kaart betaald is, met de betaaldag(en) in Brusselse tijd. */
  card_paid: number; card_dates: string[]; wb_numbers: string | null;
  /** Al geboekt betalingsverschil dat aan deze factuur hangt; cash van de werkbon staat apart en verwacht geen bankontvangst. */
  payment_diff: number; cash_paid: number; cash_rest: number;
  /** Te veel ontvangen op de kaart, apart als schuld aan de klant geboekt en nog na te kijken. */
  overpaid?: number;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
const CARD_METHOD = /(bancontact|kaart|card|visa|master|maestro|payconiq)/i;
const num = (v: unknown) => Number(v ?? 0);

export function toBankLinkStatus(row: Record<string, unknown>): BankLinkStatus {
  return {
    invoice_id: String(row["invoice_id"]), local_invoice_id: row["local_invoice_id"] ? String(row["local_invoice_id"]) : null,
    total: num(row["total"]), credited: num(row["credited"]), customer_paid: num(row["customer_paid"]), bank_linked: num(row["bank_linked"]),
    bank_rest: num(row["bank_rest"]), bank_over: num(row["bank_over"]), cent_diff: num(row["cent_diff"]),
    uncertain: row["uncertain"] === true, historic: row["historic"] === true,
    wb_paid: row["wb_paid"] == null ? null : num(row["wb_paid"]), wb_method: row["wb_method"] ? String(row["wb_method"]) : null,
    wb_paid_at: row["wb_paid_at"] ? String(row["wb_paid_at"]) : null,
    payment_diff: num(row["payment_diff"]), cash_paid: num(row["cash_paid"]), cash_rest: num(row["cash_rest"]),
    card_paid: num(row["card_paid"]), card_dates: Array.isArray(row["card_dates"]) ? (row["card_dates"] as unknown[]).map(String) : [],
    wb_numbers: row["wb_numbers"] ? String(row["wb_numbers"]) : null,
  };
}

export type BankLinkState = "geen_betaling" | "bank_afgeletterd" | "bank_open" | "bank_teveel" | "niet_eenduidig" | "historisch" | "cash_apart";
/** Wat er over de bankkant te zeggen valt; de klantbetaling wordt apart getoond. */
export function bankLinkState(s: BankLinkStatus): BankLinkState {
  if (s.historic) return "historisch";
  if (s.uncertain) return "niet_eenduidig";
  if (s.bank_over > 0.005) return "bank_teveel";
  if (s.bank_rest > 0.005) return "bank_open";
  if (s.cash_rest > 0.005) return "cash_apart";
  return s.customer_paid > 0.005 ? "bank_afgeletterd" : "geen_betaling";
}
const eur = (n: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
export function bankLinkLabel(s: BankLinkStatus): string {
  if (bankLinkState(s) === "bank_afgeletterd" && (s.overpaid ?? 0) > 0.004) return `Bank afgeletterd · ${eur(s.overpaid ?? 0)} te veel ontvangen, na te kijken`;
  switch (bankLinkState(s)) {
    case "historisch": return "Voldaan via historische herfacturatie";
    case "niet_eenduidig": return "Bankkoppeling niet eenduidig — controleer de boeking";
    case "bank_teveel": return `Meer bank gekoppeld dan de factuur: ${eur(s.bank_over)} te controleren`;
    case "bank_open": return `Bank nog af te letteren ${eur(s.bank_rest)}`;
    case "cash_apart": return `Cash ontvangen ${eur(s.cash_rest)} · geen bankontvangst verwacht`;
    case "bank_afgeletterd": return s.payment_diff > 0.004 ? `Bank afgeletterd · betalingsverschil ${eur(s.payment_diff)}` : Math.abs(s.cent_diff) > 0.004 ? `Bank afgeletterd · ${Math.round(Math.abs(s.cent_diff) * 100)} cent afwijking` : "Bank afgeletterd";
    default: return "Nog geen betaling";
  }
}

export type PaidLinkOption = "exact" | "commissie" | "bestaand" | "open" | "deel";
export type PaidLinkPlan = { difference: number; options: PaidLinkOption[]; linkAmount: number; blocked?: string };
/**
 * Wat er kan bij het koppelen van één echte bankontvangst aan één al betaalde factuur. `difference` = nog af te letteren min
 * werkelijk ontvangen (positief: te weinig ontvangen). Een nieuw verschil wordt hier nooit geboekt: alleen een verschil dat exact zo al
 * in de boekhouding staat (`booked`) kan het tekort verantwoorden; anders blijft de rest open.
 */
export function paidLinkPlan(rest: number, received: number, o: { gross?: number | null; partlyUsed?: boolean; booked?: number[] } = {}): PaidLinkPlan {
  const recv = r2(Math.abs(received));
  if (rest <= 0.004) return { difference: 0, options: [], linkAmount: 0, blocked: "Niets meer af te letteren" };
  if (o.gross != null) {
    const d = r2(rest - o.gross);
    return Math.abs(d) < 0.005 ? { difference: 0, options: ["commissie"], linkAmount: r2(o.gross) }
      : { difference: d, options: [], linkAmount: 0, blocked: "Het bruto bedrag van deze kaartuitbetaling is niet exact het nog af te letteren bedrag: kies alle facturen van de uitbetaling samen via Factuur kiezen." };
  }
  const d = r2(rest - recv);
  if (Math.abs(d) < 0.005) return { difference: 0, options: ["exact"], linkAmount: recv };
  if (d > 0) return { difference: d, options: !o.partlyUsed && (o.booked ?? []).some((b) => Math.abs(b - d) < 0.005) ? ["bestaand", "open"] : ["deel"], linkAmount: recv };
  return { difference: d, options: ["deel"], linkAmount: r2(rest) };
}

export type OverpaymentPlan = { gross: number; fee: number; excess: number; feeProven: boolean };
/**
 * Meer ontvangen op één kaartbetaling dan de factuur: de werkbon van deze factuur toont exact het bruto kaartbedrag, en dat is meer dan wat
 * nog af te letteren is. Het meerdere wordt in betwisting gehouden of als klanttegoed gevolgd, nooit een betalingsverschil of opbrengst. Zonder dat
 * werkbonbedrag geen plan: een uitbetaling kan ook voor meerdere klanten zijn.
 */
export function overpaymentPlan(s: BankLinkStatus, received: number, gross?: number | null): OverpaymentPlan | null {
  const net = r2(received);
  if (!(net > 0) || s.historic || s.uncertain || s.bank_rest <= 0.004 || s.card_paid <= 0.004 || s.cash_paid > 0.004 || !CARD_METHOD.test(s.wb_method ?? "")) return null;
  const card = r2(s.card_paid);
  if (gross != null && Math.abs(gross - card) > 0.004) return null;
  const fee = r2(card - net);
  if (fee < 0 || fee > r2(card * 0.1)) return null;
  const excess = r2(card - s.bank_rest);
  return excess > 0.004 ? { gross: card, fee, excess, feeProven: fee === 0 || gross != null } : null;
}
/** Rest die exact overeenkomt met een al geboekt, nog niet gekoppeld betalingsverschil (na een echte bankontvangst). */
export function bookedRest(s: BankLinkStatus, booked: number[]): number {
  if (s.historic || s.uncertain || s.bank_linked <= 0.004 || s.bank_rest <= 0.004) return 0;
  return booked.some((b) => Math.abs(b - s.bank_rest) < 0.005) ? r2(s.bank_rest) : 0;
}
