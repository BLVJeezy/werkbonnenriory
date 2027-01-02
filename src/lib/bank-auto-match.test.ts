import { describe, expect, it } from "vitest";
import { matchBankTx, type MatchDoc, type MatchTx } from "./bank-auto-match";
import type { BankLinkStatus } from "./bank-link-status";
import { cardGross } from "./card-gross";
import { matchInvoice } from "./ponto-match";
import { matchPurchasePayment } from "./purchase-payment";
import { learnedAccount } from "./bank-learned-account";
import { partialInvoiceCandidates } from "./bank-partial";
import { matchWachtrekeningLines } from "./wachtrekening-match";

// Bedragen en vormen zoals in de praktijk; alle namen zijn verzonnen.
const st = (o: Partial<BankLinkStatus>): BankLinkStatus => ({ invoice_id: "f", local_invoice_id: "l", total: 0, credited: 0, customer_paid: 0, bank_linked: 0, bank_rest: 0, bank_over: 0, cent_diff: 0, uncertain: false, historic: false, wb_paid: null, wb_method: "Bancontact", wb_paid_at: null, payment_diff: 0, cash_paid: 0, cash_rest: 0, card_paid: 0, card_dates: [], wb_numbers: null, ...o });
const card = (number: string, total: number, day: string, o: Partial<BankLinkStatus> = {}, counterparty = `Klant ${number}`): MatchDoc => {
  const link = st({ total, customer_paid: total, bank_rest: total, card_paid: total, card_dates: [day], ...o });
  return { id: number, number, counterparty, direction: "verkoop", doc_type: "factuur", paid: true, rest: link.bank_rest, link };
};
const open = (number: string, rest: number, counterparty: string, o: Partial<MatchDoc> = {}): MatchDoc => ({ id: number, number, counterparty, direction: "verkoop", doc_type: "factuur", paid: false, rest, ...o });
const ccv = (id: string, amount: number, day: string, o: Partial<MatchTx> = {}): MatchTx => ({ id, tx_date: "2026-12-31", amount, counterparty: "STICHTING BEHEERDERDENGELDEN CCV", description: `AFREK. BANCONTACT TRANSACTIE DAT. ${day.replaceAll("-", "")} MREF. Fictief · BE52001907467109`, ...o });
const euro = (id: string, net: number, day: string, text: string): MatchTx => { const description = `VISA-UID: 160375 01 DD. 2026-dec-${day}                  ${text}`; return { id, tx_date: "2026-12-31", amount: net, gross: cardGross(description, net), counterparty: "EUROPABANK N.V.", description }; };
const ids = (m: { docs: { id: string }[] }) => m.docs.map((d) => d.id);

describe("zelfde bedrag, andere klant: de verwijzing wint altijd van het bedrag", () => {
  const jan = open("20261030", 240.23, "Jan Karelsen"), peter = card("20261052", 240.23, "2026-12-18", {}, "Peter De Boer");
  const bank: MatchTx = { id: "jan", tx_date: "2027-01-01", amount: 240.23, counterparty: "KARELSEN-BOS JAN + MIA", description: "002026103058 · BE52001907467109" };
  const kaart = ccv("kaart", 240.23, "2026-12-18");
  it("overschrijving met referentie naar Jan, kaart naar Peter; volgorde van de lijst maakt niet uit", () => {
    for (const docs of [[jan, peter], [peter, jan]]) {
      expect(matchBankTx(bank, docs, [bank, kaart])).toMatchObject({ verdict: "auto", basis: "referentie", amounts: [240.23], docs: [{ id: "20261030" }] });
      expect(matchBankTx(kaart, docs, [bank, kaart])).toMatchObject({ verdict: "auto", basis: "werkbon", docs: [{ id: "20261052" }] });
    }
  });
  it("is Jan al afgeletterd of de referentie onbekend, dan krijgt Peter de ontvangst nog steeds niet", () => {
    expect(matchBankTx(bank, [{ ...jan, rest: 0 }, peter])).toMatchObject({ verdict: "nakijken", docs: [] });
    expect(matchBankTx(bank, [peter])).toMatchObject({ verdict: "nakijken", docs: [] });
  });
  it("een ander bedrag bij de juiste referentie is een deelbetaling of teveel, nooit automatisch", () => {
    expect(matchBankTx({ ...bank, amount: 100 }, [jan, peter])).toMatchObject({ verdict: "voorstel", amounts: [100] });
    expect(matchBankTx({ ...bank, amount: 300 }, [jan, peter])).toMatchObject({ verdict: "voorstel", amounts: [240.23] });
    expect(matchBankTx(bank, [jan], [bank, { ...bank, id: "dubbel" }]).verdict).toBe("voorstel");
  });
});

describe("kaartuitbetaling: terminaldag en bedrag van één werkbon", () => {
  const wb = card("20261081", 246.49, "2026-12-23");
  it("sluitend bewijs; een ter controle klaargezette ontvangst wordt nooit vanzelf geboekt", () => {
    expect(matchBankTx(ccv("a", 246.49, "2026-12-23"), [wb])).toMatchObject({ verdict: "auto", amounts: [246.49] });
    expect(matchBankTx(ccv("a", 246.49, "2026-12-23", { review_only: true }), [wb])).toMatchObject({ verdict: "voorstel", docs: [{ id: "20261081" }] });
    expect(matchBankTx(ccv("a", 246.49, "2026-12-23", { allocated_amount: 1 }), [wb]).verdict).toBe("voorstel");
  });
  it("verkeerd bedrag, andere dag, geen dag, cash of al gekoppeld: geen voorstel", () => {
    expect(matchBankTx(ccv("a", 246.48, "2026-12-23"), [wb])).toMatchObject({ verdict: "nakijken", docs: [] });
    expect(matchBankTx(ccv("a", 246.49, "2026-12-24"), [wb])).toMatchObject({ verdict: "nakijken", docs: [], label: expect.stringMatching(/andere dag/) });
    expect(matchBankTx({ ...ccv("a", 246.49, "2026-12-23"), description: "CCV kaartbetalingen" }, [wb]).docs).toEqual([]);
    expect(matchBankTx(ccv("a", 246.49, "2026-12-23"), [card("x", 246.49, "2026-12-23", { card_paid: 0, cash_paid: 246.49 })]).docs).toEqual([]);
    expect(matchBankTx(ccv("a", 246.49, "2026-12-23"), [card("x", 246.49, "2026-12-23", { bank_linked: 246.49, bank_rest: 0 })]).docs).toEqual([]);
    for (const o of [{ uncertain: true }, { historic: true }]) expect(matchBankTx(ccv("a", 246.49, "2026-12-23"), [card("x", 246.49, "2026-12-23", o)]).docs).toEqual([]);
  });
  it("twee werkbonnen of twee ontvangsten met hetzelfde bedrag op dezelfde dag: kies zelf", () => {
    expect(matchBankTx(ccv("a", 246.49, "2026-12-23"), [wb, card("20261082", 246.49, "2026-12-23")])).toMatchObject({ verdict: "nakijken", docs: [], label: expect.stringMatching(/Meerdere werkbonnen/) });
    const a = ccv("a", 246.49, "2026-12-23"), b = ccv("b", 246.49, "2026-12-23");
    expect(matchBankTx(a, [wb], [a, b])).toMatchObject({ verdict: "nakijken", docs: [] });
  });
  it("nooit een open factuur, klantnaam, leverancier of aankoopcreditnota op bedrag", () => {
    const docs = [open("20261099", 375.1, "Beheerderdengelden"), open("2023/2125", 375.1, "CCV Stichting", { direction: "aankoop", doc_type: "creditnota" }), open("20261223", 375.1, "Klant")];
    expect(matchBankTx(ccv("a", 375.1, "2026-12-23"), docs)).toMatchObject({ verdict: "nakijken", docs: [] });
  });
  it("rest 184,12 van 431,84 naast eerder 247,72: exact voorstel, door de gebruiker te bevestigen", () => {
    const m = matchBankTx(ccv("a", 184.12, "2026-12-18"), [card("20261054", 431.84, "2026-12-18", { bank_linked: 247.72, bank_rest: 184.12, card_paid: 184.12 }), card("z", 184.12, "2026-12-17")]);
    expect(m).toMatchObject({ verdict: "voorstel", basis: "werkbon", amounts: [184.12], docs: [{ id: "20261054" }] });
  });
  it("371,46 tegenover 371,66: alleen als 0,20 al voor die factuur geboekt is", () => {
    const b = card("20260980", 371.66, "2026-12-01"), t = ccv("a", 371.46, "2026-12-01"), booked = [{ entry_id: "e", amount: 0.2, description: "Betalingsverschil – factuur 20260980 – CCV" }];
    expect(matchBankTx(t, [b], [], booked)).toMatchObject({ verdict: "voorstel", basis: "verschil", amounts: [371.46] });
    expect(matchBankTx(t, [b]).docs).toEqual([]);
    expect(matchBankTx(t, [b], [], [{ ...booked[0]!, description: "Betalingsverschil – factuur 20260981" }]).docs).toEqual([]);
    expect(matchBankTx(t, [b], [], [{ ...booked[0]!, amount: 0.21 }]).docs).toEqual([]);
  });
  it("432,39 (bruto 432,54) op een factuur van 199,34: teveel apart nakijken, nooit automatisch", () => {
    const m = matchBankTx(euro("a", 432.39, "08", "BRUTO: 432,54 - COMM 0,15 OV.REF.1"), [card("20261015", 199.34, "2026-12-08", { card_paid: 432.54 })]);
    expect(m).toMatchObject({ verdict: "voorstel", basis: "teveel", amounts: [199.34] }); expect(m.label).toMatch(/233,20 meer dan de factuur/);
  });
  it("Europabank: bruto met klopende commissie, één bon of één combinatie", () => {
    const docs = [card("2043", 368.57, "2026-12-28"), card("2042", 326.86, "2026-12-28"), card("2044", 236.07, "2026-12-28"), card("2037", 415.77, "2026-12-29")];
    const two = matchBankTx(euro("a", 684.28, "28", "BRUTO: 695,43 - COMM 11,15 OV.REF.1"), docs);
    expect(two.verdict).toBe("voorstel"); expect(ids(two)).toEqual(["2043", "2042"]); expect(two.amounts).toEqual([368.57, 326.86]);
    expect(matchBankTx(euro("b", 415.62, "29", "BRUTO: 415,77 - COMM 0,15 OV.REF.2"), docs)).toMatchObject({ verdict: "auto", docs: [{ id: "2037" }], amounts: [415.77] });
    expect(matchBankTx(euro("c", 415.62, "29", "BRUTO: 415,77 - COMM 5,15 OV.REF.2"), docs)).toMatchObject({ verdict: "nakijken", docs: [] });
    expect(matchBankTx(euro("d", 300, "28", "BRUTO: 300,00 - COMM 0,00"), [card("a", 100, "2026-12-28"), card("b", 200, "2026-12-28"), card("c", 150, "2026-12-28"), card("d", 150, "2026-12-28")]).docs).toEqual([]);
  });
});

describe("overschrijvingen zonder verwijzing", () => {
  const t: MatchTx = { id: "t", tx_date: "2026-12-12", amount: 184.12, counterparty: "Fictieve Bakkerij", description: "betaling" };
  it("naam én exact bedrag; bedrag alleen nooit; al betaald of meerdere kandidaten vraagt bevestiging", () => {
    expect(matchBankTx(t, [open("20261001", 184.12, "Bakkerij Zon")]).verdict).toBe("auto");
    expect(matchBankTx(t, [open("20261001", 184.12, "Andere klant")]).docs).toEqual([]);
    expect(matchBankTx(t, [card("20261001", 184.12, "2026-12-12", {}, "Bakkerij Zon")]).verdict).toBe("voorstel");
    expect(matchBankTx(t, [open("20261001", 184.12, "Bakkerij Zon"), open("20261002", 184.12, "Andere klant")]).verdict).toBe("voorstel");
    expect(matchBankTx(t, [open("20261001", 184.12, "Bakkerij Zon"), open("20261002", 184.12, "Bakkerij Maan")]).docs).toEqual([]);
  });
  it("aankoopcreditnota alleen met naam of nummer van die leverancier, en altijd bevestigen", () => {
    const cn = open("LEV-77", 184.12, "Leverancier Blauw", { direction: "aankoop", doc_type: "creditnota" });
    expect(matchBankTx(t, [cn]).docs).toEqual([]);
    expect(matchBankTx({ ...t, counterparty: "Blauw NV" }, [cn])).toMatchObject({ verdict: "voorstel", basis: "naam" });
  });
});

describe("dezelfde regels op de andere herkenningsplaatsen", () => {
  const ponto = (amount: number, remittanceInformation: string, counterpartName = "Klant") => ({ amount, remittanceInformation, counterpartName, executionDate: "2026-12-23" });
  const inv = (number: string, total: number) => ({ id: number, number, total, paidAmount: 0 });
  it("uurlijkse controle: kort nummer in een langere reeks, kaartdatum en dubbel nummer geven niets", () => {
    expect(matchInvoice(ponto(100, "002026104553"), [inv("2045", 100)])).toBeNull();
    expect(matchInvoice(ponto(100, "000000204508"), [inv("2045", 100)])?.id).toBe("2045");
    expect(matchInvoice(ponto(100, "AFREK. BANCONTACT TRANSACTIE DAT. 20261223", "CCV"), [inv("20261223", 100)])).toBeNull();
    expect(matchInvoice(ponto(240.23, "002026103058"), [inv("20261052", 240.23), inv("20261030", 240.23)])?.id).toBe("20261030");
  });
  it("geen aankoopcreditnota, geleerde rekening of deelbetaling voor een kaartontvangst", () => {
    const row = { id: "p", invoice_number: "01", payment_ref: null, total: -50, kind: "creditnota", status: "goedgekeurd" };
    expect(matchPurchasePayment(ponto(50, "VISA-UID: 160375 01 DD. 2026-dec-08", "EUROPABANK"), [row])).toBeNull();
    const h = { counterparty: "CCV", counterparty_account: "BE31363009507555", amount: 100, accounts: ["700000"] };
    expect(learnedAccount([h, h], { ...h, description: "AFREK. BANCONTACT" })).toBeNull();
    expect(partialInvoiceCandidates({ amount: 50, counterparty: "CCV", description: "Bancontact Fictief" }, [{ id: "a", direction: "verkoop", counterparty: "Fictief", number: "20261001" }], () => 100, 50)).toEqual([]);
  });
  it("wachtrekening: inkomend bedrag koppelt niet aan een aankoopfactuur of op bedrag alleen", () => {
    const line = { id: "1", date: "2026-12-20", amount: 50, counterparty: "Bakkerij", description: "storting", reference: "" };
    const p = { id: "p", invoice_number: "A-1", supplier_name: "Bakkerij", invoice_date: "2026-12-20", total: 50, status: "goedgekeurd", payment_ref: null, kind: "factuur" };
    const s = { id: "s", number: "20261001", customer_name: "Ander", issue_date: "2026-12-20", total: 50, paid_amount: 0, status: "verzonden", kind: "factuur" };
    expect(matchWachtrekeningLines([line], [], [p], [s])[0]?.document).toBeNull();
    expect(matchWachtrekeningLines([line], [], [{ ...p, kind: "creditnota" }], [s])[0]?.document?.id).toBe("p");
  });
});
