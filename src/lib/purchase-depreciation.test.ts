import { describe, expect, it } from "vitest";
import { depreciationSchedule } from "./finance";
import {
  arrangePurchaseDepreciation, defaultDepreciationDraft, depreciationDraftErrors, depreciationPostingPlan, depreciationPreview,
  depreciationRuleFor, parseDepreciationDraft, postElapsedDepreciation, purchaseAccountForAccumulated, type DeprStore, type LedgerState,
} from "./purchase-depreciation";

const rule = depreciationRuleFor("240020")!;
const active = new Set(["240020", "240029", "630235"]);
const ledger = (p: Partial<LedgerState> = {}): LedgerState => ({ purchaseDebits: new Set(["240020"]), bookedRefs: new Set(), closedYears: new Set(), ...p });
const draft = (o = {}) => ({ ...defaultDepreciationDraft(rule, "Bureaustoel", "2026-09-10"), on: true, confirmed: true, ...o });

/** Fictional in-memory stand-in for the database routes. */
function fakeStore(state: { ledger: LedgerState; existing?: number[] }) {
  const calls = { capitalize: [] as any[], post: [] as any[] };
  const invs = new Map<string, any>();
  const store: DeprStore = {
    async capitalize(a) {
      if (state.existing?.includes(a.lineIndex)) throw new Error("Deze lijn is al als investering geboekt");
      calls.capitalize.push(a);
      const id = `inv${calls.capitalize.length}`;
      invs.set(id, { id, name: a.name, company_id: "c1", capitalizable_amount: 1096, purchase_amount: 1096, start_date: a.start, useful_life_months: a.life, residual_value: a.residual, opening_accumulated: 0, opening_cutoff: null, is_land: false, disposal_date: null });
      return id;
    },
    async investment(id) { return invs.get(id) ?? null; },
    async ledger() { return state.ledger; },
    async post(e) {
      if (state.ledger.bookedRefs.has(e.sourceRef)) throw new Error("duplicate key");
      state.ledger.bookedRefs.add(e.sourceRef); calls.post.push(e);
    },
  };
  return { store, calls, invs };
}

describe("afschrijving bij factuurcontrole", () => {
  it("240020 is de aankoop, 630235 debet en 240029 credit; 36 maanden, restwaarde 0", () => {
    expect(rule).toMatchObject({ asset: "240020", cost: "630235", accumulated: "240029", months: 36, residual: 0 });
    expect(purchaseAccountForAccumulated("240029")).toBe("240020");
    const d = defaultDepreciationDraft(rule, "Bureaustoel", "2026-09-10");
    expect(d).toMatchObject({ on: false, start: "2026-09-10", confirmed: false, life: "36", residual: "0" });
  });

  it("geen regel uit andere rekeningen: enkel de lijnrekening 240020 telt", () => {
    expect(depreciationRuleFor("240029")).toBeNull();
    expect(depreciationRuleFor("612400")).toBeNull();
    expect(depreciationRuleFor(null)).toBeNull();
  });

  it("vraagt bevestiging van de ingebruiknamedatum", () => {
    expect(parseDepreciationDraft(draft({ confirmed: false }), 1200).errors).toEqual(["bevestig de datum van ingebruikname"]);
    expect(parseDepreciationDraft(draft(), 1200).errors).toEqual([]);
    expect(parseDepreciationDraft(draft({ residual: "1200" }), 1200).errors.length).toBe(1);
    expect(depreciationDraftErrors([{ account: "240020", amount: 1200 }], { 0: draft({ confirmed: false }) }, [])).toHaveLength(1);
    expect(depreciationDraftErrors([{ account: "240020", amount: 1200 }], { 0: draft({ confirmed: false }) }, [0])).toEqual([]);
  });

  it("pro rata per kalenderdag vanaf ingebruikname, nooit verder dan vandaag", () => {
    const p = depreciationPreview(parseDepreciationDraft(draft(), 1096).investment, "2026-09-30");
    // 10 sep 2026 – 10 sep 2029 = 1096 dagen → € 1 per dag; 10 t/m 30 sep = 21 dagen
    expect(p.totalDays).toBe(1096);
    expect(p.perDay).toBeCloseTo(1, 10);
    expect(p.daysElapsed).toBe(21);
    expect(p.elapsedAmount).toBe(21);
    expect(p.rows[0]).toMatchObject({ month: "2026-09-01", depreciation: 21 });
    expect(p.rows.at(-1)?.bookValue).toBe(0);
    expect(depreciationPreview(parseDepreciationDraft(draft(), 1096).investment, "2026-09-01").daysElapsed).toBe(0);
  });

  const rows = depreciationSchedule(parseDepreciationDraft(draft(), 1096).investment);

  it("boekt enkel volledig verstreken maanden; de lopende maand en de toekomst niet", () => {
    const plan = depreciationPostingPlan({ investmentId: "i", rows, today: "2026-11-30", rule, activeAccounts: active, ledger: ledger() });
    expect(plan.post.map((r) => r.month)).toEqual(["2026-09-01", "2026-10-01"]);
    expect(plan.post.map((r) => r.depreciation)).toEqual([21, 31]);
    expect(plan.running?.month).toBe("2026-11-01");
    expect(plan.blockers).toEqual([]);
  });

  it("boekt niets zolang de aankoop niet in het aankoopdagboek op 240020 staat, en zegt dat", () => {
    const plan = depreciationPostingPlan({ investmentId: "i", rows, today: "2026-11-30", rule, activeAccounts: active, ledger: ledger({ purchaseDebits: new Set(["612400"]) }) });
    expect(plan.post).toEqual([]);
    expect(plan.waiting.map((r) => r.month)).toEqual(["2026-09-01", "2026-10-01"]);
    expect(plan.blockers[0]).toContain("240020");
  });

  it("boekt niets wanneer 630235 of 240029 niet actief is", () => {
    const plan = depreciationPostingPlan({ investmentId: "i", rows, today: "2026-11-30", rule, activeAccounts: new Set(["240020", "630235"]), ledger: ledger() });
    expect(plan.post).toEqual([]);
    expect(plan.blockers[0]).toContain("240029");
  });

  it("geboekte maanden niet opnieuw; vorige en afgesloten jaren worden niet herboekt", () => {
    const plan = depreciationPostingPlan({ investmentId: "i", rows, today: "2027-03-15", rule, activeAccounts: active, ledger: ledger({ bookedRefs: new Set(["i:2027-01-01"]) }) });
    expect(plan.historic.map((r) => r.month)).toEqual(["2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(plan.booked.map((r) => r.month)).toEqual(["2027-01-01"]);
    expect(plan.post.map((r) => r.month)).toEqual(["2027-02-01"]);
    const closed = depreciationPostingPlan({ investmentId: "i", rows, today: "2027-03-15", rule, activeAccounts: active, ledger: ledger({ closedYears: new Set(["2027"]) }) });
    expect(closed.post).toEqual([]);
  });

  it("controle en regelen in één keer: plan op dezelfde lijn, 630235 debet / 240029 credit", async () => {
    const f = fakeStore({ ledger: ledger() });
    const r = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: "612400", amount: 50 }, { account: "240020", amount: 1096 }], drafts: { 1: draft() }, linked: [], activeAccounts: active, today: "2026-11-30" });
    expect(f.calls.capitalize).toEqual([{ purchaseId: "p1", lineIndex: 1, assetAccount: "240020", life: 36, start: "2026-09-10", name: "Bureaustoel", residual: 0 }]);
    expect(r).toMatchObject({ created: 1, posted: 2, notes: [] });
    expect(f.calls.post.map((e) => e.sourceRef)).toEqual(["inv1:2026-09-01", "inv1:2026-10-01"]);
    expect(f.calls.post[0].lines).toEqual([{ account: "630235", debit: 21, credit: 0 }, { account: "240029", debit: 0, credit: 21 }]);
  });

  it("zonder aankoopboeking: plan staat klaar, niets geboekt en dat wordt gemeld", async () => {
    const f = fakeStore({ ledger: ledger({ purchaseDebits: new Set() }) });
    const r = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: "240020", amount: 1096 }], drafts: { 0: draft() }, linked: [], activeAccounts: active, today: "2026-11-30" });
    expect(r.created).toBe(1);
    expect(r.posted).toBe(0);
    expect(f.calls.post).toEqual([]);
    expect(r.notes[0]).toContain("nog niets geboekt");
  });

  it("een lijn met een bestaand plan wordt niet opnieuw gemaakt, ook niet na herstel van 240029 naar 240020", async () => {
    const f = fakeStore({ ledger: ledger() });
    const r = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: "240020", amount: 1096 }], drafts: { 0: draft() }, linked: [0], activeAccounts: active, today: "2026-11-30" });
    expect(r).toEqual({ created: 0, posted: 0, notes: [] });
    expect(f.calls.capitalize).toEqual([]);
  });

  it("niet aangevinkt of andere rekening: er gebeurt niets", async () => {
    const f = fakeStore({ ledger: ledger() });
    const r = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: "240020", amount: 1096 }, { account: "612400", amount: 9000 }], drafts: { 0: draft({ on: false }), 1: draft() }, linked: [], activeAccounts: active, today: "2026-11-30" });
    expect(r.created).toBe(0);
    expect(f.calls.capitalize).toEqual([]);
  });

  it("tweede keer boeken levert niets dubbel op", async () => {
    const f = fakeStore({ ledger: ledger() });
    await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: "240020", amount: 1096 }], drafts: { 0: draft() }, linked: [], activeAccounts: active, today: "2026-11-30" });
    const again = await postElapsedDepreciation(f.store, { purchaseId: "p1", investmentId: "inv1", rule, activeAccounts: active, today: "2026-11-30" });
    expect(again.posted).toBe(0);
    expect(f.calls.post).toHaveLength(2);
  });

  const CATS = [
    { asset: "230000", cost: "630220", accumulated: "230009", months: null },
    { asset: "240020", cost: "630235", accumulated: "240029", months: 36 },
    { asset: "241000", cost: "630240", accumulated: "241009", months: null },
  ] as const;

  describe.each(CATS)("categorie $asset", (c) => {
    const r = depreciationRuleFor(c.asset)!;
    const all = new Set<string>([c.asset, c.cost, c.accumulated]);

    it(`${c.asset} → ${c.cost} debet / ${c.accumulated} credit, plan op de lijn en enkel verstreken maanden`, async () => {
      expect(r).toMatchObject({ asset: c.asset, cost: c.cost, accumulated: c.accumulated, months: c.months, residual: 0 });
      const f = fakeStore({ ledger: ledger({ purchaseDebits: new Set([c.asset]) }) });
      const d = { ...defaultDepreciationDraft(r, "Fictief toestel", "2026-09-10"), on: true, confirmed: true, life: "36" };
      const out = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: c.asset, amount: 1096 }], drafts: { 0: d }, linked: [], activeAccounts: all, today: "2026-11-30" });
      expect(f.calls.capitalize).toEqual([{ purchaseId: "p1", lineIndex: 0, assetAccount: c.asset, life: 36, start: "2026-09-10", name: "Fictief toestel", residual: 0 }]);
      expect(out).toMatchObject({ created: 1, posted: 2, notes: [] });
      expect(f.calls.post.map((e) => e.sourceRef)).toEqual(["inv1:2026-09-01", "inv1:2026-10-01"]);
      for (const e of f.calls.post) expect(e.lines.map((l: any) => l.account)).toEqual([c.cost, c.accumulated]);
      expect(f.calls.post[0].lines).toEqual([{ account: c.cost, debit: 21, credit: 0 }, { account: c.accumulated, debit: 0, credit: 21 }]);
    });

    it(`een lijn op de cumulatieve rekening ${c.accumulated} krijgt geen aanbod en verwijst naar ${c.asset}`, async () => {
      expect(depreciationRuleFor(c.accumulated)).toBeNull();
      expect(depreciationRuleFor(c.cost)).toBeNull();
      expect(purchaseAccountForAccumulated(c.accumulated)).toBe(c.asset);
      expect(purchaseAccountForAccumulated(c.asset)).toBeNull();
      const f = fakeStore({ ledger: ledger() });
      const d = { ...defaultDepreciationDraft(r, "Fictief", "2026-09-10"), on: true, confirmed: true, life: "36" };
      const out = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: c.accumulated, amount: 1096 }], drafts: { 0: d }, linked: [], activeAccounts: all, today: "2026-11-30" });
      expect(out.created).toBe(0);
      expect(f.calls.capitalize).toEqual([]);
    });

    it("boekt nooit op de rekeningen van een andere categorie en niet zonder aankoopboeking op de eigen rekening", () => {
      const other = CATS.find((o) => o.asset !== c.asset)!;
      const plan = depreciationPostingPlan({ investmentId: "i", rows, today: "2026-11-30", rule: r, activeAccounts: new Set([...all, other.asset, other.cost, other.accumulated]), ledger: ledger({ purchaseDebits: new Set([other.asset]) }) });
      expect(plan.post).toEqual([]);
      expect(plan.waiting).toHaveLength(2);
      expect(plan.blockers[0]).toContain(c.asset);
    });

    it("bestaand plan en reeds geboekte maanden blijven onaangeroerd; niets dubbel, niets retroactief", async () => {
      const f = fakeStore({ ledger: ledger({ purchaseDebits: new Set([c.asset]) }) });
      const d = { ...defaultDepreciationDraft(r, "Fictief", "2026-09-10"), on: true, confirmed: true, life: "36" };
      expect(await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: c.asset, amount: 1096 }], drafts: { 0: d }, linked: [0], activeAccounts: all, today: "2026-11-30" })).toEqual({ created: 0, posted: 0, notes: [] });
      await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: c.asset, amount: 1096 }], drafts: { 0: d }, linked: [], activeAccounts: all, today: "2026-11-30" });
      expect((await postElapsedDepreciation(f.store, { purchaseId: "p1", investmentId: "inv1", rule: r, activeAccounts: all, today: "2026-11-30" })).posted).toBe(0);
      expect(f.calls.post).toHaveLength(2);
      const later = depreciationPostingPlan({ investmentId: "i", rows, today: "2027-03-15", rule: r, activeAccounts: all, ledger: ledger({ purchaseDebits: new Set([c.asset]), bookedRefs: new Set(["i:2027-01-01"]) }) });
      expect(later.historic.map((x) => x.month)).toEqual(["2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"]);
      expect(later.booked.map((x) => x.month)).toEqual(["2027-01-01"]);
      expect(later.post.map((x) => x.month)).toEqual(["2027-02-01"]);
    });
  });

  it("machines en voertuigen krijgen geen voorgestelde levensduur: zonder eigen invoer wordt niets opgeslagen", async () => {
    for (const a of ["230000", "241000"]) {
      const r = depreciationRuleFor(a)!;
      const d = { ...defaultDepreciationDraft(r, "Fictief", "2026-09-10"), on: true, confirmed: true };
      expect(d.life).toBe("");
      expect(parseDepreciationDraft(d, 5000).errors).toEqual(["vul zelf de levensduur in maanden in"]);
      expect(parseDepreciationDraft({ ...d, life: "  " }, 5000).errors).toEqual(["vul zelf de levensduur in maanden in"]);
      expect(depreciationPreview(parseDepreciationDraft(d, 5000).investment, "2026-11-30").rows).toEqual([]);
      expect(depreciationDraftErrors([{ account: a, amount: 5000 }], { 0: d }, [])).toHaveLength(1);
      const f = fakeStore({ ledger: ledger({ purchaseDebits: new Set([a]) }) });
      await expect(arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: a, amount: 5000 }], drafts: { 0: d }, linked: [], activeAccounts: active, today: "2026-11-30" })).rejects.toThrow("levensduur");
      expect(f.calls.capitalize).toEqual([]);
      expect(parseDepreciationDraft({ ...d, life: "60" }, 5000)).toMatchObject({ errors: [], life: 60 });
    }
    expect(defaultDepreciationDraft(depreciationRuleFor("240020")!, "Kast", "2026-09-10").life).toBe("36");
  });

  it("onbekende categorie: waarborg 288000 en andere rekeningen krijgen geen aanbod en geen plan", async () => {
    for (const a of ["288000", "230001", "240000", "241001", "2300000", "23", "", "612400"]) {
      expect(depreciationRuleFor(a)).toBeNull();
      expect(purchaseAccountForAccumulated(a)).toBeNull();
    }
    const f = fakeStore({ ledger: ledger() });
    const out = await arrangePurchaseDepreciation(f.store, { purchaseId: "p1", lines: [{ account: "288000", amount: 9000, description: "Waarborg" }], drafts: { 0: draft() }, linked: [], activeAccounts: active, today: "2026-11-30" });
    expect(out).toEqual({ created: 0, posted: 0, notes: [] });
    expect(f.calls.capitalize).toEqual([]);
    expect(depreciationDraftErrors([{ account: "288000", amount: 9000 }], { 0: draft({ confirmed: false }) }, [])).toEqual([]);
    expect(depreciationPostingPlan({ investmentId: "i", rows, today: "2026-11-30", rule: null, activeAccounts: active, ledger: ledger() }).post).toEqual([]);
  });
});
