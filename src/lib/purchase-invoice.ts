import { bicFromIban } from "./iban-bic";
import { needsPurchaseBankDetails } from './supplier-rules';

export type PurchaseLine = {
  description: string;
  quantity: number;
  unit: string;
  /** Price per piece as the document shows it. */
  unitPrice: number;
  /** Line total without tax — the anchor every sum and booking uses. */
  amount: number;
  account?: string | null;
  /** Tax percentage as read from the document (0, 6, 12, 21…); null when the document does not say. */
  vatRate?: number | null;
  /** Tax amount of this line, read or derived; null when the document gives no clue at all. */
  vat?: number | null;
  /** Line total including tax, read or derived; null when unknown. */
  total?: number | null;
  /** Discount metadata only: amount is already net AFTER this discount. */
  discountPercent?: number | null;
  discountAmount?: number | null;
  discountBase?: number | null;
};

export type ParsedPurchaseInvoice = {
  supplierName: string;
  supplierVat: string | null;
  supplierIban: string | null;
  supplierBic: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  lines: PurchaseLine[];
  net: number;
  vat: number;
  total: number;
  paymentRef: string | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" ? Number(v.replace(",", ".")) || 0 : 0);
const optionalNum = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const isoDate = (v: unknown) => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};
/** A BIC is always upper case and written without spaces, so the same code stays in one shape. */
const bic = (v: unknown) => {
  const s = str(v);
  return s ? s.toUpperCase().replace(/\s/g, "") : null;
};

/** A tax percentage is 0..100; "21", "21%", 21,5 are all accepted, anything else is unknown. */
const vatRateValue = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(",", ".").replace("%", "").trim());
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : null;
};

const VAT_GRID = [0, 6, 12, 21];

/** Pure: the percentage behind a known net + tax pair, snapped to the Belgian grid when it nearly matches. */
function rateFromVat(net: number, vat: number): number {
  const raw = (vat / net) * 100;
  return VAT_GRID.find((g) => Math.abs(g - raw) < 0.5) ?? Math.round(raw * 10) / 10;
}

/** Pure: give every line a tax percentage — the document's own rate when it says one, otherwise 21%. */
export function fillMissingVatRates(lines: PurchaseLine[], docNet: number, docVat: number): PurchaseLine[] {
  const docRate = docNet > 0 && docVat >= 0 ? rateFromVat(docNet, docVat) : null;
  const fallback = docRate !== null && VAT_GRID.includes(docRate) ? docRate : 21;
  return lines.map((l) => l.vatRate != null ? l : { ...l, vatRate: fallback, vat: r2(l.amount * fallback / 100), total: r2(l.amount * (1 + fallback / 100)) });
}

/** Pure: normalizes raw AI output into a clean purchase invoice; never trusts the AI's totals blindly. */
export function normalizePurchaseInvoice(raw: unknown): ParsedPurchaseInvoice {
  const o = (raw ?? {}) as Record<string, unknown>;
  const lines: PurchaseLine[] = (Array.isArray(o["lines"]) ? o["lines"] : []).slice(0, 200).map((l) => {
    const lo = (l ?? {}) as Record<string, unknown>;
    const quantity = num(lo["quantity"]) || 1;
    const unit = str(lo["unit"]) ?? "st";
    const unitPrice = num(lo["unitPrice"]);
    const rate = vatRateValue(lo["vatRate"]);
    const discountPercent = vatRateValue(lo["discountPercent"]);
    const discountAmount = optionalNum(lo["discountAmount"]);
    const base = optionalNum(lo["discountBase"]) ?? r2(quantity * unitPrice);
    const discount = discountAmount ?? (discountPercent !== null ? r2(base * discountPercent / 100) : 0);
    // What the document states wins; a missing figure is derived from the rest of the line, never invented.
    const statedNet = optionalNum(lo["net"]) ?? optionalNum(lo["amount"]);
    let net = r2(statedNet ?? (base - discount));
    let vat: number | null = optionalNum(lo["vat"]);
    let total: number | null = optionalNum(lo["total"]);
    if (!net && total && vat) net = r2(total - vat);
    if (!net && total && rate !== null) net = r2(total / (1 + rate / 100));
    if (vat === null && total !== null && net) vat = r2(total - net);
    if (vat === null && rate !== null && net) vat = r2(net * rate / 100);
    if (total === null && net && vat !== null) total = r2(net + vat);
    if (total === null && net && rate !== null) total = r2(net * (1 + rate / 100));
    const vatRate = rate ?? (net && vat !== null ? rateFromVat(net, vat) : null);
    return {
      description: str(lo["description"]) ?? "Lijn",
      quantity,
      unit,
      unitPrice,
      amount: net,
      ...(str(lo["account"]) ? { account: str(lo["account"]) } : {}),
      vatRate,
      vat,
      total,
      ...(discountPercent !== null || discountAmount !== null ? {
        discountPercent, discountAmount: r2(discount), discountBase: r2(net + discount),
      } : {}),
    };
  });
  const linesNet = r2(lines.reduce((s, l) => s + l.amount, 0));
  let total = r2(num(o["total"]));
  let vat = r2(num(o["vat"]));
  // Prefer the invoice's own total; fall back to the sum of the lines.
  let net = r2(num(o["net"])) || (total ? r2(total - vat) : linesNet);
  // Some sources state the pre-discount net while already reducing tax. Only
  // repair an exact, identifiable discount omission; preserve other differences.
  const discounts = lines.filter(l => l.amount < 0 && /korting|discount|allowance/i.test(l.description));
  const discountNet = r2(discounts.reduce((s, l) => s + l.amount, 0));
  if (discountNet < 0 && Math.abs(r2(net + discountNet) - linesNet) <= 0.02) {
    const linesVat = r2(lines.reduce((s, l) => s + lineTotals(l).vat, 0));
    const discountVat = r2(discounts.reduce((s, l) => s + lineTotals(l).vat, 0));
    const vatDelta = Math.abs(r2(vat + discountVat) - linesVat) <= 0.02 ? discountVat : 0;
    net = r2(net + discountNet);
    vat = r2(vat + vatDelta);
    if (total) total = r2(total + discountNet + vatDelta);
  }
  const supplierIban = str(o["supplierIban"])?.toUpperCase().replace(/\s/g, "") || null;
  const derivedBic = supplierIban && /^(BE\d{14}|NL\d{2}[A-Z]{4}\d{10})$/.test(supplierIban) ? bicFromIban(supplierIban) : null;
  return {
    supplierName: str(o["supplierName"]) ?? "Onbekend",
    supplierVat: str(o["supplierVat"]),
    supplierIban,
    supplierBic: bic(o["supplierBic"]) ?? derivedBic,
    invoiceNumber: str(o["invoiceNumber"]),
    invoiceDate: isoDate(o["invoiceDate"]),
    dueDate: isoDate(o["dueDate"]),
    lines,
    net,
    vat,
    total: total || r2(net + vat),
    paymentRef: str(o["paymentRef"]),
  };
}

/** Explicit user edit: replace the discount, never subtract it a second time. */
export function setPurchaseLineDiscount(line: PurchaseLine, value: number, mode: "percent" | "amount"): PurchaseLine {
  if (!Number.isFinite(value) || value < 0) throw new Error("Korting moet een positief getal zijn");
  const base = r2(line.discountBase ?? line.amount + (line.discountAmount ?? 0));
  if (base < 0) throw new Error("Geen korting op een negatieve lijn");
  const discount = r2(mode === "percent" ? base * value / 100 : value);
  if ((mode === "percent" && value > 100) || discount > base) throw new Error("Korting mag niet groter zijn dan het lijnbedrag");
  const amount = r2(base - discount);
  const vat = line.vatRate != null ? r2(amount * line.vatRate / 100) : null;
  return { ...line, discountBase: base, discountPercent: mode === "percent" ? value : null, discountAmount: discount, amount, vat, total: vat === null ? null : r2(amount + vat) };
}

/** Adjust document totals by the edited lines' delta; keep unrelated source differences intact. */
export function setPurchaseDocumentDiscount(lines: PurchaseLine[], value: number, mode: "percent" | "amount"): PurchaseLine[] {
  const targets = lines.filter(l => l.amount >= 0);
  if (mode === "percent") return lines.map(l => l.amount >= 0 ? setPurchaseLineDiscount(l, value, mode) : l);
  const base = r2(targets.reduce((s, l) => s + (l.discountBase ?? l.amount + (l.discountAmount ?? 0)), 0));
  if (!Number.isFinite(value) || value < 0 || r2(value) > base) throw new Error("Korting mag niet groter zijn dan het lijnbedrag");
  let remaining = Math.round(value * 100), remainingBase = Math.round(base * 100);
  return lines.map(l => {
    if (l.amount < 0) return l;
    const lineBase = Math.round((l.discountBase ?? l.amount + (l.discountAmount ?? 0)) * 100);
    const cents = remainingBase > 0 ? Math.round(remaining * lineBase / remainingBase) : 0;
    remaining -= cents; remainingBase -= lineBase;
    return setPurchaseLineDiscount(l, cents / 100, "amount");
  });
}

/** Adjust document totals by the edited lines' delta; keep unrelated source differences intact. */
export function purchaseDiscountTotals(before: PurchaseLine[], after: PurchaseLine[], totals: { net: number; vat: number; total: number }) {
  const sum = (lines: PurchaseLine[]) => lines.reduce((s, l) => { const t = lineTotals(l); return { net: s.net + t.net, vat: s.vat + t.vat }; }, { net: 0, vat: 0 });
  const a = sum(before), b = sum(after);
  const net = r2(totals.net + b.net - a.net), vat = r2(totals.vat + b.vat - a.vat);
  return { net, vat, total: r2(totals.total + b.net - a.net + b.vat - a.vat) };
}

/** Pure: the three amounts of one line — what is known, plus what follows from the tax percentage. */
export function lineTotals(l: PurchaseLine): { net: number; vat: number; total: number } {
  const net = r2(num(l.amount));
  const vat = l.vat ?? (l.vatRate != null ? r2(net * l.vatRate / 100) : 0);
  return { net, vat: r2(vat), total: r2(l.total ?? net + vat) };
}

/** Pure: consistency warnings the admin should check before approving. */
export function purchaseInvoiceWarnings(inv: ParsedPurchaseInvoice, method = 'overschrijving', status = 'te_controleren'): string[] {
  const w: string[] = [];
  const linesNet = r2(inv.lines.reduce((s, l) => s + l.amount, 0));
  if (inv.lines.length && Math.abs(linesNet - inv.net) > 0.02) w.push(`Som van de lijnen (${linesNet.toFixed(2)}) wijkt af van het nettobedrag (${inv.net.toFixed(2)})`);
  if (Math.abs(inv.net + inv.vat - inv.total) > 0.02) w.push("Netto + btw klopt niet met het totaal");
  if (inv.lines.some((l) => l.vat != null || l.vatRate != null)) {
    const linesVat = r2(inv.lines.reduce((s, l) => s + lineTotals(l).vat, 0));
    if (Math.abs(linesVat - inv.vat) > 0.02) w.push(`Btw van de lijnen (${linesVat.toFixed(2)}) wijkt af van de btw op het document (${inv.vat.toFixed(2)})`);
  }
  if (!inv.total) w.push("Geen totaalbedrag gevonden");
  if (needsPurchaseBankDetails(method, status) && !inv.supplierIban) w.push("Geen IBAN van de leverancier gevonden — nodig om te betalen");
  if (!inv.dueDate) w.push("Geen vervaldag gevonden");
  if (!inv.invoiceNumber) w.push("Geen factuurnummer gevonden");
  return w;
}

const hasDiscount = (l: PurchaseLine) => l.discountPercent != null || l.discountAmount != null;
const formulaParts = (l: PurchaseLine) => {
  const base = r2(num(l.quantity) * num(l.unitPrice));
  // A discount never applies to a negative (credit) line, and never exceeds the line itself.
  const discount = base <= 0 ? 0 : l.discountPercent != null ? r2(base * l.discountPercent / 100) : Math.min(r2(l.discountAmount ?? 0), base);
  return { base, discount, net: r2(base - discount) };
};
const withNet = (l: PurchaseLine, amount: number): PurchaseLine => {
  const vat = l.vatRate != null ? r2(amount * l.vatRate / 100) : null;
  return { ...l, amount, vat, total: vat === null ? null : r2(amount + vat) };
};

/** Pure: true when the line's net is not quantity × price − discount, so it was read or typed as its own figure. */
export function purchaseLineNetIsManual(l: PurchaseLine): boolean {
  return Math.abs(formulaParts(l).net - r2(num(l.amount))) > 0.005;
}

/** Pure: explicit reset of one line to quantity × price − discount (the discount is applied once, on the gross). */
export function purchaseLineFromFormula(l: PurchaseLine): PurchaseLine {
  const f = formulaParts(l);
  return withNet(hasDiscount(l) ? { ...l, discountBase: f.base, discountAmount: f.discount } : l, f.net);
}

/**
 * Pure: one edit of one line in the editor. Quantity and price move the net only while the net still
 * follows the formula; a net that was read or typed by hand stays. Text and account never touch amounts.
 */
export function editPurchaseLine(line: PurchaseLine, patch: Partial<PurchaseLine>): PurchaseLine {
  const next = { ...line, ...patch };
  if ("amount" in patch) {
    const amount = r2(num(patch.amount));
    if (!hasDiscount(line)) return withNet(next, amount);
    if (amount < 0) return withNet({ ...next, discountPercent: null, discountAmount: null, discountBase: null }, amount);
    // Keep the discount as information about this net; never subtract it again.
    const d = r2(line.discountAmount ?? 0), base = r2(amount + d);
    const pct = line.discountPercent != null && r2(base * line.discountPercent / 100) === d ? line.discountPercent : null;
    return withNet({ ...next, discountAmount: d, discountBase: base, discountPercent: pct }, amount);
  }
  if ("quantity" in patch || "unitPrice" in patch) return purchaseLineNetIsManual(line) ? next : purchaseLineFromFormula(next);
  if ("vatRate" in patch) return withNet(next, r2(num(line.amount)));
  return next;
}

/** Pure: what the lines add up to, each line rounded to the cent first. */
export function purchaseLineSums(lines: PurchaseLine[]): { net: number; vat: number; total: number } {
  const s = lines.reduce((a, l) => { const t = lineTotals(l); return { net: a.net + t.net, vat: a.vat + t.vat }; }, { net: 0, vat: 0 });
  return { net: r2(s.net), vat: r2(s.vat), total: r2(s.net + s.vat) };
}

/**
 * Pure: the editor's single path for every line change (add, remove, edit, discount). Document totals move by
 * exactly what the lines changed, so a source rounding or a hand-typed total keeps its cent difference.
 */
export function applyPurchaseLines<T extends { lines: PurchaseLine[]; net: number; vat: number; total: number }>(doc: T, lines: PurchaseLine[]): T {
  return { ...doc, lines, ...purchaseDiscountTotals(doc.lines, lines, { net: Number(doc.net), vat: Number(doc.vat), total: Number(doc.total) }) };
}

/** Pure: how far the document totals sit from the lines; null when they agree to the cent. */
export function purchaseTotalsDeviation(doc: { lines: PurchaseLine[]; net: number; vat: number; total: number }): { net: number; vat: number; total: number } | null {
  const s = purchaseLineSums(doc.lines);
  const d = { net: r2(Number(doc.net) - s.net), vat: r2(Number(doc.vat) - s.vat), total: r2(Number(doc.total) - s.total) };
  return d.net || d.vat || d.total ? d : null;
}
