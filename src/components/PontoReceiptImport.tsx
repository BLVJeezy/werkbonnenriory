import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { fetchAll } from "@/lib/fetch-all";
import { matchBankTx, toMatchDocs, type BookedDifference } from "@/lib/bank-auto-match";
import type { BankLinkStatus } from "@/lib/bank-link-status";
import { cardGross } from "@/lib/card-gross";

const eur = (n: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
type Pending = { transaction_key: string; execution_date: string | null; amount: number; remittance: string | null; counterpart_name: string | null; bank_account: string | null; state: string };
const BLOCKED: Record<string, string> = {
  al_gekoppeld: "Al aan een factuur gekoppeld; komt mee met de gewone ophaling",
  mogelijk_dubbel: "Zelfde dag en bedrag staan al in Boekhouding uit een ander bestand",
  datum_ontbreekt: "De bankdatum ontbreekt bij Ponto",
  rekening_onbekend: "Boekhoudrekening van deze Ponto-rekening is niet eenduidig",
};
type Invoice = { id: string; number: string | null; counterparty: string | null; direction: string; doc_type: string; status: string; paid_amount: number | null; fin_invoice_lines: { ex_vat: number; vat: number }[] };

/**
 * Al opgehaalde Ponto-ontvangsten die nog niet in Boekhouding staan: alleen wat je zelf aanvinkt wordt klaargezet, met de originele
 * banksleutel, datum, bedrag en rekening. Er wordt niets opgehaald bij de bank en niets geboekt.
 */
export function PontoReceiptImport({ companyId, docs, linkStatus, booked, onDone }: { companyId: string; docs: Invoice[]; linkStatus: Map<string, BankLinkStatus> | undefined; booked: BookedDifference[]; onDone: () => void | Promise<void> }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const { data: pending = [], error } = useQuery({
    queryKey: ["fin", "ponto-receipts-pending", companyId],
    queryFn: async () => (await fetchAll<Pending>((a, b) => supabase.rpc("fin_ponto_receipts_pending", { _company: companyId }).order("transaction_key").range(a, b))).map((r) => ({ ...r, amount: Number(r.amount) })).sort((a, b) => String(b.execution_date).localeCompare(String(a.execution_date))),
  });
  const expected = useMemo(() => {
    const out = new Map<string, string>();
    if (!linkStatus || !docs.length) return out;
    const list = toMatchDocs(docs, linkStatus);
    const txs = pending.map((p) => ({ id: p.transaction_key, tx_date: p.execution_date ?? "", amount: p.amount, gross: cardGross(p.remittance, p.amount), counterparty: p.counterpart_name, description: p.remittance, review_only: true }));
    for (const t of txs) { const m = matchBankTx(t, list, txs, booked); out.set(t.id, m.docs.length ? `Past bij ${m.docs.map((d) => `${d.counterparty ?? ""} ${d.number ?? ""}`).join(" + ")} · ${m.label}` : m.label); }
    return out;
  }, [pending, docs, linkStatus, booked]);
  const q = search.trim().toLowerCase();
  const shown = pending.filter((p) => !q || `${p.execution_date} ${p.counterpart_name ?? ""} ${p.remittance ?? ""} ${p.amount.toFixed(2)} ${p.amount.toFixed(2).replace(".", ",")} ${expected.get(p.transaction_key) ?? ""}`.toLowerCase().includes(q));
  // Alleen wat nu nog klaar staat telt mee, ook als de lijst intussen ververst is.
  const chosen = pending.filter((p) => sel.has(p.transaction_key) && p.state === "klaar");
  const sum = Math.round(chosen.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  const run = async () => {
    if (!chosen.length || !confirm(`${chosen.length} ontvangst(en), samen ${eur(sum)}, in Boekhouding klaarzetten ter controle?\n${chosen.map((p) => `${p.execution_date} · ${p.counterpart_name ?? ""} · ${eur(p.amount)}`).join("\n")}\nEr wordt niets geboekt of afgeletterd.`)) return;
    setBusy(true);
    try {
      const { data, error: failed } = await supabase.rpc("fin_import_ponto_receipts", { _company: companyId, _keys: chosen.map((p) => p.transaction_key) });
      if (failed) throw new Error(failed.message);
      const r = data as { added: number; existing: number };
      toast.success(`${r.added} ontvangst(en) klaargezet bij Te verwerken${r.existing ? `; ${r.existing} stond(en) er al` : ""}`);
      setSel(new Set()); await onDone();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Klaarzetten mislukt"); }
    finally { setBusy(false); }
  };
  if (error) return <p role="alert" className="text-sm text-destructive">Opgehaalde Ponto-ontvangsten konden niet geladen worden: {error.message}</p>;
  if (!pending.length) return null;
  return <Card data-testid="ponto-receipts">
    <CardHeader className="pb-2"><CardTitle className="text-base">Opgehaalde ontvangsten, nog niet in Boekhouding ({pending.length})</CardTitle></CardHeader>
    <CardContent>
      <p className="mb-2 text-xs text-muted-foreground">Ponto heeft deze ontvangsten al opgehaald. Vink aan welke je wilt verwerken: ze komen met hun originele bankgegevens bij Te verwerken, ter controle. Er wordt niets geboekt en de rest blijft hier staan.</p>
      <Input className="mb-2 max-w-sm" aria-label="Zoek opgehaalde ontvangst" placeholder="Zoek op naam, mededeling, bedrag of datum…" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="max-h-[50dvh] space-y-1 overflow-y-auto text-sm">
        {shown.slice(0, 200).map((p) => { const blocked = p.state !== "klaar"; return <label key={p.transaction_key} className={`flex items-start gap-2 rounded border border-border p-2 ${blocked ? "opacity-70" : "cursor-pointer"}`}>
          <input type="checkbox" className="mt-1" disabled={blocked || busy} checked={!blocked && sel.has(p.transaction_key)} onChange={() => setSel((s) => { const n = new Set(s); if (!n.delete(p.transaction_key)) n.add(p.transaction_key); return n; })} />
          <span className="min-w-0 flex-1 break-words">{p.execution_date ?? "zonder datum"} · {p.counterpart_name ?? "Onbekend"}{p.bank_account ? <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">{p.bank_account}</span> : null}
            <span className="block text-xs text-muted-foreground">{p.remittance}</span><span className="block text-xs">{blocked ? BLOCKED[p.state] ?? p.state : expected.get(p.transaction_key)}</span></span>
          <span className="shrink-0 font-mono">{eur(p.amount)}</span>
        </label>; })}
      </div>
      {shown.length > 200 && <p className="mt-1 text-xs text-muted-foreground">De 200 meest recente staan hier; zoek om oudere te vinden.</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2"><Button size="sm" disabled={busy || !chosen.length || chosen.length > 50} onClick={run}>{busy ? "Klaarzetten…" : `Klaarzetten ter controle (${chosen.length})`}</Button><span className="text-xs text-muted-foreground">{chosen.length ? `Samen ${eur(sum)}` : "Nog niets aangevinkt"}</span></div>
    </CardContent>
  </Card>;
}
