import { expect, it } from "vitest";
import { loadPortalScope } from "@/lib/customer-portal.server";

/** Fictieve facturen; de databaseclient is nagebootst, de zichtbaarheidsregel is echt. */
const rows = (over: Record<string, unknown>[]) => over.map((o, n) => ({ id: `f${n}`, status: "verzonden", sent_at: "2026-12-31T10:00:00Z", customer: { email: "klant@voorbeeldklant.be" }, ...o }));
const db = (invoices: unknown[]) => ({ from: (table: string) => {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "in", "overlaps", "eq", "ilike", "not", "is", "or", "order", "limit", "neq", "gte"]) q[m] = () => q;
  q["then"] = (ok: (r: unknown) => unknown) => Promise.resolve({ data: table === "invoices" ? invoices : table === "work_orders" ? [{ id: "w", created_at: at }] : [], error: null }).then(ok);
  return q;
} });
const at = "2026-12-31T10:00:00Z";

it("het klantportaal toont een factuur met alleen een boekhoudkopie niet; echt uitgereikte wel", async () => {
  const scope = await loadPortalScope(db(rows([
    { okioki_sent_at: at }, { okioki_sent_at: at, status: "fout" }, { okioki_sent_at: at, pdf_sent_at: at }, { okioki_sent_at: at, issue_review: "uitgereikt" }, { peppol_sent_at: at }, {},
  ])), "klant@voorbeeldklant.be", ["k"]);
  expect(scope.invoices.map((i: { id: string }) => i.id).sort()).toEqual(["f2", "f3", "f4", "f5"]);
});
