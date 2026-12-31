import type { InvoiceLine } from "./invoice";
import { dashboardToday } from "./dashboard-period";
import { listCsv } from "./list-export";

/**
 * Prestatiedatum = de dag (of periode) waarop het werk echt gebeurde. Ze staat los van de factuurdatum:
 * die is altijd de werkelijke dag van uitreiking in Brussel en wordt nooit door de app of het toestel meegegeven.
 */
export type ServiceRange = { start: string; end: string };
export type ServiceOrder = ServiceRange & { workOrderId: string; number: number | null };
export type InvoiceService = ServiceRange & { orders: ServiceOrder[] };
export type ServiceSource = "uren" | "aftekening" | "planning";

/** Kalenderdag in Brussel van een tijdstip; zonder tijdstip vandaag. */
export const brusselsDay = (at: Date | string = new Date()) => dashboardToday(new Date(at));

const nl = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
export const formatDay = nl;

export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Controle van een gekozen prestatiedatum; gebruikt door het scherm én opnieuw door de server. */
export function parseServiceRange(input: unknown, today = brusselsDay()): ServiceRange {
  const raw = (input ?? {}) as { start?: unknown; end?: unknown };
  const start = raw.start, end = raw.end ?? raw.start;
  if (!isCalendarDay(start) || !isCalendarDay(end)) throw new Error("Kies een geldige prestatiedatum");
  if (start > end) throw new Error("De prestatieperiode eindigt vóór ze begint");
  if (end > today) throw new Error("De prestatiedatum mag niet in de toekomst liggen");
  if (start < "2000-01-01") throw new Error("Kies een geldige prestatiedatum");
  return { start, end };
}

export type ServiceWorkOrder = {
  signed_at?: string | null; scheduled_date?: string | null; subcontract_auto?: boolean | null;
  time_entries?: { started_at: string; ended_at: string | null }[] | null;
};

/** Werkelijke uitvoering van een werkbon. Zelfde regel als work_order_service_days in de database. */
export function proposedService(wo: ServiceWorkOrder, today = brusselsDay()): (ServiceRange & { source: ServiceSource }) | null {
  let found: (ServiceRange & { source: ServiceSource }) | null = null;
  const worked = (wo.time_entries ?? []).filter((t): t is { started_at: string; ended_at: string } => !!t.ended_at && new Date(t.ended_at) > new Date(t.started_at));
  if (worked.length) {
    const starts = worked.map((t) => brusselsDay(t.started_at)).sort();
    const ends = worked.map((t) => brusselsDay(new Date(new Date(t.ended_at).getTime() - 1))).sort();
    found = { start: starts[0] ?? "", end: ends[ends.length - 1] ?? "", source: "uren" };
  } else {
    const planned = wo.scheduled_date && wo.scheduled_date <= today ? wo.scheduled_date : null;
    if (wo.subcontract_auto && planned) found = { start: planned, end: planned, source: "planning" };
    else if (wo.signed_at) { const day = brusselsDay(wo.signed_at); found = { start: day, end: day, source: "aftekening" }; }
    else if (planned) found = { start: planned, end: planned, source: "planning" };
  }
  return found && found.end <= today ? found : null;
}

/** Vastgelegde prestatiedatum van een factuurrij, of null bij documenten waar ze nooit bewaard is. */
export function invoiceService(inv: { service_start?: string | null; service_end?: string | null; service_dates?: unknown }): InvoiceService | null {
  if (!inv.service_start || !inv.service_end) return null;
  const orders = (Array.isArray(inv.service_dates) ? inv.service_dates : []) as ServiceOrder[];
  return { start: inv.service_start, end: inv.service_end, orders };
}

export const serviceText = (s: ServiceRange) => (s.start === s.end ? nl(s.start) : `${nl(s.start)} t/m ${nl(s.end)}`);
export const serviceLabel = (s: ServiceRange) => (s.start === s.end ? "Prestatiedatum" : "Prestatieperiode");

/** Eén regel per werkbon op een verzamelfactuur; leeg bij één werkbon of een losse factuur. */
export const serviceOrderText = (s: InvoiceService) =>
  s.orders.length > 1 ? `Uitgevoerd: ${s.orders.map((o) => `werkbon ${o.number ?? "zonder nummer"} op ${serviceText(o)}`).join("; ")}` : "";

/** Prestatie van één factuurlijn op een verzamelfactuur, herkend aan de titel die bij het samenvoegen gezet is. */
export function lineService(line: InvoiceLine, s: InvoiceService | null | undefined): ServiceOrder | null {
  if (!s || s.orders.length < 2) return null;
  const hits = s.orders.filter((o) => line.group === `Werkbon ${o.number ?? "Nieuw"}`);
  return hits.length === 1 ? hits[0] ?? null : null;
}

/**
 * De factuurdatum ligt vast bij de nummering. Een document van een vorig jaar dat nog nooit is uitgereikt, mag niet
 * alsnog vertrekken met die oude datum: dat zou een geantedateerde factuur zijn. Een onderbroken verzending wel afwerken.
 */
export function staleDraftReason(inv: { issue_date: string; status: string; kind?: string | null; sent_at?: string | null; pdf_sent_at?: string | null; okioki_sent_at?: string | null; peppol_sent_at?: string | null; post_sent_at?: string | null }, today = brusselsDay()): string | null {
  if (inv.issue_date.slice(0, 4) >= today.slice(0, 4)) return null;
  if (inv.status === "verzonden" || inv.sent_at || inv.pdf_sent_at || inv.okioki_sent_at || inv.peppol_sent_at || inv.post_sent_at) return null;
  const how = inv.status === "concept"
    ? "Verwijder dit concept en maak het opnieuw"
    : "Maak een creditnota en een nieuwe factuur";
  return `Genummerd op ${nl(inv.issue_date)} maar nooit uitgereikt: verzenden zou de factuur antedateren. ${how}; de nieuwe factuur krijgt de datum van vandaag en je kiest de prestatiedatum.`;
}

export type CutoffInvoice = {
  id: string; number: string; kind: string; status: string; issue_date: string; customer: unknown; lines: unknown;
  net: number; vat: number; total: number; paid_amount: number; credit_for?: string | null;
  service_start?: string | null; service_end?: string | null; service_dates?: unknown;
};
export type CutoffRow = {
  id: string; number: string; kind: string; customer: string; service: InvoiceService; issueDate: string;
  net: number; vat: number; total: number; status: string; crossesYear: boolean; perOrder: string; creditOf: string | null;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
/** Decimale komma, zodat Excel in het Nederlands er een getal van maakt. */
const amount = (n: number) => r2(n).toFixed(2).replace(".", ",");
const STATUS: Record<string, string> = { concept: "Te verzenden", verzonden: "Verzonden", fout: "Mislukt" };

/** Standaard het jaar dat het laatst is afgelopen in de eerste jaarhelft, anders het lopende jaar. */
export const defaultCutoffYear = (today = brusselsDay()) => Number(today.slice(0, 4)) - (today.slice(5, 7) <= "06" ? 1 : 0);

/**
 * Prestaties van een jaar die pas in een later jaar gefactureerd zijn: leeslijst voor de boekhouder, geen boeking.
 * Creditnota's op zo'n factuur komen mee, met de prestatie van de oorspronkelijke factuur.
 */
export function cutoffRows(invoices: CutoffInvoice[], year: number): CutoffRow[] {
  const last = `${year}-12-31`;
  const inYear = invoices.filter((i) => i.kind !== "creditnota" && i.service_start && i.service_start <= last && i.issue_date > last);
  const byId = new Map(inYear.map((i) => [i.id, i]));
  const credits = invoices.filter((i) => i.kind === "creditnota" && i.credit_for && byId.has(i.credit_for));
  return [...inYear, ...credits].flatMap((i) => {
    const origin = i.kind === "creditnota" ? byId.get(i.credit_for ?? "") ?? null : null;
    const service = invoiceService(origin ?? i);
    if (!service) return [];
    const lines = (Array.isArray(i.lines) ? i.lines : []) as InvoiceLine[];
    const perOrder = service.orders.length < 2 ? "" : service.orders.map((o) => {
      const own = lines.filter((l) => lineService(l, service)?.workOrderId === o.workOrderId);
      return `werkbon ${o.number ?? "zonder nummer"}: ${serviceText(o)}${own.length ? ` (netto ${amount(own.reduce((s, l) => s + Number(l.amount), 0))})` : ""}`;
    }).join(" | ");
    return [{
      id: i.id, number: i.number, kind: i.kind, customer: (i.customer as { name?: string } | null)?.name ?? "", service, issueDate: i.issue_date,
      net: Number(i.net), vat: Number(i.vat), total: Number(i.total),
      status: `${STATUS[i.status] ?? i.status}${i.kind !== "creditnota" && Number(i.total) - Number(i.paid_amount) <= 0.005 ? ", betaald" : ""}`,
      crossesYear: service.end > last, perOrder, creditOf: origin?.number ?? null,
    }];
  }).sort((a, b) => a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number, "nl", { numeric: true }));
}

export function cutoffCsv(rows: CutoffRow[]): string {
  return listCsv(
    ["Document", "Nummer", "Klant", "Prestatie van", "Prestatie t/m", "Factuurdatum", "Netto", "Btw", "Totaal", "Status", "Loopt over jaargrens", "Per werkbon", "Creditnota op factuur"],
    rows.map((r) => [r.kind === "creditnota" ? "Creditnota" : "Factuur", r.number, r.customer, nl(r.service.start), nl(r.service.end), nl(r.issueDate), amount(r.net), amount(r.vat), amount(r.total), r.status, r.crossesYear ? "ja" : "nee", r.perOrder, r.creditOf]),
  );
}
