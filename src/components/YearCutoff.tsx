import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Th, tableCls } from "@/components/SortTable";
import { euro } from "@/lib/billing";
import { myTenant } from "@/lib/my-tenant";
import { downloadCsv } from "@/lib/list-export";
import { brusselsDay, cutoffCsv, cutoffMixed, cutoffRows, defaultCutoffYear, formatDay, type CutoffInvoice } from "@/lib/service-date";

const COLUMNS = "id, number, kind, status, issue_date, customer, lines, net, vat, total, paid_amount, credit_for, service_start, service_end, service_dates";
const PAGE = 500;

/** Alle pagina's in vaste volgorde; de begrenzing van de databank mag een pagina korter maken. */
async function allRows(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>) {
  const rows: CutoffInvoice[] = [];
  for (;;) {
    const { data, error } = await page(rows.length, rows.length + PAGE - 1);
    if (error) throw error;
    if (!data?.length) return rows;
    rows.push(...(data as CutoffInvoice[]));
  }
}

async function loadCutoff(tenantId: string, year: number) {
  const first = `${year}-01-01`, last = `${year}-12-31`;
  const invoices = await allRows((from, to) => supabase.from("invoices").select(COLUMNS).eq("tenant_id", tenantId).eq("kind", "factuur").lte("service_start", last).gte("service_end", first).gt("issue_date", last).order("id").range(from, to));
  // Alleen creditnota's op facturen die echt in de lijst staan.
  const ids = cutoffRows(invoices, year).map((r) => r.id).sort();
  const credits: CutoffInvoice[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    credits.push(...await allRows((from, to) => supabase.from("invoices").select(COLUMNS).eq("tenant_id", tenantId).eq("kind", "creditnota").in("credit_for", batch).order("id").range(from, to)));
  }
  const { data: unknown, count, error } = await supabase.from("invoices").select("number", { count: "exact" }).eq("tenant_id", tenantId).eq("kind", "factuur").is("service_start", null).gt("issue_date", last).lte("issue_date", `${year + 1}-12-31`).order("number").limit(20);
  if (error) throw error;
  return { rows: cutoffRows([...invoices, ...credits], year), unknown: unknown.map((x) => x.number), unknownCount: count ?? 0 };
}

/** Leeslijst voor de jaarafgrenzing: werk van het gekozen jaar dat pas daarna gefactureerd is. Boekt en wijzigt niets. */
export function YearCutoff() {
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => defaultCutoffYear());
  const current = Number(brusselsDay().slice(0, 4));
  // Per bedrijf in de cache; zolang het bedrijf (opnieuw) bepaald wordt, tonen we geen eerdere cijfers.
  const tenant = useQuery({ queryKey: ["mijn-bedrijf"], queryFn: myTenant, staleTime: 300_000 });
  const ready = !!tenant.data && !tenant.isFetching;
  const cutoff = useQuery({ queryKey: ["facturen", "jaargrens", tenant.data?.id, year], enabled: open && ready, queryFn: () => loadCutoff(tenant.data!.id, year) });
  const data = ready ? cutoff.data : undefined;
  const error = tenant.error ?? cutoff.error, isFetching = tenant.isFetching || cutoff.isFetching;
  const refetch = () => (tenant.error ? tenant.refetch() : cutoff.refetch());
  return (
    <details className="rounded-md border px-3 py-2" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-bold">Jaargrens: werk van {year}, gefactureerd in {year + 1} of later</summary>
      <div className="space-y-3 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Uitgevoerd in</span>
          {[current - 2, current - 1, current].map((y) => <Button key={y} size="sm" variant={y === year ? "default" : "outline"} aria-pressed={y === year} onClick={() => setYear(y)}>{y}</Button>)}
          <Button size="sm" variant="outline" className="sm:ml-auto" disabled={!data?.rows.length} onClick={() => data && downloadCsv(`jaargrens-${year}-gefactureerd-vanaf-${year + 1}.csv`, cutoffCsv(data.rows, year))}>CSV voor de boekhouder</Button>
        </div>
        <p className="text-xs text-muted-foreground">Alleen werk dat al gefactureerd is, met een factuurdatum na {year}. Werkbonnen die nog te factureren zijn, staan hier niet in. Bedragen zijn die van het volledige document, niet het deel van {year}. Er wordt niets geboekt of verplaatst. De boekhouder beoordeelt het boekjaar van de opbrengst en wanneer de btw opeisbaar is.</p>
        {error && <p className="text-sm text-destructive">Overzicht laden mislukt. <button className="underline" onClick={() => void refetch()}>Opnieuw proberen</button></p>}
        {isFetching && !data && <p className="text-sm text-muted-foreground">Laden…</p>}
        {data && !data.rows.length && <p className="text-sm text-muted-foreground">Geen facturen vanaf {year + 1} met werk uit {year}.</p>}
        {data && data.rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className={tableCls}>
              <thead><tr><Th>Nr.</Th><Th>Klant</Th><Th>Prestatie</Th><Th>Factuurdatum</Th><Th right>Netto document</Th><Th right>Btw document</Th><Th right>Totaal document</Th><Th>Status</Th></tr></thead>
              <tbody>{data.rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap font-mono font-bold">{r.number}{r.creditOf && <div className="font-sans text-xs font-normal text-destructive">Creditnota op {r.creditOf}</div>}</td>
                  <td>{r.customer}</td>
                  <td className="min-w-40">{r.dates.map((d) => <div key={d}>{d}</div>)}{cutoffMixed(r, year) && <div className="text-xs font-semibold text-destructive">Ook werk {cutoffMixed(r, year)}</div>}</td>
                  <td className="whitespace-nowrap">{formatDay(r.issueDate)}</td>
                  <td className="whitespace-nowrap text-right font-mono">{euro(r.net)}</td><td className="whitespace-nowrap text-right font-mono">{euro(r.vat)}</td><td className="whitespace-nowrap text-right font-mono">{euro(r.total)}</td>
                  <td className="whitespace-nowrap">{r.status}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
        {data && data.unknownCount > 0 && <p className="text-sm"><strong>{data.unknownCount} {data.unknownCount === 1 ? "factuur" : "facturen"} uit {year + 1} zonder prestatiedatum</strong> {data.unknownCount === 1 ? "staat" : "staan"} niet in deze lijst: {data.unknown.join(", ")}{data.unknownCount > data.unknown.length ? "…" : ""}. Kijk na of daar werk uit {year} bij zit.</p>}
      </div>
    </details>
  );
}
