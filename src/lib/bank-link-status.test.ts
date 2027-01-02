import { describe, it, expect } from "vitest";
import { bankLinkLabel, bankLinkState, bookedRest, overpaymentPlan, paidLinkPlan, type BankLinkStatus } from "./bank-link-status";

const st = (o: Partial<BankLinkStatus>): BankLinkStatus => ({ invoice_id: "f", local_invoice_id: "l", total: 0, credited: 0, customer_paid: 0, bank_linked: 0, bank_rest: 0, bank_over: 0, cent_diff: 0, uncertain: false, historic: false, wb_paid: null, wb_method: null, wb_paid_at: null, payment_diff: 0, cash_paid: 0, cash_rest: 0, card_paid: 0, card_dates: [], wb_numbers: null, ...o });
const deelsGekoppeld = { status: st({ total: 431.84, customer_paid: 431.84, bank_linked: 247.72, bank_rest: 184.12, wb_paid: 184.12, wb_method: "Bancontact", wb_paid_at: "2026-12-10T14:00:00Z" }) };

describe("betaald door klant versus bank afgeletterd", () => {
  it("betaald 431,84 met 247,72 bank gekoppeld: bank nog af te letteren 184,12", () => {
    expect(bankLinkState(deelsGekoppeld.status)).toBe("bank_open");
    expect(bankLinkLabel(deelsGekoppeld.status)).toMatch(/Bank nog af te letteren.*184,12/);
  });
  it("na de koppeling: bank afgeletterd, één cent verschil krijgt een label", () => {
    expect(bankLinkLabel(st({ customer_paid: 431.84, bank_linked: 431.84 }))).toBe("Bank afgeletterd");
    expect(bankLinkLabel(st({ customer_paid: 100, bank_linked: 99.99, cent_diff: 0.01 }))).toBe("Bank afgeletterd · 1 cent afwijking");
  });
  it("teveel, niet eenduidig en historisch worden gemeld, nooit als afgeletterd getoond", () => {
    expect(bankLinkState(st({ customer_paid: 100, bank_linked: 120, bank_over: 20 }))).toBe("bank_teveel");
    expect(bankLinkState(st({ customer_paid: 100, uncertain: true }))).toBe("niet_eenduidig");
    expect(bankLinkState(st({ customer_paid: 100, historic: true }))).toBe("historisch");
  });
});

describe("geen stille tolerantie en nooit een nieuw verschil", () => {
  it("371,46 tegenover 371,66: alleen een exact al geboekt verschil, anders blijft 0,20 open", () => {
    expect(paidLinkPlan(371.66, 371.46)).toEqual({ difference: 0.2, options: ["deel"], linkAmount: 371.46 });
    expect(paidLinkPlan(371.66, 371.46, { booked: [0.2] }).options).toEqual(["bestaand", "open"]);
    expect(paidLinkPlan(371.66, 371.46, { booked: [0.19, 0.21] }).options).toEqual(["deel"]);
    expect(paidLinkPlan(371.66, 371.46, { booked: [0.2], partlyUsed: true }).options).toEqual(["deel"]);
  });
  it("exact, te veel en bewezen commissie", () => {
    expect(paidLinkPlan(184.12, 184.12)).toEqual({ difference: 0, options: ["exact"], linkAmount: 184.12 });
    expect(paidLinkPlan(50, 50.3, { booked: [0.3] })).toEqual({ difference: -0.3, options: ["deel"], linkAmount: 50 });
    expect(paidLinkPlan(174.9, 174.75, { gross: 174.9 })).toEqual({ difference: 0, options: ["commissie"], linkAmount: 174.9 });
    expect(paidLinkPlan(175, 174.75, { gross: 174.9 }).options).toEqual([]);
  });
  it("rest na een echte ontvangst alleen koppelbaar aan een exact geboekt verschil", () => {
    const s = st({ total: 371.66, customer_paid: 371.66, bank_linked: 371.46, bank_rest: 0.2 });
    expect(bookedRest(s, [0.2])).toBe(0.2); expect(bookedRest(s, [])).toBe(0); expect(bookedRest({ ...s, bank_linked: 0 }, [0.2])).toBe(0);
  });
  it("cash staat apart en een geboekt verschil staat in het label", () => {
    expect(bankLinkLabel(st({ customer_paid: 80, cash_paid: 80, cash_rest: 80 }))).toMatch(/Cash ontvangen.*80,00.*geen bankontvangst verwacht/);
    expect(bankLinkLabel(st({ customer_paid: 371.66, bank_linked: 371.46, payment_diff: 0.2 }))).toMatch(/Bank afgeletterd · betalingsverschil.*0,20/);
  });
});

describe("meer op de kaart dan de factuur: 199,34 tegenover bruto 432,54 en netto 432,39", () => {
  const s = st({ total: 199.34, customer_paid: 199.34, bank_rest: 199.34, card_paid: 432.54, wb_method: "Bancontact" });
  it("233,20 apart en 0,15 commissie, bewezen alleen door het bruto in de mededeling", () => {
    expect(overpaymentPlan(s, 432.39)).toEqual({ gross: 432.54, fee: 0.15, excess: 233.2, feeProven: false });
    expect(overpaymentPlan(s, 432.39, 432.54)).toMatchObject({ excess: 233.2, feeProven: true });
  });
  it("geen plan bij ander bruto, cash of een gewone betaling", () => {
    expect(overpaymentPlan(s, 432.39, 500)).toBeNull(); expect(overpaymentPlan({ ...s, cash_paid: 50 }, 432.39)).toBeNull();
    expect(overpaymentPlan(st({ bank_rest: 184.12, card_paid: 184.12, wb_method: "Bancontact" }), 184.12)).toBeNull();
  });
});
