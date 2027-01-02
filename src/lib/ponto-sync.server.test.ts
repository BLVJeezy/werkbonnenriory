import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./connectionKeyCrypto.server", () => ({ decryptConnectionKey: () => "id\ngeheim" }));
vi.mock("./ponto-store", () => ({ storePontoTransactions: vi.fn(async () => undefined) }));
vi.mock("@/lib/tenant-settings", () => ({ ownSettings: (q: unknown) => q }));
import { syncPontoPayments } from "./ponto-sync.server";

/** Verzonnen bank en database: één open factuur en één ontvangst met haar juiste betalingsreferentie. */
function fake(manual: string[]) {
  const rpc = vi.fn(async () => ({ data: true, error: null }));
  const tables: Record<string, unknown> = {
    settings: { ponto_client_ciphertext: "x" }, invoices: [{ id: "f1", number: "20261030", total: 240.23, paid_amount: 0 }],
    purchase_invoices: [], ponto_reconciliations: [], fin_bank_tx: manual.map((k) => ({ dedupe_key: `ponto:${k}` })),
  };
  const from = (t: string) => {
    const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: tables[t], error: null }).then(ok) };
    for (const m of ["select", "update", "eq", "neq", "in", "is", "like", "order", "limit", "single"]) q[m] = () => q;
    return q;
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes("oauth2") ? { access_token: "t" }
      : url.includes("/transactions") ? { data: [{ id: "t1", attributes: { amount: 240.23, remittanceInformation: "002026103058", executionDate: "2027-01-01", counterpartName: "Jan Karelsen" } }] }
      : { data: [{ id: "a1" }] },
  })));
  return { rpc, from };
}
afterEach(() => vi.unstubAllGlobals());

describe("uurlijkse Ponto-controle", () => {
  it("lettert een ontvangst met de juiste referentie af", async () => {
    const db = fake([]);
    expect((await syncPontoPayments(db)).matched).toEqual(["20261030"]);
    expect(db.rpc).toHaveBeenCalledTimes(1);
  });
  it("blijft van een ter controle klaargezette ontvangst af", async () => {
    const db = fake(["a1:t1"]);
    expect((await syncPontoPayments(db)).matched).toEqual([]);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});
