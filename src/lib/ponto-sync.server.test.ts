import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./connectionKeyCrypto.server", () => ({ decryptConnectionKey: () => "id\ngeheim" }));
const stored = vi.hoisted(() => vi.fn(async (_db: unknown, _rows: unknown[]) => undefined));
vi.mock("./ponto-store", () => ({ storePontoTransactions: stored }));
import { syncPontoPayments } from "./ponto-sync.server";
import { tenantDb } from "./tenant.server";

const A = "aaaaaaaa-0000-4000-8000-000000000001", B = "bbbbbbbb-0000-4000-8000-000000000002";
type Row = Record<string, unknown>;
type Tx = { id: string; amount: number; ref: string; name?: string };
const id = (n: number) => `f${String(n).padStart(6, "0")}`;

/**
 * Verzonnen databank met twee bedrijven, die net als de echte hoogstens `cap` rijen per vraag teruggeeft en ALLE filters werkelijk toepast,
 * plus een verzonnen bank. De controle loopt via dezelfde bedrijfsafscherming als de uurlijkse taak. Er gaat niets naar buiten.
 */
function world(tables: Record<string, Row[]>, txs: Tx[], o: { cap?: number; rpc?: boolean; fail?: string } = {}) {
  const all: Record<string, Row[]> = { settings: [A, B].map((t, i) => ({ id: i + 1, tenant_id: t, ponto_client_ciphertext: "x" })), invoices: [], fin_invoices: [], purchase_invoices: [], ponto_reconciliations: [], fin_bank_tx: [], ...tables };
  const rpc = vi.fn(async (_fn: string, _args: Row) => ({ data: o.rpc ?? true, error: null }));
  const updates: [string, string][] = [];
  const from = (t: string) => {
    let rows = all[t]!.map((r): Row => ({ tenant_id: A, ...r })); let one = false, max = o.cap ?? 1000, write = false;
    const keep = (f: (r: Row) => boolean) => { rows = rows.filter(f); return q; };
    const q: Row = {
      setHeader: () => q, select: () => q, update: () => { write = true; return q; },
      eq: (c: string, v: unknown) => keep((r) => r[c] === v), neq: (c: string, v: unknown) => keep((r) => r[c] !== v),
      gt: (c: string, v: string | number) => keep((r) => (r[c] as string) > (v as string)), in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      like: (c: string, v: string) => keep((r) => String(r[c]).startsWith(v.replace("%", ""))),
      order: (c: string) => { rows.sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : 1)); return q; },
      limit: (n: number) => { max = Math.min(max, n); return q; }, single: () => { one = true; return q; },
      then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
        if (write) for (const r of rows) updates.push([t, String(r["tenant_id"])]);
        if (o.fail === t) return Promise.resolve({ data: null, error: { message: "leesfout" } }).then(ok, no);
        return Promise.resolve(one ? (rows.length === 1 ? { data: rows[0], error: null } : { data: null, error: { message: "geen" } }) : { data: rows.slice(0, max), error: null }).then(ok, no);
      },
    };
    return q;
  };
  const http = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes("oauth2") ? { access_token: "t" }
      : url.includes("/transactions") ? { data: txs.map((t) => ({ id: t.id, attributes: { amount: t.amount, remittanceInformation: t.ref, executionDate: "2027-01-01", counterpartName: t.name ?? "Fictieve klant" } })) }
      : { data: [{ id: "a1" }] },
  }));
  vi.stubGlobal("fetch", http);
  const raw = { from, rpc };
  return { rpc, http, updates, raw, run: (t = A) => syncPontoPayments(tenantDb(raw as never, t), t), booked: () => rpc.mock.calls.map(([, a]) => [a["p_id"], a["p_key"]]) };
}
const inv = (n: number, number: string, total: number, paid = 0, extra: Row = {}): Row => ({ id: id(n), number, total, paid_amount: paid, kind: "factuur", ...extra });
const book = (n: number, number: string, extra: Row = {}): Row => ({ id: id(n), number, source_ref: `oud-${n}`, direction: "verkoop", doc_type: "factuur", ...extra });
afterEach(() => { vi.unstubAllGlobals(); stored.mockClear(); });

describe("uurlijkse Ponto-controle: wat ze wél doet", () => {
  it("lettert een ontvangst met de juiste referentie af, binnen het eigen bedrijf", async () => {
    const w = world({ invoices: [inv(1, "20261030", 240.23)] }, [{ id: "t1", amount: 240.23, ref: "002026103058" }]);
    expect((await w.run()).matched).toEqual(["20261030"]);
    expect(w.booked()).toEqual([[id(1), "a1:t1"]]); expect(w.updates).toEqual([["settings", A]]);
    expect(stored).toHaveBeenCalledTimes(1);
  });
  it("een goedgekeurde aankoop met de juiste referentie blijft afgeletterd worden", async () => {
    const w = world({ purchase_invoices: [{ id: "p1", invoice_number: "LEV-77", payment_ref: null, total: 50, kind: "factuur", status: "goedgekeurd", bank_paid_base: 0 }] }, [{ id: "t1", amount: -50, ref: "LEV-77" }]);
    expect((await w.run()).purchaseMatched).toEqual(["LEV-77"]);
  });
});

describe("de verwijzing wordt tegen alle facturen gelegd, ook betaalde", () => {
  const nothing = async (tables: Record<string, Row[]>, ...txs: Tx[]) => { const w = world(tables, txs); expect((await w.run()).matched).toEqual([]); expect(w.rpc).not.toHaveBeenCalled(); };
  it("referentie van een betaalde factuur gaat niet naar een open factuur met hetzelfde bedrag of een ander genoemd nummer", async () => {
    const docs = [inv(1, "20261030", 240.23, 240.23), inv(2, "20261052", 240.23)];
    await nothing({ invoices: docs }, { id: "t1", amount: 240.23, ref: "002026103058" });
    await nothing({ invoices: docs }, { id: "t1", amount: 240.23, ref: "002026103058 factuur 20261052" });
  });
  it("een historisch nummer van vier cijfers, betaald of overgenomen, telt mee als eigenaar", async () => {
    const text = { id: "t1", amount: 100, ref: "factuur 2045 en 20261052" };
    // Zonder factuur 2045 is 20261052 de enige verwijzing; daarmee is de proef zelf bewezen.
    expect((await world({ invoices: [inv(2, "20261052", 100)] }, [text]).run()).matched).toEqual(["20261052"]);
    await nothing({ invoices: [inv(1, "2045", 80, 80), inv(2, "20261052", 100)] }, text);
    await nothing({ invoices: [inv(2, "20261052", 100)], fin_invoices: [book(9, "2045")] }, text);
  });
  it("een overgenomen factuur krijgt zelf nooit een ontvangst; de boekhoudkopie van een eigen factuur maakt geen dubbel", async () => {
    await nothing({ fin_invoices: [book(9, "20251001")] }, { id: "t1", amount: 100, ref: "factuur 20251001" });
    const w = world({ invoices: [inv(1, "20261030", 240.23)], fin_invoices: [book(9, "20261030", { source_ref: `wb-${id(1)}` }), book(10, "20261030")] }, [{ id: "t1", amount: 240.23, ref: "002026103058" }]);
    expect((await w.run()).matched).toEqual(["20261030"]);
  });
  it("een tweede ontvangst met dezelfde referentie in dezelfde controle koppelt niet, ook niet aan een ander genoemd nummer", async () => {
    const w = world({ invoices: [inv(1, "20261030", 240.23), inv(2, "20261052", 240.23)] }, [{ id: "t1", amount: 240.23, ref: "002026103058" }, { id: "t2", amount: 240.23, ref: "002026103058" }, { id: "t3", amount: 240.23, ref: "20261030 20261052" }]);
    expect((await w.run()).matched).toEqual(["20261030"]); expect(w.booked()).toEqual([[id(1), "a1:t1"]]);
  });
  it("verwijst een ontvangst naar een betaalde verkoopfactuur, dan is ze geen terugbetaling van een leverancier", async () => {
    const cn = { id: "p1", invoice_number: "20261030", payment_ref: null, total: -50, kind: "creditnota", status: "goedgekeurd", bank_paid_base: 0 }, tx = { id: "t1", amount: 50, ref: "20261030" };
    expect((await world({ purchase_invoices: [cn] }, [tx]).run()).purchaseMatched).toEqual(["20261030"]);
    await nothing({ purchase_invoices: [cn], invoices: [inv(1, "20261030", 80, 80)] }, tx);
  });
});

describe("meer dan duizend rijen", () => {
  const many = (n: number, f: (i: number) => Row) => Array.from({ length: n }, (_, i) => f(i));
  it.each([1000, 300])("leest alles, ook als de server %i rijen per keer geeft", async (cap) => {
    const paid = many(2300, (i) => inv(i, String(20230000 + i), 10, 10));
    const books = many(1500, (i) => book(i, String(20210000 + i)));
    const late = { id: "t1", amount: 99, ref: "20239999 20211499" };
    const target = world({ invoices: [...paid, inv(9000, "20239999", 99)], fin_invoices: books.slice(0, 1400) }, [late], { cap });
    expect((await target.run()).matched).toEqual(["20239999"]);
    const conflict = world({ invoices: [...paid, inv(9000, "20239999", 99)], fin_invoices: books }, [late], { cap });
    await conflict.run(); expect(conflict.rpc).not.toHaveBeenCalled();
  });
  it("een gebruikte of ter controle klaargezette ontvangst voorbij rij 1.000 blijft uitgesloten", async () => {
    const invoices = [inv(1, "20261030", 240.23)], tx = [{ id: "zz", amount: 240.23, ref: "002026103058" }];
    const used = many(1400, (i) => ({ transaction_key: `a1:k${String(i).padStart(5, "0")}` }));
    const held = many(1400, (i) => ({ id: id(i), dedupe_key: `ponto:a1:k${i}`, review_only: true }));
    expect((await world({ invoices, ponto_reconciliations: used, fin_bank_tx: held }, tx).run()).matched).toEqual(["20261030"]);
    for (const extra of [{ ponto_reconciliations: [...used, { transaction_key: "a1:zz" }] }, { fin_bank_tx: [...held, { id: "zzz", dedupe_key: "ponto:a1:zz", review_only: true }] }]) {
      const w = world({ invoices, ...extra }, tx); expect((await w.run()).matched).toEqual([]); expect(w.rpc).not.toHaveBeenCalled();
    }
  });
  it("een open aankoop voorbij rij 1.000 wordt gevonden", async () => {
    const p = (i: number) => ({ id: id(i), invoice_number: `LEV-${i}`, payment_ref: null, total: 50, kind: "factuur", status: "goedgekeurd", bank_paid_base: 0 });
    expect((await world({ purchase_invoices: many(1200, p) }, [{ id: "t1", amount: -50, ref: "LEV-1199" }]).run()).purchaseMatched).toEqual(["LEV-1199"]);
  });
});

describe("bedrijven en twijfel", () => {
  it("een ander bedrijf levert geen factuur, geen tegenspraak en geen uitsluiting", async () => {
    const other = { invoices: [inv(1, "20261030", 240.23), inv(2, "20261030", 240.23, 240.23, { tenant_id: B })], fin_bank_tx: [{ id: "r", tenant_id: B, dedupe_key: "ponto:a1:t1", review_only: true }] };
    const w = world(other, [{ id: "t1", amount: 240.23, ref: "002026103058" }]);
    expect((await w.run(A)).matched).toEqual(["20261030"]); expect(w.booked()).toEqual([[id(1), "a1:t1"]]);
    const b = world({ invoices: [inv(1, "20261030", 240.23)] }, [{ id: "t1", amount: 240.23, ref: "002026103058" }]);
    expect((await b.run(B)).matched).toEqual([]); expect(b.rpc).not.toHaveBeenCalled(); expect(b.updates).toEqual([["settings", B]]);
  });
  it("onbekend bedrijf, instellingen van een ander bedrijf of een leesfout: er gebeurt niets", async () => {
    const tx = [{ id: "t1", amount: 240.23, ref: "002026103058" }], invoices = [inv(1, "20261030", 240.23)];
    const none = world({ invoices, settings: [{ id: 2, tenant_id: B, ponto_client_ciphertext: "x" }] }, tx);
    await expect(none.run(A)).rejects.toThrow(/Bedrijf onbekend/); await expect(syncPontoPayments(none.raw, "")).rejects.toThrow(/Bedrijf onbekend/);
    expect(none.http).not.toHaveBeenCalled();
    for (const fail of ["invoices", "fin_invoices", "purchase_invoices", "ponto_reconciliations", "fin_bank_tx"]) {
      const w = world({ invoices }, tx, { fail }); await expect(w.run(), fail).rejects.toThrow("leesfout"); expect(w.rpc).not.toHaveBeenCalled(); expect(w.updates).toEqual([]);
    }
  });
  it("weigert de database op het laatste moment, dan meldt de controle geen koppeling", async () => {
    const w = world({ invoices: [inv(1, "20261030", 240.23)] }, [{ id: "t1", amount: 240.23, ref: "002026103058" }], { rpc: false });
    expect((await w.run()).matched).toEqual([]);
  });
});
