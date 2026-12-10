export const STOCK_KINDS = [
  { key: "telling", label: "Telling", hint: "Geteld aantal in voorraad" },
  { key: "aankoop", label: "Aankoop", hint: "Aantal bijgekomen" },
  { key: "verkoop", label: "Verkoop", hint: "Aantal verkocht" },
  { key: "correctie", label: "Correctie", hint: "Verschil, bv. -2 of 5" },
] as const;
export type StockKind = (typeof STOCK_KINDS)[number]["key"];

/**
 * De voorraadbeweging die bij een invoer hoort. Een telling geeft het getelde aantal en wordt het verschil met het
 * huidige saldo; aankoop telt bij, verkoop trekt af, een correctie is het verschil zelf. Bewegingen worden nooit
 * gewijzigd of gewist, dus een fout herstel je met een nieuwe beweging.
 */
export function stockMove(kind: StockKind, amount: number, current: number): { delta: number } | { error: string } {
  if (!Number.isFinite(amount) || Math.abs(amount) > 1_000_000) return { error: "Geef een geldig aantal." };
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  if (kind === "telling") {
    if (amount < 0) return { error: "Een telling kan niet negatief zijn." };
    const delta = r3(amount - current);
    return delta === 0 ? { error: "De voorraad klopt al met deze telling." } : { delta };
  }
  if (kind === "correctie") return amount === 0 ? { error: "Geef het verschil, bv. -2 of 5." } : { delta: r3(amount) };
  if (amount <= 0) return { error: "Geef een aantal groter dan nul." };
  return { delta: kind === "aankoop" ? r3(amount) : -r3(amount) };
}

/** Saldo per product uit de opgetelde bewegingen; een product zonder beweging staat op nul. */
export function stockMap(rows: readonly { product_id: string; quantity: number | string | null }[] | null | undefined): Map<string, number> {
  return new Map((rows ?? []).map((r) => [r.product_id, Number(r.quantity) || 0]));
}
