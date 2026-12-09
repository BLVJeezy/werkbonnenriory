import { describe, expect, it } from "vitest";
import { canUndoUnpaidInvoice } from "@/lib/undo-eligibility";

describe("factuur zonder gekoppelde betaling ongedaan maken", () => {
  const inv = { id: "a", review_status: "goedgekeurd", status: "open", paid_amount: 0 };
  it("kan als er niets op betaald of gekoppeld is", () => {
    expect(canUndoUnpaidInvoice(inv, [])).toBe(true);
    expect(canUndoUnpaidInvoice(inv, [{ invoice_id: "b" }])).toBe(true);
  });
  it("kan niet bij een (deel)betaling of verrekening", () => {
    expect(canUndoUnpaidInvoice({ ...inv, paid_amount: 25 }, [])).toBe(false);
    expect(canUndoUnpaidInvoice({ ...inv, paid_amount: "-10.00" }, [])).toBe(false);
    expect(canUndoUnpaidInvoice({ ...inv, status: "betaald" }, [])).toBe(false);
  });
  it("kan niet als een bankverrichting eraan toegewezen is", () => {
    expect(canUndoUnpaidInvoice(inv, [{ invoice_id: "a" }])).toBe(false);
  });
  it("kan niet als de factuur nog niet goedgekeurd is (er is dan niets terug te draaien)", () => {
    expect(canUndoUnpaidInvoice({ ...inv, review_status: "te_beoordelen" }, [])).toBe(false);
  });
});
