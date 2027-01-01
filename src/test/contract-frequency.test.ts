import { describe, expect, it, onTestFinished, vi } from "vitest";
import { lineFrequency, parseFrequency, splitByFrequency } from "@/lib/contract-frequency";

const half = { every: 6, unit: "maand" as const };

describe("frequentie per lijn van een contractvoorstel", () => {
  it("een lijn zonder eigen frequentie volgt het voorstel", () => {
    expect(lineFrequency({}, half)).toEqual(half);
    expect(lineFrequency({ repeatEvery: 1, repeatUnit: "jaar" }, half)).toEqual({ every: 1, unit: "jaar" });
  });
  it("een ongeldige frequentie valt terug op het voorstel", () => {
    expect(parseFrequency("0-maand")).toBeNull();
    expect(parseFrequency("2-dag")).toBeNull();
    expect(lineFrequency({ repeatEvery: 3, repeatUnit: "dag" }, half)).toEqual(half);
  });
  it("één voorstel met verschillende frequenties wordt per frequentie verdeeld", () => {
    const groups = splitByFrequency<{ d: string; repeatEvery?: number; repeatUnit?: string }>([
      { d: "dakgoten" },
      { d: "regenput", repeatEvery: 1, repeatUnit: "jaar" },
      { d: "afvoeren", repeatEvery: 6, repeatUnit: "maand" },
      { d: "septische put", repeatEvery: 1, repeatUnit: "jaar" },
    ], half);
    expect(groups.map((g) => [g.every, g.unit, g.lines.map((l) => l.d)])).toEqual([
      [6, "maand", ["dakgoten", "afvoeren"]],
      [1, "jaar", ["regenput", "septische put"]],
    ]);
  });
  it("zonder afwijkende lijnen blijft het één frequentie", () => {
    expect(splitByFrequency<{ d: string; repeatEvery?: number }>([{ d: "a" }, { d: "b" }], half)).toHaveLength(1);
  });
});

describe("akkoord op een contractvoorstel met verschillende frequenties", () => {
  const line = (description: string, price: number, extra: object = {}) => ({ description, quantity: 1, unit: "st", unitPrice: price, amount: price, ...extra });
  function fakeDb(quote: Record<string, unknown>) {
    const inserted: Record<string, unknown>[][] = [];
    const updates: Record<string, unknown>[] = [];
    const db = {
      from: (table: string) => ({
        select: () => table === "quotes"
          ? { eq: () => ({ maybeSingle: async () => ({ data: quote }) }) }
          : Promise.resolve({ data: [{ number: "2026/00004" }] }),
        insert: (rows: Record<string, unknown>[]) => { inserted.push(rows); return { select: async () => ({ data: rows.map((_, i) => ({ id: `c${i + 1}` })), error: null }) }; },
        update: (values: Record<string, unknown>) => { updates.push(values); return { eq: async () => ({ error: null }) }; },
      }),
    };
    return { db, inserted, updates };
  }
  const quote = (lines: unknown[]) => ({
    id: "q1", number: "OFF-1", kind: "contract", status: "verzonden", vat_rate: 21, customer_id: "k1", customer: { name: "Klant" }, intro: "Onderhoud",
    technician_id: null, contract_id: null, contract_repeat_every: 6, contract_repeat_unit: "maand", contract_start_date: "2027-03-01", contract_end_date: null, lines,
  });

  it("maakt per frequentie een eigen contract met alleen zijn eigen lijnen", async () => {
    // Het contractnummer begint met het lopende jaar: leg "vandaag" vast, anders faalt deze test elk nieuw jaar.
    vi.useFakeTimers({ now: new Date("2026-12-15T10:00:00Z"), toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { signQuoteRecord } = await import("@/lib/quote-sign.server");
    const f = fakeDb(quote([line("Dakgoten", 100, { group: "Vooraan Links" }), line("Regenput", 250, { group: "Vooraan Rechts", repeatEvery: 1, repeatUnit: "jaar" }), line("Septische put", 300, { group: "Achteraan", repeatEvery: 1, repeatUnit: "jaar" })]));
    await signQuoteRecord(f.db, { column: "id", value: "q1" }, { signature: "s", name: "Klant", options: [] });
    expect(f.inserted).toHaveLength(1);
    const rows = f.inserted[0] ?? [];
    expect(rows.map((r) => [r["number"], r["repeat_every"], r["repeat_unit"], r["invoice_amount"], r["next_date"]])).toEqual([
      ["2026/00005", 6, "maand", 100, "2027-03-01"],
      ["2026/00006", 1, "jaar", 550, "2027-03-01"],
    ]);
    expect((rows[1]?.["billing_lines"] as { description: string }[]).map((l) => l.description)).toEqual(["Regenput", "Septische put"]);
    expect((rows[0]?.["billing_lines"] as { group: string }[]).map((l) => l.group)).toEqual(["Vooraan Links"]);
    expect((rows[1]?.["billing_lines"] as { group: string }[]).map((l) => l.group)).toEqual(["Vooraan Rechts", "Achteraan"]);
    expect(rows[0]?.["name"]).toBe("Onderhoud — Halfjaarlijks");
    expect(f.updates[0]?.["contract_id"]).toBe("c1");
  });

  it("blijft één contract wanneer geen lijn afwijkt", async () => {
    const { signQuoteRecord } = await import("@/lib/quote-sign.server");
    const f = fakeDb(quote([line("Dakgoten", 100), line("Afvoeren", 50)]));
    await signQuoteRecord(f.db, { column: "id", value: "q1" }, { signature: "s", name: "Klant", options: [] });
    const rows = f.inserted[0] ?? [];
    expect(rows).toHaveLength(1);
    expect([rows[0]?.["name"], rows[0]?.["repeat_every"], rows[0]?.["invoice_amount"]]).toEqual(["Onderhoud", 6, 150]);
  });
});
