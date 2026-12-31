import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ tenant: "A", hold: null as Promise<void> | null, asked: [] as string[] }));
vi.mock("@/lib/my-tenant", () => ({ myTenant: async () => { await api.hold; return { id: api.tenant, name: api.tenant, isHome: false }; } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => {
  const f: Record<string, unknown> = {}; let from = 0;
  const q: Record<string, unknown> = {};
  for (const m of ["select", "lte", "gte", "gt", "in", "is", "order", "limit"]) q[m] = () => q;
  q["eq"] = (k: string, v: unknown) => { f[k] = v; return q; }; q["range"] = (a: number) => { from = a; return q; };
  q["then"] = (ok: (r: unknown) => unknown) => {
    const t = String(f["tenant_id"]); api.asked.push(t);
    const row = { id: t, number: `FACT-${t}`, kind: "factuur", status: "verzonden", issue_date: "2027-01-02", customer: { name: `Klant ${t}` }, lines: [], net: 1, vat: 0, total: 1, paid_amount: 0, credit_for: null, service_start: "2026-12-30", service_end: "2026-12-30", service_dates: null };
    return Promise.resolve({ data: f["kind"] === "factuur" && from === 0 ? [row] : [], count: 0, error: null }).then(ok);
  };
  return q;
} } }));
import { YearCutoff } from "@/components/YearCutoff";
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("toont na een bedrijfswissel nooit het overzicht van het vorige bedrijf", async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2027-01-02T10:00:00Z"));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(<QueryClientProvider client={qc}><YearCutoff /></QueryClientProvider>);
  const details = container.querySelector("details")!; details.open = true; fireEvent(details, new Event("toggle"));
  await screen.findByText("FACT-A");
  let release!: () => void; api.hold = new Promise((r) => { release = r; }); api.tenant = "B";
  act(() => { void qc.invalidateQueries(); });
  await waitFor(() => expect(screen.queryByText("FACT-A")).toBeNull());
  act(() => release());
  await screen.findByText("FACT-B"); expect(screen.queryByText("FACT-A")).toBeNull(); expect(api.asked).not.toContain("undefined");
});
