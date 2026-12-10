import { describe, expect, it } from "vitest";
import { trialCsv, validateTrial, type TrialRows } from "@/lib/tenant-trial-import";

function source(): TrialRows {
  return { tenant: [{ id: "source", name: "Zinspiratie", contact_email: "info@example.test" }], customers: [{ customer_number: "003086", tenant_id: "source" }], products: [{ id: "calendar", price: "24.95", tenant_id: "source" }], suppliers: [{}], settings: [{}], company_profile: [{}], stock_moves: [{ product_id: "calendar", delta: "77" }, { product_id: "calendar", delta: "-2" }] };
}
describe("Zinspiratie-proefexport", () => {
  it("behoudt klantnummer 003086 met de voorloopnullen", () => {
    expect(trialCsv('customer_number,name\n003086,"Riory, bv"\n')[0]).toEqual({ customer_number: "003086", name: "Riory, bv" });
  });
  it("behoudt beide voorraadmutaties en saldo 75 zonder nieuwe voorraad te verzinnen", () => {
    const trial = validateTrial(source());
    expect(trial.rows['stock_moves']).toHaveLength(2);
    expect(trial.rows['stock_moves']?.reduce((n, r) => n + Number(r['delta']), 0)).toBe(75);
  });
  it("weigert gegevens van een ander bedrijf", () => {
    const rows = source(); rows['suppliers'] = [{ tenant_id: "other" }];
    expect(() => validateTrial(rows)).toThrow("meer dan één bedrijf");
  });
  it("weigert niet-ondersteunde facturen in plaats van ze stilzwijgend weg te laten", () => {
    const rows = source(); rows['invoices'] = [{ id: "invoice" }];
    expect(() => validateTrial(rows)).toThrow("geen gegevens in invoices");
  });
  it("weigert voorraad die naar een vreemd product verwijst", () => {
    const rows = source(); rows['stock_moves'] = [{ product_id: "other", delta: "75" }];
    expect(() => validateTrial(rows)).toThrow("Voorraad verwijst niet");
  });
});