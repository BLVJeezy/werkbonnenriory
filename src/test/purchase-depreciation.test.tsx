import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeprDraft } from "@/lib/purchase-depreciation";

// Fictional data only: every database read is answered from this in-memory table set.
const db = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, rpc: [] as { fn: string; args: any }[] }));
vi.mock("@/integrations/supabase/client", () => {
  const query = (table: string) => {
    const filters: ((r: any) => boolean)[] = [];
    const q: any = {
      select: () => q,
      eq: (k: string, v: any) => { filters.push((r) => r[k] === v); return q; },
      like: (k: string, v: string) => { filters.push((r) => String(r[k]).startsWith(v.replace("%", ""))); return q; },
      limit: () => q,
      maybeSingle: () => Promise.resolve({ data: (db.tables[table] ?? []).filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
      then: (ok: any, fail: any) => Promise.resolve({ data: (db.tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }).then(ok, fail),
    };
    return q;
  };
  return { supabase: { from: query, rpc: (fn: string, args: any) => { db.rpc.push({ fn, args }); return Promise.resolve({ data: "x", error: null }); } } };
});

import { PurchaseDepreciation, type LinkedPlan } from "@/components/PurchaseDepreciation";

const accounts = [{ number: "240020", name: "Kantoormaterieel" }, { number: "240029", name: "Afschr. kantoormaterieel" }, { number: "630235", name: "Afschr. kantoormaterieel" }, { number: "612400", name: "Klein materiaal" }];
const plan: LinkedPlan = { id: "inv-1", name: "Testkast", company_id: "c1", purchase_line_index: 0, capitalizable_amount: 1096, purchase_amount: 1096, start_date: "2026-09-10", useful_life_months: 36, residual_value: 0, opening_accumulated: 0, opening_cutoff: null, is_land: false, disposal_date: null };

function Harness({ lines, plans = [] }: { lines: { description: string; amount: number; account: string | null }[]; plans?: LinkedPlan[] }) {
  const [drafts, setDrafts] = useState<Record<number, DeprDraft>>({});
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <PurchaseDepreciation purchaseId="p1" lines={lines} fallbackName="Testleverancier 1" invoiceDate="2026-09-10" locked={false} plans={plans} drafts={drafts} onDrafts={setDrafts} accounts={accounts} onChanged={() => {}} />
    <output data-testid="drafts">{JSON.stringify(drafts)}</output>
  </QueryClientProvider>;
}

beforeEach(() => { db.tables = { companies: [{ id: "c1", name: "Riory BV" }], fin_journal_entries: [] }; db.rpc = []; vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-30T12:00:00Z")); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("afschrijving in de factuurcontrole (fictieve data)", () => {
  it("biedt de keuze enkel aan op een lijn met 240020 en staat standaard uit", () => {
    render(<Harness lines={[{ description: "Bureaustoel", amount: 1096, account: "240020" }, { description: "Dure machine", amount: 9000, account: "612400" }]} />);
    expect(screen.getAllByRole("checkbox", { name: /Afschrijving automatisch regelen/ })).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: /Afschrijving automatisch regelen/ })).not.toBeChecked();
    expect(screen.queryByText(/Dure machine/)).toBeNull();
  });

  it("stelt 36 maanden, restwaarde 0 en de factuurdatum voor, toont 630235 debet / 240029 credit en meldt eerlijk dat er nog niets geboekt wordt", async () => {
    render(<Harness lines={[{ description: "Bureaustoel", amount: 1096, account: "240020" }]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Afschrijving automatisch regelen/ }));
    expect(screen.getByLabelText("Levensduur (maanden)")).toHaveValue(36);
    expect(screen.getByLabelText("Restwaarde €")).toHaveValue("0");
    expect(screen.getByLabelText("Datum van ingebruikname")).toHaveValue("2026-09-10");
    expect(screen.getByRole("checkbox", { name: /In gebruik genomen op 10\/09\/2026 \(factuurdatum\)/ })).not.toBeChecked();
    expect(screen.getByText(/afschrijvingskost,/).textContent).toContain("630235");
    expect(screen.getByText(/cumulatieve afschrijving,/).textContent).toContain("240029");
    expect(screen.getByText(/de aankoop zelf/).textContent).toContain("240020");
    expect(screen.getByText(/82 dagen/)).toBeInTheDocument();
    expect(screen.getByText(/De aankoop zelf staat nog niet in het aankoopdagboek op 240020/)).toBeInTheDocument();
    expect(screen.getByText(/Nog niet geboekt: 09\/2026 .* 10\/2026/)).toBeInTheDocument();
    expect(screen.queryByText(/Wordt bij Opslaan geboekt/)).toBeNull();
    expect(db.rpc).toEqual([]);
  });

  it("toont de te boeken verstreken maanden pas wanneer de aankoop in het aankoopdagboek op 240020 staat", async () => {
    db.tables["fin_journal_entries"] = [{ id: "e1", journal: "aankoop", source: "factuur", source_ref: "p1", company_id: "c1", fin_journal_lines: [{ account: "240020", debit: 1096 }, { account: "440000", debit: 0 }] }];
    render(<Harness lines={[{ description: "Bureaustoel", amount: 1096, account: "240020" }]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Afschrijving automatisch regelen/ }));
    await waitFor(() => expect(screen.getByText(/Wordt bij Opslaan geboekt \(630235 debet \/ 240029 credit\): 09\/2026 .* 10\/2026/)).toBeInTheDocument());
    expect(screen.getByText(/Lopende maand 11\/2026/)).toBeInTheDocument();
  });

  it("een gewijzigde ingebruiknamedatum moet opnieuw bevestigd worden", () => {
    render(<Harness lines={[{ description: "Bureaustoel", amount: 1096, account: "240020" }]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Afschrijving automatisch regelen/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /In gebruik genomen op/ }));
    expect(JSON.parse(screen.getByTestId("drafts").textContent ?? "{}")[0].confirmed).toBe(true);
    fireEvent.change(screen.getByLabelText("Datum van ingebruikname"), { target: { value: "2026-10-01" } });
    expect(JSON.parse(screen.getByTestId("drafts").textContent ?? "{}")[0]).toMatchObject({ start: "2026-10-01", confirmed: false });
  });

  it("herkent een bestaand gekoppeld plan, ook als de lijn nog fout op 240029 staat of al hersteld is naar 240020", async () => {
    const { rerender } = render(<Harness plans={[plan]} lines={[{ description: "Testkast", amount: 1096, account: "240029" }]} />);
    expect(screen.getByText(/afschrijvingsplan al gekoppeld — er wordt geen nieuw plan gemaakt/)).toBeInTheDocument();
    expect(screen.getByText(/De aankoop hoort op 240020/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Afschrijving automatisch regelen/ })).toBeNull();
    rerender(<Harness plans={[plan]} lines={[{ description: "Testkast", amount: 1096, account: "240020" }]} />);
    expect(screen.getByText(/afschrijvingsplan al gekoppeld/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Afschrijving automatisch regelen/ })).toBeNull();
    await waitFor(() => expect(screen.getByText(/De aankoop zelf staat nog niet in het aankoopdagboek/)).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: "Verstreken maanden boeken" })).toBeNull();
    expect(db.rpc).toEqual([]);
  });

  it("waarschuwt bij een lijn op 240029 zonder plan en biedt daar niets aan", () => {
    render(<Harness lines={[{ description: "Kast", amount: 500, account: "240029" }]} />);
    expect(screen.getByText(/Zet de lijn op 240020/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it.each([
    ["230000", "630220", "230009", "Fictieve hogedrukreiniger"],
    ["241000", "630240", "241009", "Fictieve bestelwagen"],
  ])("lijn op %s: %s debet / %s credit, geen voorgestelde levensduur en pas een schema na eigen invoer", (asset, cost, accumulated, name) => {
    render(<Harness lines={[{ description: name, amount: 6000, account: asset }]} />);
    fireEvent.click(screen.getByRole("checkbox", { name: /Afschrijving automatisch regelen/ }));
    expect(screen.getByLabelText("Levensduur (maanden)")).toHaveValue(null);
    expect(screen.getByText(/stelt de app geen levensduur voor/)).toBeInTheDocument();
    expect(screen.getByText(/Nog aan te vullen: vul zelf de levensduur in maanden in/)).toBeInTheDocument();
    expect(screen.queryByText(/per kalenderdag/)).toBeNull();
    expect(screen.getByText(/afschrijvingskost,/).textContent).toContain(cost);
    expect(screen.getByText(/cumulatieve afschrijving,/).textContent).toContain(accumulated);
    expect(screen.getByText(/de aankoop zelf/).textContent).toContain(asset);
    expect(screen.getByRole("checkbox", { name: /In gebruik genomen op 10\/09\/2026/ })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText("Levensduur (maanden)"), { target: { value: "60" } });
    expect(screen.getByText(/per kalenderdag vanaf 10\/09\/2026/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`De aankoop zelf staat nog niet in het aankoopdagboek op ${asset}`))).toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId("drafts").textContent ?? "{}")[0]).toMatchObject({ on: true, life: "60", confirmed: false });
  });

  it("biedt niets aan op waarborg 288000 of een andere rekening, en waarschuwt op 230009 en 241009", () => {
    render(<Harness lines={[{ description: "Waarborg", amount: 9000, account: "288000" }, { description: "Machine", amount: 500, account: "230009" }, { description: "Wagen", amount: 500, account: "241009" }, { description: "Iets", amount: 5, account: "230001" }]} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/Waarborg/)).toBeNull();
    expect(screen.getByText(/Zet de lijn op 230000/)).toBeInTheDocument();
    expect(screen.getByText(/Zet de lijn op 241000/)).toBeInTheDocument();
  });
});
