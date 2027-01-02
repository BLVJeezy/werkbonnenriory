import { SearchableSelect } from "@/components/SearchableSelect";
import { CardFeeReport } from "@/components/CardFeeReport";
import { WachtrekeningMatcher } from "@/components/WachtrekeningMatcher";
import { SAVINGS_ACCOUNT, markSavingsQuarterDone } from "@/lib/savings-quarter";
import { cardGross } from "@/lib/card-gross";
import { parseCoda } from "@/lib/coda";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import * as XLSX from "xlsx";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BankInvoiceLinkDialog } from "@/components/BankInvoiceLinkDialog";
import { manualBankPreview } from "@/lib/manual-bank-invoice";
import { purchaseBankChoices } from "@/lib/bank-purchase-choice";
import { isInvoiceReconciled } from "@/lib/bank-reconciliation-status";
import { bankLinkLabel, bankLinkState, bookedRest, toBankLinkStatus, type BankLinkStatus } from "@/lib/bank-link-status";
import { isCardTx, matchBankTx, toMatchDocs, type Match, type MatchDoc } from "@/lib/bank-auto-match";
import { structuredReferences } from "@/lib/payment-evidence";
import { ClaimDifferenceDialog, OverpaymentList, PaidBankLinkDialog, ReceiptReviewList, type BookedEntry, type DifferenceTarget, type Overpayment, type ReceiptReview } from "@/components/PaymentDifferenceDialogs";
import { PontoReceiptImport } from "@/components/PontoReceiptImport";
import { Badge } from "@/components/ui/badge";
import { bankSplitSummary, docExpectsOutgoing, docOpenAmount } from "@/lib/bank-split";
import { partialInvoiceCandidates, partyMatches } from "@/lib/bank-partial";
import { learnedAccount, type BankHistory } from "@/lib/bank-learned-account";
import { PontoConnection } from "@/components/PontoConnection";
import { CustomerCreditsWorklist } from "@/components/CustomerCreditsWorklist";
import { importSimplaCreditNotes } from "@/lib/simpla-creditnotes.functions";
import { useFinanceAuth as useAuth } from "@/lib/finance-auth";
import { supabase } from "@/integrations/supabase/client";
import { usePostedPayrollInvoices } from "@/components/payroll-booking/PostedNotice";
import { postedPayrollFor } from "@/lib/payroll-booking/posted";
import { fetchAll } from "@/lib/fetch-all";
import { dedupeKey, isPrivateCompany, parseAmount } from "@/lib/finance";
import { MAR } from "@/lib/mar";
import { undoEntry, undoPurchaseBankTx, unapproveInvoice } from "@/lib/undo";
import { canUndoUnpaidInvoice } from "@/lib/undo-eligibility";
import { pontoAccounts, pontoSync } from "@/lib/finance-ponto.functions";
import { useFinanceSales } from "@/lib/use-finance-sales";
import { useFinanceCompany } from "@/lib/use-finance-company";
import { useServerFn } from "@tanstack/react-start";
import {
  accountClass, controlAccounts, invoiceToEntry, isBalanced, lineVat, openingEntry, parseAccountRows, paymentEntry, r2, statements, trialBalance, vatBoxes, VAT_GRID_LABELS,
  type DocLine, type ImportedAccount, type JLine, type PostedLine,
} from "@/lib/boekhouding";

export const Route = createFileRoute("/_authenticated/boekhouding")({
  head: () => ({
    meta: [
      { title: "Boekhouding — Riory Werkbonnen" },
      { name: "description", content: "Opvolgboekhouding: rekeningschema, dagboeken, saldibalans, balans, resultaat, btw en bank." },
      { property: "og:title", content: "Boekhouding — Riory Werkbonnen" },
      { property: "og:description", content: "Opvolgboekhouding per bedrijf." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  validateSearch: (s: Record<string, unknown>) => ({ tab: (s["tab"] as string) || "rekeningen" }),
  component: Boekhouding,
});

const TABS = [["rekeningen", "Rekeningschema"], ["dagboeken", "Dagboeken"], ["saldibalans", "Saldibalans"], ["balans", "Balans & resultaat"], ["btw", "Btw"], ["bank", "Bank"], ["wachtrekening", "Wachtrekening"]] as const;
const eur = (n: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
const db = supabase as any;
const yearStart = () => `${new Date().getFullYear()}-01-01`;
const today = () => new Date().toISOString().slice(0, 10);

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="rounded-lg border border-border bg-card p-4"><p className="mb-2 text-sm font-semibold">{title}</p>{children}</div>;
}

function Boekhouding() {
  const { user, loading } = useAuth();
  const nav = useNavigate();
  const search = Route.useSearch();
  const { companies, companyId: c } = useFinanceCompany(!!user);
  useEffect(() => { if (!loading && !user) nav({ to: "/werkbonnen" }); }, [loading, user, nav]);
  const qcRoot = useQueryClient();
  useEffect(() => { if (c) postDueRecurring(c).then((n) => { if (n) { toast.success(`${n} vaste boeking(en) automatisch geboekt`); qcRoot.invalidateQueries({ queryKey: ["fin"] }); } }).catch(() => {}); }, [c, qcRoot]);
  useEffect(() => { if (c) postDueLoans(c).then((n) => { if (n) { toast.success(`${n} kredietboeking(en) automatisch geboekt`); qcRoot.invalidateQueries({ queryKey: ["fin"] }); } }).catch(() => {}); }, [c, qcRoot]);
  useFinanceSales(!!user && companies.data?.find((x) => x.id === c)?.name.trim().toLowerCase() === "riory bv");
  if (loading) return <p className="text-sm text-muted-foreground">Laden…</p>;
  if (!user) return <p className="text-sm text-destructive">Alleen voor beheerder.</p>;
  return (
    <div className="min-w-0 bg-background text-foreground">
      <div className="space-y-5">
        <div className="flex flex-col gap-3 border-b border-border/80 pb-4 sm:flex-row sm:items-end sm:justify-between print:hidden">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-black tracking-tight text-foreground sm:text-[1.75rem]">Boekhouding</h1>
              <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground">Riory BV</span>
            </div>
            <p className="text-sm text-muted-foreground">Opvolgboekhouding: houdt je cijfers bij en is exporteerbaar voor je boekhouder. De officiële boekhouding en btw-aangifte blijven bij je boekhouder.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/finance" search={{ tab: "overzicht", id: undefined, maand: undefined }}><Button variant="outline" size="sm"><ArrowLeft className="mr-1 size-4" />Finance</Button></Link>
            <Link to="/finance" search={{ tab: "koppelingen", id: undefined, maand: undefined }}><Button variant="outline" size="sm">Koppelingen</Button></Link>
          </div>
        </div>
        <div className="flex gap-1 overflow-x-auto pb-1 print:hidden">
          {TABS.map(([k, l]) => <Button key={k} size="sm" variant={search.tab === k ? "default" : "outline"} onClick={() => nav({ to: "/boekhouding", search: { tab: k } })}>{l}</Button>)}
        </div>
        {c && (
          <>
            {search.tab === "rekeningen" && <Rekeningen c={c} />}
            {search.tab === "dagboeken" && <Dagboeken c={c} />}
            {search.tab === "saldibalans" && <Saldibalans c={c} />}
            {search.tab === "balans" && <Balans c={c} companyName={companies.data?.find((x) => x.id === c)?.name ?? ""} />}
            {search.tab === "btw" && <Btw c={c} />}
            {search.tab === "bank" && <Bank c={c} />}
            {search.tab === "wachtrekening" && <WachtrekeningMatcher c={c} />}
          </>
        )}
      </div>
    </div>
  );
}

export function useAccounts(c: string) {
  return useQuery({ queryKey: ["fin", "accounts", c], queryFn: async () => (await fetchAll((a, b) => db.from("fin_accounts").select("*").eq("company_id", c).order("number").range(a, b))) as any[] });
}
function usePosted(c: string) {
  return useQuery({
    queryKey: ["fin", "posted", c],
    queryFn: async () => {
      const rows = (await fetchAll((a, b) => db.from("fin_journal_lines").select("*, fin_journal_entries!inner(entry_date, journal, description, reference, source, source_ref)").eq("company_id", c).order("id").range(a, b))) as any[];
      return rows.map((r) => ({ ...r, debit: Number(r.debit), credit: Number(r.credit), entry_date: r.fin_journal_entries.entry_date, journal: r.fin_journal_entries.journal, source: r.fin_journal_entries.source, source_ref: r.fin_journal_entries.source_ref })) as (PostedLine & { entry_id: string; source_ref?: string | null; fin_journal_entries: any })[];
    },
  });
}
const post = async (c: string, journal: string, date: string, description: string, reference: string | null, source: string, source_ref: string | null, lines: JLine[]) => {
  const { data, error } = await db.rpc("fin_post_entry", { _company: c, _journal: journal, _date: date, _description: description, _reference: reference, _source: source, _source_ref: source_ref, _lines: lines });
  if (error) throw new Error(error.message);
  return data as string;
};
const AccountList = ({ accounts }: { accounts: any[] }) => <datalist id="fin-accounts">{accounts.map((a) => <option key={a.id} value={a.number}>{a.name}</option>)}</datalist>;

// Kredieten: aflossing wordt pas geboekt als de bijhorende bankbetaling (exact bedrag, ±7 dagen) er is;
// herklassering lange → korte termijn op 31/12. Uniek via source "lening" + "<lening>:YYYY-MM" / "<lening>:herkl:YYYY".
async function postDueLoans(c: string): Promise<number> {
  const now = today();
  const { data: rows } = await db.from("fin_loan_schedule").select("*").eq("company_id", c).lte("due_date", now).order("due_date");
  if (!rows?.length) return 0;
  const { data: done } = await db.from("fin_journal_entries").select("source_ref").eq("company_id", c).eq("source", "lening");
  const have = new Set((done ?? []).map((r: any) => r.source_ref));
  const { data: bank } = await db.from("fin_bank_tx").select("id, tx_date, amount, bank_account").eq("company_id", c).is("entry_id", null).lt("amount", 0).gte("tx_date", rows[0]?.due_date ?? "");
  const free = [...(bank ?? [])];
  const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  let n = 0;
  for (const r of rows as any[]) {
    const cap = Number(r.capital), int = Number(r.interest);
    if (r.kind === "herklassering") {
      const ref = `${r.loan_key}:herkl:${r.due_date.slice(0, 4)}`;
      if (have.has(ref)) continue;
      try { await post(c, "divers", r.due_date, `Herklassering krediet ${r.loan_name} naar korte termijn`, r.reference, "lening", ref, [{ account: r.debit_account, debit: cap, credit: 0 }, { account: r.credit_account, debit: 0, credit: cap }]); n++; } catch { /* rekening ontbreekt */ }
      continue;
    }
    const ref = `${r.loan_key}:${r.due_date.slice(0, 7)}`;
    if (have.has(ref)) continue;
    const total = Math.round((cap + int) * 100) / 100;
    const lo = addDays(r.due_date, -7), hi = addDays(r.due_date, 3);
    const i = free.findIndex((t: any) => Math.abs(Number(t.amount) + total) < 0.005 && t.tx_date >= lo && t.tx_date <= hi);
    if (i < 0) continue; // nog niet betaald of nog niet uit de bank opgehaald
    const tx: any = free.splice(i, 1)[0];
    const bankAcc = tx.bank_account || r.credit_account || "550200";
    try {
      const id = await post(c, "bank", tx.tx_date, `Aflossing krediet ${r.loan_name} ${r.due_date.slice(5, 7)}/${r.due_date.slice(0, 4)}`, r.reference, "lening", ref, [
        { account: r.debit_account, debit: cap, credit: 0, description: "Kapitaal" },
        { account: "650010", debit: int, credit: 0, description: "Intrest" },
        { account: bankAcc, debit: 0, credit: total, description: "Betaling" },
      ]);
      await db.from("fin_bank_tx").update({ entry_id: id }).eq("id", tx.id);
      n++;
    } catch { /* overslaan */ }
  }
  return n;
}

// Vaste maandelijkse boekingen: boekt elke vervallen maand precies één keer (uniek op recurring-id:YYYY-MM).
async function postDueRecurring(c: string): Promise<number> {
  const { data: rules } = await db.from("fin_recurring").select("*").eq("company_id", c).eq("active", true);
  if (!rules?.length) return 0;
  const { data: done } = await db.from("fin_journal_entries").select("source_ref").eq("company_id", c).eq("source", "vast");
  const have = new Set((done ?? []).map((r: any) => r.source_ref));
  const now = today();
  let n = 0;
  for (const r of rules as any[]) {
    let [y, mo] = r.start_month.slice(0, 7).split("-").map(Number);
    for (let guard = 0; guard < 600; guard++) {
      const ym = `${y}-${String(mo).padStart(2, "0")}`;
      if (r.end_month && ym > r.end_month.slice(0, 7)) break;
      const date = `${ym}-${String(r.day_of_month).padStart(2, "0")}`;
      if (date > now) break;
      const ref = `${r.id}:${ym}`;
      if (!have.has(ref)) {
        const amt = Number(r.amount);
        try { await post(c, r.journal, date, `${r.description} ${ym}`, null, "vast", ref, [{ account: r.debit_account, debit: amt, credit: 0 }, { account: r.credit_account, debit: 0, credit: amt }]); n++; } catch { /* al geboekt of ongeldige rekening */ }
      }
      mo++; if (mo > 12) { mo = 1; y++; }
    }
  }
  return n;
}

function VasteBoekingen({ c, onChange }: { c: string; onChange: () => void }) {
  const qc = useQueryClient();
  const { data: rules = [] } = useQuery({ queryKey: ["fin", "recurring", c], queryFn: async () => (await db.from("fin_recurring").select("*").eq("company_id", c).order("created_at")).data ?? [] });
  const [f, setF] = useState({ description: "Huur", amount: "", debit: "611120", credit: "550000", start: "2026-09", day: "1" });
  const add = async () => {
    const amount = parseAmount(f.amount);
    if (!amount || amount <= 0) { toast.error("Vul een bedrag in"); return; }
    const { error } = await db.from("fin_recurring").insert({ company_id: c, description: f.description, amount, debit_account: f.debit, credit_account: f.credit, start_month: `${f.start}-01`, day_of_month: Math.min(28, Math.max(1, Number(f.day) || 1)) });
    if (error) { toast.error(error.message); return; }
    const n = await postDueRecurring(c);
    toast.success(`Vaste boeking toegevoegd${n ? `, ${n} maand(en) al geboekt` : ""}`);
    qc.invalidateQueries({ queryKey: ["fin"] }); onChange();
  };
  return (
    <Card title="Vaste maandelijkse boekingen (automatisch)">
      <p className="text-xs text-muted-foreground">Bv. huur zonder factuur of btw. Elke maand wordt automatisch één boeking gemaakt zodra de dag bereikt is (bij het openen van Boekhouding).</p>
      {rules.map((r: any) => (
        <div key={r.id} className="mt-1 flex items-center justify-between rounded border border-border p-1 text-xs">
          <span>{r.description} · {eur(Number(r.amount))} · {r.debit_account} / {r.credit_account} · vanaf {r.start_month.slice(0, 7)} op dag {r.day_of_month}{r.active ? "" : " (gestopt)"}</span>
          <Button variant="ghost" className="text-destructive" onClick={async () => { if (!confirm("Stoppen met deze vaste boeking? Reeds geboekte maanden blijven staan.")) return; await db.from("fin_recurring").update({ active: false, end_month: `${today().slice(0, 7)}-01` }).eq("id", r.id); qc.invalidateQueries({ queryKey: ["fin", "recurring", c] }); }}>{r.active ? "stoppen" : ""}</Button>
        </div>
      ))}
      <div className="mt-2 grid grid-cols-2 gap-1">
        <Input placeholder="Omschrijving" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        <Input placeholder="Bedrag per maand" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
        <Input list="fin-accounts" placeholder="Debet (kost)" value={f.debit} onChange={(e) => setF({ ...f, debit: e.target.value })} />
        <Input list="fin-accounts" placeholder="Credit (bank)" value={f.credit} onChange={(e) => setF({ ...f, credit: e.target.value })} />
        <Input type="month" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
        <Input type="number" min={1} max={28} placeholder="Dag" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
      </div>
      <Button size="sm" className="mt-2" disabled={!f.description || !f.amount} onClick={add}>Toevoegen</Button>
    </Card>
  );
}

// ---------- Rekeningschema ----------
function Rekeningen({ c }: { c: string }) {
  const qc = useQueryClient();
  const { data: accounts = [] } = useAccounts(c);
  const [q, setQ] = useState("");
  const [n, setN] = useState({ number: "", name: "" });
  const [imp, setImp] = useState<{ file: string; rows: Record<string, unknown>[]; cols: string[]; map: { nr: string; naam: string; saldo: string; debet: string; credit: string }; date: string } | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["fin"] });
  const loadMar = async () => {
    const have = new Set(accounts.map((a) => a.number));
    const rows = MAR.filter(([nr]) => !have.has(nr)).map(([number, name]) => ({ company_id: c, number, name, source: "standaard" }));
    if (!rows.length) return void toast.info("Standaardschema staat er al volledig in");
    const { error } = await db.from("fin_accounts").insert(rows);
    error ? toast.error("Laden mislukt") : toast.success(`${rows.length} rekeningen toegevoegd`); refresh();
  };
  const onFile = async (f: File) => {
    const wb = XLSX.read(await f.arrayBuffer());
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0] ?? ""] ?? {}, { defval: "" });
    const cols = Object.keys(rows[0] ?? {});
    const find = (re: RegExp) => cols.find((k) => re.test(k.toLowerCase())) ?? "";
    setImp({ file: f.name, rows, cols, date: yearStart(), map: { nr: find(/rek|nr|nummer|account|code/), naam: find(/naam|omschr|name|label/), saldo: find(/saldo|balance/), debet: find(/debet|debit/), credit: find(/credit/) } });
  };
  const parsed: ImportedAccount[] = useMemo(() => imp ? parseAccountRows(imp.rows, { nr: imp.map.nr, naam: imp.map.naam, ...(imp.map.saldo ? { saldo: imp.map.saldo } : { ...(imp.map.debet ? { debet: imp.map.debet } : {}), ...(imp.map.credit ? { credit: imp.map.credit } : {}) }) }) : [], [imp]);
  const opening = useMemo(() => openingEntry(parsed), [parsed]);
  const doImport = async (withOpening: boolean) => {
    const ok = parsed.filter((p) => !p.err);
    const { error } = await db.from("fin_accounts").upsert(ok.map((p) => ({ company_id: c, number: p.number, name: p.name, source: `balans:${imp?.file ?? ""}` })), { onConflict: "company_id,number" });
    if (error) return void toast.error("Import mislukt");
    if (withOpening) {
      if (opening.diff !== 0) return void toast.error(`Openingsbalans sluit niet (verschil ${eur(opening.diff)}) — rekeningen wel geïmporteerd`);
      try { await post(c, "opening", imp?.date ?? "", `Openingsbalans uit ${imp?.file ?? ""}`, null, "opening", imp?.date ?? "", opening.lines); toast.success("Rekeningen en openingsbalans geboekt"); }
      catch (e: any) { toast.error(/duplicate|unique/i.test(e.message) ? "Er bestaat al een openingsbalans op die datum" : e.message); }
    } else toast.success(`${ok.length} rekeningen overgenomen`);
    setImp(null); refresh();
  };
  const shown = accounts.filter((a) => !q || a.number.startsWith(q) || a.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_1.4fr]">
      <div className="space-y-3">
        <Card title="Rekeningen toevoegen">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={loadMar}>Belgisch standaardschema laden</Button>
            <label className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm">Balans importeren (Excel/CSV)<input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} /></label>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">Exporteer bij je boekhouder de proef- en saldibalans of het rekeningschema als Excel. Je eigen rekeningen vullen het standaardschema aan; bestaande nummers krijgen jouw naam.</p>
          <div className="mt-3 flex gap-2">
            <Input className="w-28" placeholder="Nummer" value={n.number} onChange={(e) => setN({ ...n, number: e.target.value })} />
            <Input placeholder="Naam" value={n.name} onChange={(e) => setN({ ...n, name: e.target.value })} />
            <Button size="sm" onClick={async () => { const { error } = await db.from("fin_accounts").insert({ company_id: c, ...n }); if (error) return void toast.error(/unique|duplicate/.test(error.message) ? "Nummer bestaat al" : "Ongeldig nummer of naam"); setN({ number: "", name: "" }); refresh(); }}>+</Button>
          </div>
        </Card>
        {imp && (
          <Card title={`Import ${imp.file} — ${parsed.length} rijen`}>
            <div className="grid grid-cols-2 gap-2 text-xs">
              {(["nr", "naam", "saldo", "debet", "credit"] as const).map((k) => (
                <label key={k}>{k === "nr" ? "Rekening" : k === "naam" ? "Naam" : (k[0] ?? "").toUpperCase() + k.slice(1)}
                  <SearchableSelect className="w-full rounded border border-border bg-background p-1" value={imp.map[k]} onChange={(e) => setImp({ ...imp, map: { ...imp.map, [k]: e.target.value } })}><option value="">—</option>{imp.cols.map((x) => <option key={x}>{x}</option>)}</SearchableSelect>
                </label>
              ))}
              <label>Datum openingsbalans<Input type="date" value={imp.date} onChange={(e) => setImp({ ...imp, date: e.target.value })} /></label>
            </div>
            <div className="mt-2 max-h-48 overflow-y-auto text-xs">
              {parsed.slice(0, 200).map((p, i) => <div key={i} className={p.err ? "text-destructive" : ""}>{p.number} {p.name} {p.saldo != null ? eur(p.saldo) : ""} {p.err}</div>)}
            </div>
            <p className="mt-2 text-xs">{parsed.filter((p) => p.err).length} fout(en) worden overgeslagen. Openingsbalans: {opening.lines.length} balansrekeningen, verschil {eur(opening.diff)}.</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => doImport(false)}>Enkel rekeningen</Button>
              <Button size="sm" variant="outline" disabled={!opening.lines.length || opening.diff !== 0} onClick={() => doImport(true)}>Rekeningen + openingsbalans boeken</Button>
              <Button size="sm" variant="ghost" onClick={() => setImp(null)}>Annuleren</Button>
            </div>
          </Card>
        )}
      </div>
      <Card title={`Rekeningschema (${accounts.length})`}>
        <Input placeholder="Zoek op nummer of naam" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="mt-2 max-h-[65dvh] overflow-y-auto text-sm">
          {shown.map((a) => (
            <div key={a.id} className="flex items-center gap-2 border-t border-border py-1">
              <span className="w-20 font-mono">{a.number}</span>
              <input className="flex-1 bg-transparent" defaultValue={a.name} onBlur={async (e) => { if (e.target.value !== a.name && e.target.value.trim()) { await db.from("fin_accounts").update({ name: e.target.value }).eq("id", a.id); refresh(); } }} />
              <span className="text-xs text-muted-foreground">{a.source === "standaard" ? "standaard" : a.source.startsWith("balans") ? "balans" : "eigen"}</span>
              <Button variant="ghost" className="text-destructive" onClick={async () => { const { error } = await db.from("fin_accounts").delete().eq("id", a.id); if (!error) refresh(); }}>×</Button>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

// ---------- Dagboeken ----------
function Dagboeken({ c }: { c: string }) {
  const qc = useQueryClient();
  const { data: accounts = [] } = useAccounts(c);
  const { data: posted = [], isLoading: postedLoading } = usePosted(c);
  const { data: inv = [] } = useQuery({ queryKey: ["fin", "inv-post", c], queryFn: async () => (await db.from("fin_invoices").select("*, fin_invoice_lines(*)").eq("company_id", c).eq("review_status", "goedgekeurd").order("invoice_date")).data ?? [] });
  const [journal, setJournal] = useState("alle");
  const [exFrom, setExFrom] = useState(yearStart()); const [exTo, setExTo] = useState(today());
  const [m, setM] = useState({ journal: "divers", date: today(), description: "", lines: [{ account: "", debit: "", credit: "" }, { account: "", debit: "", credit: "" }] });
  const { data: invRefs = [] } = useQuery({ queryKey: ["fin", "inv-refs", c, posted.length], queryFn: async () => ((await db.from("fin_journal_entries").select("source, source_ref").eq("company_id", c).in("source", ["factuur", "simpla"])).data ?? []).map((r: any) => `${r.source}:${r.source_ref}`) });
  // Een factuur is al geboekt via de facturenlijst (factuur:<id>) of rechtstreeks bij Simpla-sync (simpla:<simpla-id>) — nooit dubbel boeken.
  const unposted = inv.filter((i: any) => !invRefs.includes(`factuur:${i.id}`) && !(i.source === "simpla" && i.source_ref && invRefs.includes(`simpla:${i.source_ref}`)) && i.invoice_date);
  // Een loonfactuur die al via Loonfacturen boeken in beide dagboeken staat, wordt hier niet nog eens aangeboden (de databank weigert ze ook).
  const { data: payrollPosted = [] } = usePostedPayrollInvoices();
  const viaPayroll = unposted.filter((i: any) => postedPayrollFor({ direction: i.direction, number: i.number, counterparty: i.counterparty, total: (i.fin_invoice_lines ?? []).reduce((n: number, l: any) => n + Number(l.ex_vat) + Number(l.vat), 0) }, payrollPosted));
  const todo = unposted.filter((i: any) => !viaPayroll.includes(i));
  const refresh = () => qc.invalidateQueries({ queryKey: ["fin"] });
  const postInvoices = async () => {
    let ok = 0; const errs: string[] = [];
    for (const i of todo) {
      const e = invoiceToEntry({ direction: i.direction, doc_type: i.doc_type, lines: i.fin_invoice_lines.map((l: any) => ({ account: l.account, ex_vat: Number(l.ex_vat), vat: Number(l.vat), is_investment: l.is_investment, description: l.description })) }, controlAccounts(accounts.map((a) => a.number)));
      if (e.error) { errs.push(`${i.counterparty ?? ""} ${i.number ?? ""}: ${e.error}`); continue; }
      try { await post(c, i.direction, i.invoice_date, `${i.doc_type === "creditnota" ? "Creditnota" : "Factuur"} ${i.counterparty ?? ""}`, i.number, "factuur", i.id, e.lines); ok++; }
      catch (x: any) { errs.push(`${i.counterparty ?? ""} ${i.number ?? ""}: ${x.message}`); }
    }
    toast[errs.length ? "warning" : "success"](`${ok} factuur/facturen geboekt${errs.length ? `, ${errs.length} niet: ${errs.slice(0, 3).join(" · ")}` : ""}`);
    refresh();
  };
  const ml: JLine[] = m.lines.filter((l) => l.account).map((l) => ({ account: l.account, debit: parseAmount(l.debit) ?? 0, credit: parseAmount(l.credit) ?? 0 }));
  const bal = isBalanced(ml);
  const entries = useMemo(() => {
    const g = new Map<string, { id: string; e: any; lines: PostedLine[] }>();
    for (const p of posted) { const x = g.get(p.entry_id) ?? { id: p.entry_id, e: p.fin_journal_entries, lines: [] }; x.lines.push(p); g.set(p.entry_id, x); }
    return [...g.values()].filter((x) => journal === "alle" || x.e.journal === journal).sort((a, b) => b.e.entry_date.localeCompare(a.e.entry_date));
  }, [posted, journal]);
  const name = (nr: string) => accounts.find((a) => a.number === nr)?.name ?? "";
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_1.4fr]">
      <AccountList accounts={accounts} />
      <div className="space-y-3">
        <Card title="Goedgekeurde facturen boeken">
          <p className="text-sm">{todo.length} goedgekeurde factuur/facturen nog niet in het aankoop- of verkoopdagboek.</p>
          {viaPayroll.length > 0 && <p role="status" className="text-xs text-primary">{viaPayroll.length} loonfactuur/-facturen al geboekt via Loonfacturen boeken — hier overgeslagen: {viaPayroll.map((i: any) => `${i.counterparty ?? ""} ${i.number ?? ""}`.trim()).join(", ")}.</p>}
          <p className="text-xs text-muted-foreground">Aankoop: kostenrekening + 411000 btw aan leveranciers (je eigen 440-rekening). Verkoop: klanten aan omzet + 451000 btw. Creditnota's omgekeerd. Elke factuur wordt maar één keer geboekt.</p>
          <Button size="sm" className="mt-2" disabled={!todo.length} onClick={postInvoices}>Nu boeken</Button>
        </Card>
        <Card title="Manuele boeking (divers)">
          <div className="flex gap-2">
            <SearchableSelect className="rounded border border-border bg-background p-1 text-sm" value={m.journal} onChange={(e) => setM({ ...m, journal: e.target.value })}>{["divers", "bank", "aankoop", "verkoop"].map((j) => <option key={j}>{j}</option>)}</SearchableSelect>
            <Input type="date" value={m.date} onChange={(e) => setM({ ...m, date: e.target.value })} />
          </div>
          <Input className="mt-2" placeholder="Omschrijving" value={m.description} onChange={(e) => setM({ ...m, description: e.target.value })} />
          {m.lines.map((l, i) => (
            <div key={i} className="mt-1 grid grid-cols-3 gap-1">
              <Input list="fin-accounts" placeholder="Rekening" value={l.account} onChange={(e) => setM({ ...m, lines: m.lines.map((x, j) => j === i ? { ...x, account: e.target.value } : x) })} />
              <Input placeholder="Debet" value={l.debit} onChange={(e) => setM({ ...m, lines: m.lines.map((x, j) => j === i ? { ...x, debit: e.target.value } : x) })} />
              <Input placeholder="Credit" value={l.credit} onChange={(e) => setM({ ...m, lines: m.lines.map((x, j) => j === i ? { ...x, credit: e.target.value } : x) })} />
            </div>
          ))}
          <div className="mt-2 flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setM({ ...m, lines: [...m.lines, { account: "", debit: "", credit: "" }] })}>+ lijn</Button>
            <span className={"text-xs " + (bal.ok ? "text-muted-foreground" : "text-destructive")}>D {eur(bal.debit)} / C {eur(bal.credit)}</span>
            <Button size="sm" disabled={!bal.ok || !m.description} onClick={async () => {
              try { await post(c, m.journal, m.date, m.description, null, "handmatig", null, ml); toast.success("Geboekt"); setM({ ...m, description: "", lines: [{ account: "", debit: "", credit: "" }, { account: "", debit: "", credit: "" }] }); refresh(); } catch (e: any) { toast.error(e.message); }
            }}>Boeken</Button>
          </div>
        </Card>
        <VasteBoekingen c={c} onChange={refresh} />
      </div>
      <Card title="Boekingen">
        <SearchableSelect className="mb-2 rounded border border-border bg-background p-1 text-sm" value={journal} onChange={(e) => setJournal(e.target.value)}>{["alle", "aankoop", "verkoop", "bank", "divers", "opening"].map((j) => <option key={j}>{j}</option>)}</SearchableSelect>
        <div className="mb-3 flex flex-wrap items-end gap-2 rounded border border-border p-2">
          <Period from={exFrom} to={exTo} setFrom={setExFrom} setTo={setExTo} />
          <Button size="sm" variant="outline" disabled={postedLoading} onClick={() => {
            const inP = posted.filter((l) => l.entry_date >= exFrom && l.entry_date <= exTo);
            const docs: Record<string, DocLine[]> = {};
            for (const i of inv as any[]) docs[i.id] = ((i.fin_invoice_lines ?? []) as any[]).map((l) => ({ account: (l.account ?? null) as string | null, ex_vat: Number(l.ex_vat), vat: Number(l.vat), vat_rate: l.vat_rate }));
            const wb = XLSX.utils.book_new();
            for (const j of ["aankoop", "verkoop"]) {
              const ls = inP.filter((l) => l.journal === j).sort((a, b) => a.entry_date.localeCompare(b.entry_date) || a.entry_id.localeCompare(b.entry_id) || a.account.localeCompare(b.account));
              const vi = lineVat(ls, docs);
              const rows: Record<string, unknown>[] = ls.map((l, i) => { const v = vi[i] ?? { btw_tarief: "", btw_bedrag: 0 }; return ({ datum: l.entry_date, omschrijving: l.fin_journal_entries.description ?? "", referentie: l.fin_journal_entries.reference ?? "", rekening: l.account, naam: name(l.account), debet: Math.round(l.debit * 100) / 100, credit: Math.round(l.credit * 100) / 100, btw_tarief: v.btw_tarief, btw_bedrag: v.btw_bedrag, btw_vak: (l as any).vat_grid ?? "", btw_vak_naam: (l as any).vat_grid ? VAT_GRID_LABELS[(l as any).vat_grid] ?? "" : "" }); });
              const d = ls.reduce((s, l) => s + l.debit, 0), cr = ls.reduce((s, l) => s + l.credit, 0);
              const btwT = r2(ls.filter((l) => l.account === "411000" || l.account === "451000").reduce((s, l) => s + l.debit + l.credit, 0));
              rows.push({ datum: "TOTAAL", debet: Math.round(d * 100) / 100, credit: Math.round(cr * 100) / 100, btw_bedrag: btwT });
              XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(ls.length ? rows : [{ info: "Geen boekingen in deze periode" }]), j === "aankoop" ? "Aankoopdagboek" : "Verkoopdagboek");
            }
            const bt = vatBoxes(inP, exFrom, exTo);
            XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(bt.rows.length > 1 ? bt.rows : [{ info: "Geen btw-boekingen in deze periode" }]), "Btw");
            XLSX.writeFile(wb, `aankoop_verkoopdagboek_${exFrom}_${exTo}.xlsx`);
          }}>{postedLoading ? "Boekingen laden…" : "Aankoop- en verkoopdagboek exporteren (Excel)"}</Button>
        </div>
        <div className="max-h-[70dvh] space-y-2 overflow-y-auto text-xs">
          {entries.slice(0, 300).map((x) => (
            <div key={x.id} className="rounded border border-border p-2">
              <div className="flex justify-between"><span className="font-medium">{x.e.entry_date} · {x.e.journal} · {x.e.description}</span>
                <Button variant="ghost" className="rounded border border-border px-1.5 text-muted-foreground hover:text-destructive" onClick={async () => { if (!confirm("Deze boeking ongedaan maken? Een gekoppelde bankbetaling komt terug bij 'Te verwerken'.")) return; try { await undoEntry(c, x.id); toast.success("Boeking ongedaan gemaakt"); refresh(); } catch (e: any) { toast.error(e.message); } }}>Ongedaan maken</Button></div>
              {x.lines.map((l, i) => <div key={i} className="grid grid-cols-[4rem_1fr_5rem_5rem] gap-1"><span className="font-mono">{l.account}</span><span className="truncate">{name(l.account)}</span><span className="text-right">{l.debit ? eur(l.debit) : ""}</span><span className="text-right">{l.credit ? eur(l.credit) : ""}</span></div>)}
            </div>
          ))}
          {!entries.length && <p className="text-muted-foreground">Nog geen boekingen.</p>}
        </div>
      </Card>
    </div>
  );
}

function Period({ from, to, setFrom, setTo }: { from: string; to: string; setFrom: (s: string) => void; setTo: (s: string) => void }) {
  return <div className="flex flex-wrap gap-2 text-xs"><label>Van<Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label><label>Tot<Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label></div>;
}
const exportXlsx = (name: string, rows: Record<string, unknown>[]) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), "Blad1"); XLSX.writeFile(wb, name); };

// ---------- Saldibalans ----------
function Saldibalans({ c }: { c: string }) {
  const { data: accounts = [] } = useAccounts(c);
  const { data: posted = [] } = usePosted(c);
  const [from, setFrom] = useState(yearStart()); const [to, setTo] = useState(today());
  const tb = trialBalance(posted, from, to);
  const name = (nr: string) => accounts.find((a) => a.number === nr)?.name ?? "?";
  const t = isBalanced(tb.map((r) => ({ account: r.account, debit: r.debit, credit: r.credit })));
  return (
    <Card title="Proef- en saldibalans">
      <div className="flex flex-wrap items-end gap-2"><Period {...{ from, to, setFrom, setTo }} /><Button size="sm" variant="outline" onClick={() => exportXlsx(`saldibalans_${to}.xlsx`, tb.map((r) => ({ rekening: r.account, naam: name(r.account), debet: r.debit, credit: r.credit, saldo: r.saldo })))}>Exporteer Excel</Button></div>
      <table className="mt-3 w-full text-sm"><thead><tr className="text-left text-xs text-muted-foreground"><th>Rekening</th><th>Naam</th><th className="text-right">Debet</th><th className="text-right">Credit</th><th className="text-right">Saldo</th></tr></thead>
        <tbody>{tb.map((r) => <tr key={r.account} className="border-t border-border"><td className="font-mono">{r.account}</td><td>{name(r.account)}</td><td className="text-right">{eur(r.debit)}</td><td className="text-right">{eur(r.credit)}</td><td className="text-right">{eur(r.saldo)}</td></tr>)}
          <tr className="border-t-2 border-border font-semibold"><td colSpan={2}>Totaal</td><td className="text-right">{eur(t.debit)}</td><td className="text-right">{eur(t.credit)}</td><td className={"text-right " + (t.diff ? "text-destructive" : "")}>{eur(t.diff)}</td></tr>
        </tbody></table>
    </Card>
  );
}

// ---------- Balans & resultaat ----------
function Balans({ c, companyName }: { c: string; companyName: string }) {
  const { data: accounts = [] } = useAccounts(c);
  const { data: posted = [] } = usePosted(c);
  const [from, setFrom] = useState(yearStart()); const [to, setTo] = useState(today());
  const tb = trialBalance(posted, from, to);
  const st = statements(tb);
  const name = (nr: string) => accounts.find((a) => a.number === nr)?.name ?? "?";
  const list = (f: (n: number) => boolean, sign: 1 | -1) => tb.filter((r) => f(accountClass(r.account)) && r.saldo).map((r) => <div key={r.account} className="flex justify-between border-t border-border py-0.5 text-sm"><span><span className="font-mono">{r.account}</span> {name(r.account)}</span><span>{eur(sign * r.saldo)}</span></div>);
  return (
    <div className="space-y-3">
      {!posted.length && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          Nog geen boekingen voor dit bedrijf — balans en resultaat blijven daarom leeg. Ga naar Finance → Facturen → “Regels toepassen”, en daarna naar Dagboeken → “Nu boeken”. Voor een volledige balans is ook de openingsbalans van je boekhouder nodig (Rekeningschema → Balans importeren).
          <div className="mt-2 flex gap-2">
            <Link to="/finance" search={{ tab: "facturen", id: undefined, maand: undefined }}><Button size="sm" variant="outline">Naar facturen</Button></Link>
            <Link to="/boekhouding" search={{ tab: "dagboeken" }}><Button size="sm" variant="outline">Naar dagboeken</Button></Link>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2 print:hidden">
        <Period {...{ from, to, setFrom, setTo }} />
        <Button size="sm" onClick={() => window.print()}>Afdrukken / PDF</Button>
        <Button size="sm" variant="outline" onClick={() => {
          const row = (deel: string, r: { account: string; saldo: number }, sign: number) => ({ deel, rekening: r.account, naam: name(r.account), bedrag: r2(sign * r.saldo) });
          const cl = (r: { account: string }) => accountClass(r.account);
          const rows = [
            ...tb.filter((r) => r.saldo && ([2, 3].includes(cl(r)) || (cl(r) >= 4 && cl(r) <= 5 && r.saldo > 0))).map((r) => row("Activa", r, 1)),
            ...tb.filter((r) => r.saldo && (cl(r) === 1 || (cl(r) >= 4 && cl(r) <= 5 && r.saldo < 0))).map((r) => row("Passiva", r, -1)),
            { deel: "Passiva", rekening: "", naam: "Resultaat van de periode", bedrag: r2(st.resultaat) },
            ...tb.filter((r) => cl(r) === 7 && r.saldo).map((r) => row("Opbrengsten", r, -1)),
            ...tb.filter((r) => cl(r) === 6 && !r.account.startsWith("67") && r.saldo).map((r) => row("Kosten", r, 1)),
            ...tb.filter((r) => r.account.startsWith("67") && r.saldo).map((r) => row("Belastingen", r, 1)),
          ];
          exportXlsx(`balans_${companyName}_${to}.xlsx`, rows);
        }}>Exporteer Excel</Button>
        <Button size="sm" variant="outline" onClick={async () => {
          const page = async (table: "fin_invoices" | "fin_invoice_lines", cols: string, filter: (q: any) => any) => {
            const out: any[] = [];
            for (let i = 0; ; i += 1000) {
              const { data, error } = await filter((supabase.from(table) as any).select(cols).eq("company_id", c)).order("id").range(i, i + 999);
              if (error) throw error; out.push(...(data ?? [])); if (!data || data.length < 1000) return out;
            }
          };
          let invRows: Record<string, unknown>[] = [];
          try {
            const invs = await page("fin_invoices", "id,direction,doc_type,number,counterparty,invoice_date,status", (q) => q.gte("invoice_date", from).lte("invoice_date", to));
            const ids = new Set(invs.map((i) => i.id));
            const lines = (await page("fin_invoice_lines", "id,invoice_id,description,ex_vat,vat,vat_rate,account", (q) => q)).filter((l) => ids.has(l.invoice_id));
            const byId = new Map(invs.map((i) => [i.id, i]));
            invRows = lines.map((l) => { const i: any = byId.get(l.invoice_id); return { datum: i.invoice_date, soort: i.direction === "in" || i.direction === "purchase" ? "Aankoop" : i.direction === "out" || i.direction === "sale" ? "Verkoop" : i.direction, type: i.doc_type, nummer: i.number, relatie: i.counterparty, status: i.status, omschrijving: l.description ?? "", grootboekrekening: l.account ?? "", rekeningnaam: l.account ? name(l.account) : "", "excl. btw": r2(Number(l.ex_vat) || 0), "btw %": l.vat_rate, btw: r2(Number(l.vat) || 0) }; })
              .sort((a, b) => String(a.datum).localeCompare(String(b.datum)) || String(a.nummer).localeCompare(String(b.nummer)));
          } catch (e) { toast.error("Facturenlijst kon niet geladen worden"); }
          const cl = (r: { account: string }) => accountClass(r.account);
          const isAct = (r: { account: string; saldo: number }) => [2, 3].includes(cl(r)) || (cl(r) >= 4 && cl(r) <= 5 && r.saldo > 0);
          const isPas = (r: { account: string; saldo: number }) => cl(r) === 1 || (cl(r) >= 4 && cl(r) <= 5 && r.saldo < 0);
          const line = (r: { account: string; saldo: number }, sign: number) => ({ rekening: r.account, naam: name(r.account), bedrag: r2(sign * r.saldo) });
          const act = tb.filter((r) => r.saldo && isAct(r)).map((r) => line(r, 1));
          const pas = tb.filter((r) => r.saldo && isPas(r)).map((r) => line(r, -1));
          const wb = XLSX.utils.book_new();
          const add = (rows: Record<string, unknown>[], title: string) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ info: "Geen gegevens" }]), title);
          add([
            { onderdeel: "Bedrijf", waarde: companyName }, { onderdeel: "Periode", waarde: `${from} t/m ${to}` },
            { onderdeel: "Opbrengsten", waarde: st.opbrengsten }, { onderdeel: "Kosten", waarde: st.kosten }, { onderdeel: "Belastingen", waarde: st.belastingen },
            { onderdeel: "Resultaat", waarde: st.resultaat }, { onderdeel: "Totaal activa", waarde: st.activa }, { onderdeel: "Totaal passiva", waarde: st.passiva },
            { onderdeel: "Balans sluit", waarde: st.sluit ? "ja" : "NEE — controleer openingsbalans" },
          ], "Samenvatting");
          add([...act, { rekening: "", naam: "TOTAAL ACTIVA", bedrag: st.activa }], "Activa");
          add([...pas, { rekening: "", naam: "Resultaat van de periode", bedrag: st.resultaat }, { rekening: "", naam: "TOTAAL PASSIVA", bedrag: st.passiva }], "Passiva");
          add([
            ...tb.filter((r) => cl(r) === 7 && r.saldo).map((r) => ({ soort: "Opbrengst", ...line(r, -1) })),
            ...tb.filter((r) => cl(r) === 6 && !r.account.startsWith("67") && r.saldo).map((r) => ({ soort: "Kost", ...line(r, 1) })),
            ...tb.filter((r) => r.account.startsWith("67") && r.saldo).map((r) => ({ soort: "Belasting", ...line(r, 1) })),
            { soort: "", rekening: "", naam: "RESULTAAT", bedrag: st.resultaat },
          ], "Resultatenrekening");
          add(tb.map((r) => ({ rekening: r.account, naam: name(r.account), debet: r2(r.debit), credit: r2(r.credit), saldo: r2(r.saldo) })), "Saldibalans");
          add(posted.filter((l) => l.entry_date <= to).sort((a, b) => a.entry_date.localeCompare(b.entry_date) || a.account.localeCompare(b.account)).map((l) => ({ datum: l.entry_date, dagboek: l.journal, rekening: l.account, naam: name(l.account), omschrijving: l.description ?? "", debet: r2(l.debit), credit: r2(l.credit) })), "Boekingen");
          add(invRows, "Facturen per rekening");
          XLSX.writeFile(wb, `volledige_balans_${companyName}_${to}.xlsx`);
        }}>Volledige balans (Excel)</Button>
      </div>
      <div className="hidden print:block">
        <h1 className="text-xl font-bold">{companyName} — Balans & resultatenrekening</h1>
        <p className="text-sm">Periode {from} t/m {to} · afgedrukt op {today()}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-4 print:grid-cols-4">
        <Card title="Opbrengsten"><p className="text-2xl font-bold">{eur(st.opbrengsten)}</p></Card>
        <Card title="Kosten"><p className="text-2xl font-bold">{eur(st.kosten)}</p></Card>
        <Card title="Belastingen"><p className="text-2xl font-bold">{eur(st.belastingen)}</p></Card>
        <Card title="Resultaat"><p className="text-2xl font-bold">{eur(st.resultaat)}</p></Card>
      </div>
      <div className="grid gap-3 lg:grid-cols-2 print:grid-cols-2">
        <Card title="Resultatenrekening — kosten (6, excl. belastingen)">{tb.filter((r) => accountClass(r.account) === 6 && !r.account.startsWith("67") && r.saldo).map((r) => <div key={r.account} className="flex justify-between border-t border-border py-0.5 text-sm"><span><span className="font-mono">{r.account}</span> {name(r.account)}</span><span>{eur(r.saldo)}</span></div>)}</Card>
        <Card title="Resultatenrekening — opbrengsten (7)">{list((n) => n === 7, -1)}</Card>
        <Card title="Belastingen (67)">{tb.filter((r) => r.account.startsWith("67") && r.saldo).map((r) => <div key={r.account} className="flex justify-between border-t border-border py-0.5 text-sm"><span><span className="font-mono">{r.account}</span> {name(r.account)}</span><span>{eur(r.saldo)}</span></div>)}</Card>
        <Card title={`Balans op ${to} — activa ${eur(st.activa)}`}>
          {tb.filter((r) => r.saldo && ([2, 3].includes(accountClass(r.account)) || (accountClass(r.account) >= 4 && accountClass(r.account) <= 5 && r.saldo > 0))).map((r) => <div key={r.account} className="flex justify-between border-t border-border py-0.5 text-sm"><span><span className="font-mono">{r.account}</span> {name(r.account)}</span><span>{eur(r.saldo)}</span></div>)}
        </Card>
        <Card title={`Balans op ${to} — passiva ${eur(st.passiva)}`}>
          {tb.filter((r) => r.saldo && (accountClass(r.account) === 1 || (accountClass(r.account) >= 4 && accountClass(r.account) <= 5 && r.saldo < 0))).map((r) => <div key={r.account} className="flex justify-between border-t border-border py-0.5 text-sm"><span><span className="font-mono">{r.account}</span> {name(r.account)}</span><span>{eur(-r.saldo)}</span></div>)}
          <div className="flex justify-between border-t border-border py-0.5 text-sm font-medium"><span>Resultaat van de periode</span><span>{eur(st.resultaat)}</span></div>
          {!st.sluit && <p className="mt-1 text-xs text-destructive">Balans sluit niet — controleer de openingsbalans.</p>}
        </Card>
      </div>
    </div>
  );
}

// ---------- Btw ----------
function Btw({ c }: { c: string }) {
  const { data: posted = [] } = usePosted(c);
  const y = new Date().getFullYear(); const q = Math.floor(new Date().getMonth() / 3);
  const [from, setFrom] = useState(`${y}-${String(q * 3 + 1).padStart(2, "0")}-01`);
  const [to, setTo] = useState(new Date(y, q * 3 + 3, 0).toISOString().slice(0, 10));
  const v = vatBoxes(posted, from, to);
  const last = v.rows[v.rows.length - 1] ?? { vak: "71", naam: "Te betalen", bedrag: 0 };
  return (
    <Card title="Btw-overzicht per rooster">
      <Period {...{ from, to, setFrom, setTo }} />
      <table className="mt-3 w-full text-sm"><tbody>
        {v.rows.slice(0, -1).map((r) => <tr key={r.vak} className="border-t border-border"><td className="w-12 font-mono">{r.vak}</td><td>{r.naam}</td><td className="text-right">{eur(r.bedrag)}</td></tr>)}
        <tr className="border-t-2 border-border font-semibold"><td className="font-mono">{last.vak}</td><td>{last.naam}</td><td className="text-right">{eur(last.bedrag)}</td></tr>
      </tbody></table>
      <p className="mt-2 text-xs text-muted-foreground">Gebaseerd op geboekte facturen. Controle-overzicht — indienen gebeurt door je boekhouder via Intervat. Medecontractant, intracommunautair en niet-aftrekbare btw zijn niet apart verwerkt.</p>
    </Card>
  );
}

// ---------- Spaarrekening: sleepvenster voor CODA/CSV/Excel ----------
function SavingsDropZone({ onFile }: { onFile: (f: File) => Promise<void> }) {
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const handle = (f?: File | null) => {
    if (!f || busy) return;
    setBusy(true);
    void onFile(f).catch(() => toast.error("Bestand kon niet ingelezen worden")).finally(() => setBusy(false));
  };
  return (
    <label
      className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-8 text-center text-sm transition-colors ${drag ? "border-primary bg-primary/10" : "border-border hover:border-primary/60"}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); handle(e.dataTransfer.files?.[0]); }}
    >
      <input type="file" accept=".cod,.coda,.txt,.csv,.xlsx,.xls" className="hidden" onChange={(e) => { handle(e.target.files?.[0]); e.target.value = ""; }} />
      <span className="font-medium">{busy ? "Bezig met inlezen…" : "Sleep hier een CODA-, CSV- of Excel-bestand"}</span>
      <span className="text-xs text-muted-foreground">of klik om een bestand te kiezen</span>
    </label>
  );
}

// ---------- Bank ----------
export function Bank({ c, standalone = false }: { c: string; standalone?: boolean }) {
  const [source, setSource] = useState<"ponto" | "coda">("ponto");
  const codaInput = useRef<HTMLInputElement>(null);
  const qc = useQueryClient();
  const runImportSimplaCn = useServerFn(importSimplaCreditNotes);
  const [cnImporting, setCnImporting] = useState(false);
  const [cnOffsetId, setCnOffsetId] = useState<string | null>(null);
  const [cnTargetId, setCnTargetId] = useState("");
  const [cnAmount, setCnAmount] = useState("");
  const [cnBusy, setCnBusy] = useState(false);
  const { data: accounts = [] } = useAccounts(c);
  const { data: paymentAllocations = [] } = useQuery({ queryKey: ['fin', 'bank-allocations', c], queryFn: async () => fetchAll<any>((a, b) => db.from('fin_bank_allocations').select('*').eq('company_id', c).order('id').range(a, b)) });
  const { data: rawTx = [] } = useQuery({ queryKey: ["fin", "bank", c], queryFn: async () => (await fetchAll((a, b) => db.from("fin_bank_tx").select("*").eq("company_id", c).order("tx_date", { ascending: false }).order("id").range(a, b))) as any[], refetchInterval: 30_000 });
  const rebillQuery = useQuery({ queryKey: ['fin', 'historical-rebills', c], queryFn: async () => {
    const rows: any[] = []; let offset = 0;
    for (;;) {
      const { data, error } = await db.from('sales_rebills').select('bank_tx_id,original_fin_invoice_id,replacement_invoice_id,credit_note_id,surplus_invoice_id,bank_amount,replacement_amount,surplus_amount,receipt_mode,evidence_document').eq('company_id', c).order('id').range(offset,offset+199);
      if (error) throw error;
      if (!data?.length) break;
      rows.push(...data); offset += data.length;
    }
    return rows;
  } });
  const historical = new Map((rebillQuery.data ?? []).map(r => [r.bank_tx_id,r]));
  // Verrichtingen van 0,00 zijn bankmeldingen (bv. nieuw domiciliëringsmandaat), geen betalingen.
  const tx = useMemo(() => rawTx.filter((t) => Math.abs(Number(t.amount)) >= 0.005).map((t) => { const allocated = r2(paymentAllocations.filter((a) => a.transaction_id === t.id).reduce((sum, a) => sum + Number(a.amount), 0)); return { ...t, original_amount: Number(t.amount), allocated_amount: allocated, amount: !t.entry_id && allocated > 0 ? Math.sign(Number(t.amount)) * r2(Math.abs(Number(t.amount)) - allocated) : Number(t.amount) }; }), [rawTx, paymentAllocations]);
  const { data: open = [] } = useQuery({ queryKey: ["fin", "open-inv", c], queryFn: async () => (await db.from("fin_invoices").select("*, fin_invoice_lines(ex_vat, vat)").eq("company_id", c).neq("status", "betaald")).data ?? [] });
  // Bankkoppeling per factuur, afgeleid uit werkelijke bankboekingen — nooit uit een betaald-markering of een betaling op de werkbon.
  const { data: overpayments = [] } = useQuery({ queryKey: ["fin", "customer-overpayments", c], queryFn: async () => fetchAll<Overpayment & { invoice_id: string }>((a, b) => supabase.from("fin_customer_overpayments").select("*, fin_invoices(number, counterparty)").eq("company_id", c).order("id").range(a, b)) });
  // Betwiste kaartbedragen: het deel boven de factuur blijft ongeboekt en geblokkeerd tot de betwisting opgeheven is.
  const { data: reviews = [] } = useQuery({ queryKey: ["fin", "receipt-reviews", c], queryFn: async () => fetchAll<ReceiptReview>((a, b) => supabase.from("fin_receipt_reviews").select("*, fin_invoices(number, counterparty)").eq("company_id", c).order("id").range(a, b)) });
  const held = useMemo(() => new Map(reviews.filter((r) => !r.released_at).map((r) => [r.transaction_id, r])), [reviews]);
  // Al geboekte betalingsverschillen die nog aan geen factuur hangen; er worden er nooit nieuwe geboekt.
  const { data: booked = [] } = useQuery({ queryKey: ["fin", "payment-difference-candidates", c], queryFn: async () => { const { data, error } = await supabase.rpc("fin_payment_difference_candidates", { _company: c }); if (error) throw new Error(error.message); return (data ?? []).map((r): BookedEntry => ({ ...r, amount: Number(r.amount) })); } });
  const { data: allInv = [] } = useQuery({ queryKey: ["fin", "inv-all", c], queryFn: async () => (await fetchAll((a, b) => db.from("fin_invoices").select("*, fin_invoice_lines(ex_vat, vat)").eq("company_id", c).order("id").range(a, b))) as any[] });
  const { data: linkStatus } = useQuery({ queryKey: ["fin", "bank-link-status", c], queryFn: async () => new Map<string, BankLinkStatus>((await fetchAll<any>((a, b) => db.rpc("fin_bank_link_status", { _company: c }).order("invoice_id").range(a, b))).map((r) => { const st = toBankLinkStatus(r); return [st.invoice_id, st] as const; })) });
  const { data: paidAll = [] } = useQuery({ queryKey: ["fin", "paid-unlinked", c], queryFn: async () => (await fetchAll((a, b) => db.from("fin_invoices").select("*, fin_invoice_lines(ex_vat, vat)").eq("company_id", c).eq("status", "betaald").eq("doc_type", "factuur").order("id").range(a, b))) as any[] });
  // Betaald door de klant, maar (een deel van) de bankontvangst hangt er nog niet aan.
  const paidNoTx = useMemo(() => !linkStatus ? [] : paidAll.flatMap((i: any) => { const st = linkStatus.get(i.id); return st && bankLinkState(st) === "bank_open" ? [{ ...i, link: st, credited: st.credited }] : []; }), [paidAll, linkStatus]);
  const [bankAcc, setBankAcc] = useState("550200");
  const ctl = controlAccounts(accounts.map((a) => a.number));
  useEffect(() => { if (accounts.length) setBankAcc(ctl.bank); }, [accounts.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = async () => { await Promise.all(["fin", "facturen", "purchase_invoices", "ponto_transactions", "dashboard-omzet", "bank-link-invoices"].map(key => qc.invalidateQueries({ queryKey: [key] }))); };
  const total = (i: any) => r2(i.fin_invoice_lines.reduce((a: number, l: any) => a + Number(l.ex_vat) + Number(l.vat), 0) * (i.doc_type === "creditnota" ? -1 : 1));
  const onCodaFile = async (f: File, acc = bankAcc) => {
    const txns = parseCoda(await f.text());
    if (!txns.length) return void toast.error("Geen verrichtingen gevonden in dit CODA-bestand");
    const payload = txns.map((r, i) => ({ company_id: c, bank_account: acc, tx_date: r.tx_date, amount: r.amount, counterparty: r.counterparty, counterparty_account: r.counterparty_account, description: r.description, dedupe_key: dedupeKey([acc, r.tx_date, r.amount, r.counterparty, r.description, r.reference ?? i]) }));
    const { error } = await db.from("fin_bank_tx").upsert(payload, { onConflict: "company_id,dedupe_key", ignoreDuplicates: true });
    error ? toast.error("Import mislukt") : toast.success(`${payload.length} verrichtingen uit CODA ingelezen (dubbels genegeerd)`); refresh();
  };
  const onSavingsFile = async (f: File) => {
    const isCoda = /\.(cod|coda|txt)$/i.test(f.name);
    await (isCoda ? onCodaFile(f, SAVINGS_ACCOUNT) : onFile(f, SAVINGS_ACCOUNT));
    markSavingsQuarterDone();
  };
  const onFile = async (f: File, acc = bankAcc) => {
    const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true });
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0] ?? ""] ?? {}, { defval: "" });
    const cols = Object.keys(rows[0] ?? {}); const find = (re: RegExp) => cols.find((k) => re.test(k.toLowerCase()));
    const cd = find(/datum|date/), ca = find(/bedrag|amount/), cc = find(/tegenpartij|naam|counterpart|begunstigde/), cm = find(/mededeling|omschr|description|communic/);
    if (!cd || !ca) return void toast.error("Kolommen 'datum' en 'bedrag' niet gevonden");
    const toIso = (v: unknown) => v instanceof Date ? v.toISOString().slice(0, 10) : (() => { const s = String(v); const m = s.match(/^(\d{2})[/.-](\d{2})[/.-](\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : s.slice(0, 10); })();
    const payload = rows.map((r) => ({ tx_date: toIso(r[cd]), amount: parseAmount(r[ca]), counterparty: cc ? String(r[cc]) : null, description: cm ? String(r[cm]) : null }))
      .filter((r) => r.amount != null && /^\d{4}-\d{2}-\d{2}$/.test(r.tx_date))
      .map((r, i) => ({ company_id: c, bank_account: acc, ...r, dedupe_key: dedupeKey([acc, r.tx_date, r.amount, r.counterparty, r.description, i]) }));
    const { error } = await db.from("fin_bank_tx").upsert(payload, { onConflict: "company_id,dedupe_key", ignoreDuplicates: true });
    error ? toast.error("Import mislukt") : toast.success(`${payload.length} bankverrichtingen ingelezen (dubbels genegeerd)`); refresh();
  };
  // Eén betaling kan meerdere facturen afletteren; afrondingsverschil tot 2 cent gaat naar 653000.
  const reconcile = async (t: any, inv: any | any[]) => {
    const list = Array.isArray(inv) ? inv : [inv];
    // Al betaald gemarkeerde facturen (afrekening op werkbon): enkel de bankkant boeken, kaartcommissie naar 653000.
    if (list.length > 1 && list.every((i) => i.status === 'betaald')) return linkPaidMulti(t, list, list.map((i) => bankRestOf(i)));
    if (grossOf(t) == null && list.every((i) => i.status !== 'betaald')) {
      let available = Math.abs(Number(t.amount));
      const allocations = [...list].sort((a, b) => String(a.id).localeCompare(String(b.id))).map((i) => { const amount = r2(Math.min(available, Math.abs(remaining(i)))); available = r2(available - amount); return { type: 'finance', id: i.id, amount }; }).filter((a) => a.amount > 0);
      const { data, error } = await db.rpc('fin_split_bank_payment', { _transaction: t.id, _allocations: allocations });
      if (error) throw new Error(error.message);
      return data;
    }
    const { data, error } = await db.rpc("fin_reconcile_bank_multi" as any, { _transaction: t.id, _invoices: list.map((i) => i.id), _bank_account: t.bank_account ?? bankAcc, _counter_account: list[0].direction === "aankoop" ? ctl.leveranciers : ctl.klanten, _gross: grossOf(t) ?? undefined } as any);
    if (error) throw new Error(error.message);
    return data;
  };
  // Bank-rest van een al betaalde factuur: wat de klant betaalde en nog niet aan een echte bankontvangst hangt.
  const bankRestOf = (i: any) => !i.purchase_id && i.status === 'betaald' && i.doc_type === 'factuur' ? Number(linkStatus?.get(i.id)?.bank_rest ?? 0) : 0;
  const bankLinkedOf = (i: any) => Number(linkStatus?.get(i.id)?.bank_linked ?? 0);
  // Eén bestaande ontvangst voor meerdere al betaalde facturen: alleen de bankkant, nooit het betaalde bedrag.
  const linkPaidMulti = async (t: any, list: any[], amounts: number[]) => {
    const gross = grossOf(t);
    const sum = r2(amounts.reduce((a, n) => a + n, 0));
    const fresh = list.every((i) => bankLinkedOf(i) === 0);
    if (gross != null && Math.abs(sum - gross) < 0.005 && list[0]?.direction !== 'aankoop') {
      const { data, error } = await db.rpc('fin_settle_paid_gross', { _transaction: t.id, _allocations: list.map((i, k) => ({ id: i.id, amount: amounts[k] })), _gross: gross });
      if (error) throw new Error(error.message);
      return data;
    }
    if (gross != null || (fresh && !t.allocated_amount && Math.abs(sum - Math.abs(Number(t.amount))) < 0.005)) {
      const { data, error } = await db.rpc('fin_settle_paid_invoices' as any, { _transaction: t.id, _invoices: list.map((i) => i.id), _bank_account: t.bank_account ?? bankAcc, _counter_account: list[0].direction === 'aankoop' ? ctl.leveranciers : ctl.klanten, _gross: gross ?? undefined } as any);
      if (error) throw new Error(error.message);
      return data;
    }
    const { data, error } = await db.rpc('fin_split_bank_payment', { _transaction: t.id, _allocations: list.map((i, k) => ({ type: 'paid', id: i.id, amount: amounts[k] })).filter((a) => (a.amount ?? 0) > 0) });
    if (error) throw new Error(error.message);
    return data;
  };
  const settle = async (t: any, inv: any) => {
    const { error } = await db.rpc("fin_settle_paid_invoice" as any, { _transaction: t.id, _invoice: inv.id, _bank_account: t.bank_account ?? bankAcc, _counter_account: inv.direction === "aankoop" ? ctl.leveranciers : ctl.klanten, _gross: grossOf(t) ?? undefined });
    if (error) throw new Error(error.message);
  };
  // Eigen rekeningen (55x) herkennen aan hun IBAN, zodat overboekingen daartussen als interne verrekening geboekt worden.
  const normIban = (s: string) => s.replace(/[^A-Z0-9]/gi, "").toUpperCase();
  const ownByIban = new Map<string, string>();
  for (const a of accounts) {
    if (!String(a.number).startsWith("55")) continue;
    const m = String(a.name ?? "").match(/[A-Z]{2}\d{2}[\dA-Z ]{8,30}/i);
    if (m) ownByIban.set(normIban(m[0]), String(a.number));
  }
  // Geeft het eigen grootboeknummer van de tegenrekening bij een overboeking tussen eigen rekeningen.
  const ownTransfer = (t: any) => {
    if (!t.counterparty_account) return undefined;
    const nr = ownByIban.get(normIban(String(t.counterparty_account)));
    return nr && nr !== (t.bank_account ?? bankAcc) ? nr : undefined;
  };
  // Kaartuitbetalingen (Europabank): koppelen op het bruto bedrag uit de mededeling; commissie gaat naar 653000.
  const grossOf = (t: any) => cardGross(t.description, Number(t.amount));
  const effAmt = (t: any) => grossOf(t) ?? Math.abs(Number(t.amount));
  const paidBankDone = (i: any) => Number(i.link?.bank_linked ?? 0);
  const paidRest = (i: any) => Number(i.link?.bank_rest ?? 0);
  const paidInfo = (i: any) => `Klant betaald ${eur(Number(i.link?.customer_paid ?? 0))} · bank gekoppeld ${eur(paidBankDone(i))} · nog bank afletteren ${eur(paidRest(i))}`;
  // Al betaalde factuur koppelen aan (een deel van) een bestaande bankverrichting: altijd via het keuzevenster.
  // Een verschil wordt daar nooit vanzelf weggewerkt, ook geen cent; het betaalde bedrag wijzigt niet.
  const [paidLink, setPaidLink] = useState<{ t: any; inv: any } | null>(null);
  const [diffTarget, setDiffTarget] = useState<DifferenceTarget | null>(null);
  const settlePaidWith = (t: any, inv: any) => { if (paidRest(inv) <= 0.005) return void toast.error("Niets meer af te letteren"); setPaidLink({ t, inv }); };
  const settlePaidMulti = async (t: any, list: any[], amounts: number[]) => {
    if (!confirm(`Bestaande verrichting ${t.tx_date} · ${t.counterparty ?? ""} · ${eur(Number(t.amount))}${grossOf(t) != null ? ` (bruto ${eur(grossOf(t) ?? 0)}, commissie ${eur(r2((grossOf(t) ?? 0) - Math.abs(Number(t.amount))))} naar 653000)` : ""} koppelen aan ${list.length} al betaalde facturen?\n${list.map((i, k) => `${i.counterparty ?? ""} ${i.number}: ${eur(amounts[k] ?? 0)}`).join("\n")}\nAlleen de bankkant wordt geboekt; de betaalde bedragen wijzigen niet.`)) return;
    try { await linkPaidMulti(t, list, amounts); toast.success(`Bank gekoppeld aan ${list.length} betaalde facturen`); refresh(); } catch (e: any) { toast.error(e.message); }
  };
  // Creditnota's hebben een negatief totaal: hun open saldo blijft negatief (anders verdween de afpuntknop).
  const remaining = (i: any) => i.doc_type === "creditnota" ? r2(Math.min(0, total(i) + Number(i.paid_amount ?? 0))) : r2(Math.max(0, total(i) - Number(i.paid_amount ?? 0)));
  // Deelbetaling: betaling kleiner dan het openstaande bedrag, enkel voorstellen bij overeenkomende naam of nummer.
  const partialCands = (t: any) => grossOf(t) == null ? partialInvoiceCandidates(t, open, remaining, effAmt(t)).slice(0, 3) : [];
  // Waar hoort elke nog te verwerken verrichting bij? Verwijzing eerst, kaart alleen via terminaldag en werkbon, nooit op bedrag alleen.
  const matches = useMemo(() => {
    const out = new Map<string, Match<MatchDoc & { row: any }>>();
    if (!linkStatus || !allInv.length) return out;
    const docs = toMatchDocs(allInv, linkStatus);
    const todo = tx.filter((t) => !t.entry_id && !t.matched_purchase_invoice_id && !held.has(t.id) && !ownTransfer(t)).map((t) => ({ ...t, amount: Number(t.amount), gross: t.allocated_amount ? null : grossOf(t) }));
    for (const t of todo) out.set(t.id, matchBankTx(t, docs, todo, booked));
    return out;
  }, [tx, allInv, linkStatus, held, booked, accounts]); // eslint-disable-line react-hooks/exhaustive-deps
  const linkMatch = (t: any, m: Match<MatchDoc & { row: any }>) => {
    const list = m.docs.map((d) => d.row); const first = m.docs[0];
    if (!first) return;
    if (list.length > 1) return m.docs.every((d) => d.paid) ? settlePaidMulti(t, list, m.amounts) : afpunten([t], list);
    if (first.paid) return settlePaidWith(t, first.row);
    return effAmt(t) < first.rest - 0.005 ? partialMatch(t, first.row) : match(t, first.row);
  };
  const partialMatch = async (t: any, inv: any) => {
    const rest = Math.abs(remaining(inv));
    const deel = r2(Math.min(Math.abs(Number(t.amount)), rest));
    if (deel <= 0) return void toast.error("Niets meer af te letteren");
    if (!confirm(`Deelbetaling ${eur(deel)} afletteren op ${inv.counterparty} ${inv.number}?\nVan de factuur blijft ${eur(r2(rest - deel))} open.`)) return;
    try { await reconcile(t, inv); toast.success(`Deelbetaling afgeletterd; ${eur(r2(rest - deel))} blijft open op ${inv.number}`); refresh(); }
    catch (e: any) { toast.error(e.message); }
  };
  const match = async (t: any, inv: any) => {
    const counter = inv.direction === "aankoop" ? ctl.leveranciers : ctl.klanten;
    try {
      await reconcile(t, inv);
      toast.success("Afgeletterd en geboekt"); refresh();
    } catch (e: any) { toast.error(e.message); }
  };
  // Boeking en koppeling zijn twee stappen: mislukt de koppeling, dan wordt de boeking teruggedraaid zodat geen losse boeking achterblijft.
  const linkEntry = async (txId: string, entryId: string) => {
    const { error } = await db.from("fin_bank_tx").update({ entry_id: entryId }).eq("id", txId).is("entry_id", null);
    if (error) { await undoEntry(c, entryId).catch(() => {}); throw new Error(error.message); }
  };
  const book = async (t: any, account: string) => {
    if (t.allocated_amount > 0) return void toast.error('Letter het resterende bedrag verder af via Factuur kiezen.');
    try { const id = await post(c, "bank", t.tx_date, t.description || t.counterparty || "Bankverrichting", null, "bank", t.id, paymentEntry(Number(t.amount), t.bank_account ?? bankAcc, account)); await linkEntry(t.id, id); refresh(); }
    catch (e: any) { toast.error(e.message); }
  };
  const [sel, setSel] = useState<Set<string>>(new Set());
  const bulkBook = async (account: string, label?: string) => {
    const lijst = tx.filter((t) => sel.has(t.id) && !t.entry_id && !t.matched_purchase_invoice_id);
    if (lijst.some((t) => t.allocated_amount > 0)) return void toast.error('Letter gedeeltelijk verwerkte betalingen verder af via Factuur kiezen.');
    if (!confirm(label ? `${lijst.length} verrichtingen tegen elkaar verrekenen via rekening ${account}?` : `${lijst.length} verrichting(en) boeken op rekening ${account}?`)) return;
    let ok = 0, fout = 0;
    for (const t of lijst) {
      const oms = t.description || t.counterparty || "Bankverrichting";
      try { const id = await post(c, "bank", t.tx_date, label ? `${label} · ${oms}` : oms, label ?? null, "bank", t.id, paymentEntry(Number(t.amount), t.bank_account ?? bankAcc, account)); await linkEntry(t.id, id); ok++; }
      catch { fout++; }
    }
    fout ? toast.error(`${ok} geboekt, ${fout} mislukt`) : toast.success(label ? `${ok} verrichtingen verrekend via ${account}` : `${ok} verrichting(en) geboekt op ${account}`);
    setSel(new Set()); refresh();
  };
  // Verrekenen: alle aangevinkte verrichtingen op dezelfde rekening met een gedeeld kenmerk, zodat ze in het dagboek bij elkaar horen.
  const verreken = (account: string) => bulkBook(account, `Verrekening ${new Date().toISOString().slice(0, 10)} #${Math.random().toString(36).slice(2, 6).toUpperCase()}`);
  // Zoeken per klant/leverancier: betalingen en openstaande facturen samen tonen en in één keer afpunten.
  const [zoek, setZoek] = useState("");
  const [selInv, setSelInv] = useState<Set<string>>(new Set());
  const zq = zoek.trim().toLowerCase();
  const vis = tx.filter((t) => !t.entry_id && !t.matched_purchase_invoice_id && (!zq || `${t.counterparty ?? ""} ${t.description ?? ""} ${t.amount} ${t.tx_date} ${Math.abs(Number(t.amount)).toFixed(2).replace(".", ",")}`.toLowerCase().includes(zq))).slice(0, zq ? 1000 : 200);
  const invHits = zq.length >= 2 ? open.filter((i: any) => `${i.counterparty ?? ""} ${i.number ?? ""}`.toLowerCase().includes(zq)) : [];
  const paidHay = (i: any) => `${i.counterparty ?? ""} ${i.number ?? ""} ${i.invoice_date ?? ""} ${total(i).toFixed(2)} ${total(i).toFixed(2).replace(".", ",")} ${paidRest(i).toFixed(2)} ${paidRest(i).toFixed(2).replace(".", ",")}`.toLowerCase();
  const paidHits = zq.length >= 2 ? paidNoTx.filter((i: any) => paidHay(i).includes(zq)) : [];
  const afpunten = async (lijst: any[], facturen: any[]) => {
    if (lijst.length !== 1 || !facturen.length) return void toast.error("Kies één betaling en één of meer facturen.");
    try { await reconcile(lijst[0], facturen); toast.success(facturen.length > 1 ? `${facturen.length} facturen afgeletterd met één betaling` : "Afgeletterd en geboekt"); refresh(); }
    catch (e: any) { toast.error(e.message); }
    setSel(new Set()); setSelInv(new Set());
  };
  // Automatisch afletteren: alleen als verrichting precies één passende factuur heeft én die factuur maar bij één verrichting past.
  const autoBusy = useRef(false); const autoTried = useRef(new Set<string>());
  // Verrichtingen die de beheerder ooit losgekoppeld heeft, nooit meer automatisch koppelen (anders lijkt "Ongedaan maken" niet te werken).
  const { data: undoneTx } = useQuery({ queryKey: ["fin", "bank-undone", c], queryFn: async () => new Set<string>(((await fetchAll((a, b) => db.from("fin_audit").select("entity_id").eq("company_id", c).eq("entity", "bankverrichting").in("action", ["koppeling_ongedaan", "verdeling_ongedaan"]).order("id").range(a, b))) as any[]).map((r) => r.entity_id)), refetchInterval: 30_000 });
  // Geschiedenis van handmatig geboekte verrichtingen (zonder factuur): leert vaste kosten per tegenpartij.
  const { data: bankHistory } = useQuery({ queryKey: ["fin", "bank-history", c], queryFn: async () => {
    const booked = tx.filter((t) => t.entry_id && !t.matched_invoice_id && !t.matched_purchase_invoice_id && !t.allocated_amount);
    const ids = booked.map((t) => t.entry_id);
    const lines: any[] = [];
    for (let i = 0; i < ids.length; i += 200) lines.push(...(((await db.from("fin_journal_lines").select("entry_id,account").in("entry_id", ids.slice(i, i + 200))).data) ?? []));
    const byEntry = new Map<string, string[]>();
    for (const l of lines) if (!String(l.account).startsWith("55")) byEntry.set(l.entry_id, [...new Set([...(byEntry.get(l.entry_id) ?? []), String(l.account)])]);
    return booked.map((t): BankHistory => ({ counterparty: t.counterparty, counterparty_account: t.counterparty_account, amount: Number(t.amount), accounts: byEntry.get(t.entry_id) ?? [] }));
  }, enabled: tx.length > 0 });
  useEffect(() => {
    if (autoBusy.current || !accounts.length || !tx.length || !undoneTx || !bankHistory || !linkStatus || !allInv.length) return;
    undoneTx.forEach((id) => autoTried.current.add(id));
    // Overboekingen tussen eigen rekeningen (bv. 550200 → 550700) altijd meteen intern verrekenen.
    const transfers = tx.filter((t) => !t.entry_id && !t.review_only && !t.matched_purchase_invoice_id && !t.allocated_amount && !autoTried.current.has(t.id) && ownTransfer(t));
    if (transfers.length) {
      transfers.forEach((t) => autoTried.current.add(t.id));
      autoBusy.current = true;
      (async () => {
        let n = 0;
        for (const t of transfers) {
          try { const id = await post(c, "bank", t.tx_date, `Overboeking eigen rekening · ${t.description || t.counterparty || ""}`.trim(), null, "bank", t.id, paymentEntry(Number(t.amount), t.bank_account ?? bankAcc, ownTransfer(t)!)); await linkEntry(t.id, id); n++; }
          catch { /* blijft open voor handmatige boeking */ }
        }
        if (n) toast.success(`${n} overboeking(en) tussen eigen rekeningen verrekend`);
        autoBusy.current = false; refresh();
      })();
      return;
    }
    if (!open.length && !paidNoTx.length) return;
    const todo = tx.filter((t) => !t.entry_id && !t.review_only && !held.has(t.id) && !t.matched_purchase_invoice_id && !t.allocated_amount && !ownTransfer(t));
    const fresh = (t: any) => !autoTried.current.has(t.id);
    const used = new Set<string>();
    const sure = todo.flatMap((t) => { const m = fresh(t) ? matches.get(t.id) : undefined; const d = m?.verdict === "auto" && m.docs.length === 1 ? m.docs[0] : undefined; if (!d || used.has(d.id)) return []; used.add(d.id); return [[t, d] as const]; });
    // Vaste kosten: geen passende factuur, geen open factuur op naam van deze partij, en eerdere boekingen altijd op dezelfde rekening.
    const taken = new Set(sure.map(([t]) => t.id));
    const evidence = (t: any) => !!matches.get(t.id)?.docs.length || (Number(t.amount) > 0 && structuredReferences(t.description).length > 0);
    const sameAmount = (t: any) => [...open, ...paidNoTx].some((i: any) => (Number(t.amount) < 0) === docExpectsOutgoing(i) && Math.abs((i.status === "betaald" ? paidRest(i) : Math.abs(remaining(i))) - effAmt(t)) < 0.005);
    const hasOpenFor = (t: any) => open.some((i: any) => (Number(t.amount) < 0) === docExpectsOutgoing(i) && partyMatches(t.counterparty ?? "", i.counterparty ?? "", i.number));
    const sureFixed = todo.filter((t) => fresh(t) && !taken.has(t.id) && !isCardTx(t) && !evidence(t) && !sameAmount(t) && !hasOpenFor(t))
      .map((t) => [t, learnedAccount(bankHistory, t)] as const).filter((x): x is readonly [any, string] => !!x[1]);
    sure.forEach(([t]) => autoTried.current.add(t.id));
    sureFixed.forEach(([t]) => autoTried.current.add(t.id));
    if (!sure.length && !sureFixed.length) return;
    autoBusy.current = true;
    (async () => {
      let n = 0;
      for (const [t, d] of sure) { try { if (d.paid) await settle(t, d.row); else await reconcile(t, d.row); n++; } catch { /* blijft manueel te verwerken */ } }
      for (const [t, account] of sureFixed) {
        try { const id = await post(c, "bank", t.tx_date, `Automatisch (vaste kost) · ${t.description || t.counterparty || "Bankverrichting"}`, null, "bank", t.id, paymentEntry(Number(t.amount), t.bank_account ?? bankAcc, account)); await linkEntry(t.id, id); n++; }
        catch { /* blijft manueel */ }
      }
      if (n) toast.success(`${n} betalingen automatisch afgeletterd`);
      await refresh();
      autoBusy.current = false;
    })();
  }, [tx, open, paidNoTx, accounts.length, undoneTx, bankHistory, matches]); // eslint-disable-line react-hooks/exhaustive-deps
  // Factuurinfo bij afgeletterde verrichtingen + wachtrekening (499000) voor verrichtingen zonder factuur.
  const WACHT = "499000";
  const { data: appPurchases = [] } = useQuery({ queryKey: ['fin', 'app-purchase-bank', c], queryFn: async () => {
    const { data: company, error } = await db.from('companies').select('name').eq('id', c).single();
    if (error) throw error;
    if (String(company.name).trim().toLowerCase() !== 'riory bv') return [];
    const [rows, claims, allocations] = await Promise.all([
      fetchAll<any>((a, b) => db.from('purchase_invoices').select('*').order('id').range(a, b)),
      fetchAll<any>((a, b) => db.from('ponto_reconciliations').select('purchase_invoice_id,amount').not('purchase_invoice_id', 'is', null).order('transaction_key').range(a, b)),
      fetchAll<any>((a, b) => db.from('fin_bank_allocations').select('purchase_invoice_id,amount').eq('company_id', c).not('purchase_invoice_id', 'is', null).order('id').range(a, b)),
    ]);
    return purchaseBankChoices(rows, [...claims, ...allocations.map((a) => ({ ...a, amount: -Number(a.amount) }))]);
  } });
  const invoiceChoices = [...appPurchases, ...allInv];
  const { data: bankReferences = [] } = useQuery({ queryKey: ['fin', 'bank-invoice-references', c], queryFn: async () => fetchAll<any>((a, b) => db.from('fin_journal_entries').select('reference').eq('company_id', c).eq('source', 'bank').not('reference', 'is', null).order('id').range(a, b)) });
  const reconciledNumbers = new Set(bankReferences.flatMap((r) => String(r.reference).split(',').map((number) => number.trim())));
  const reconciled = (i: any) => isInvoiceReconciled(i, total(i), tx.some((t) => i.purchase_id ? t.matched_purchase_invoice_id === i.purchase_id : t.matched_invoice_id === i.id) || (!i.purchase_id && !!i.number && reconciledNumbers.has(i.number)));
  const [manualTx, setManualTx] = useState<any>(null);
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [manualInvoiceId, setManualInvoiceId] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [splitAmounts, setSplitAmounts] = useState<Record<string, string>>({});
  const splitInvoices = invoiceChoices.filter((i) => splitAmounts[i.id] !== undefined);
  const splitSummary = bankSplitSummary(Number(manualTx?.amount ?? 0), splitInvoices.map((i) => parseAmount(splitAmounts[i.id]) ?? NaN));
  // Al betaalde factuur met bank-rest: te koppelen voor die rest (alleen bankkant); anders het openstaande saldo.
  const paidOnly = (i: any) => !i.purchase_id && i.status === 'betaald' && i.doc_type === 'factuur';
  const linkable = (i: any) => paidOnly(i) ? bankRestOf(i) : docOpenAmount(i, total(i));
  const splitError = splitInvoices.some((i) => (Number(manualTx?.amount) < 0) !== docExpectsOutgoing(i) || (i.purchase_id && !['goedgekeurd','betaling_klaargezet'].includes(i.status)) || (parseAmount(splitAmounts[i.id]) ?? 0) > linkable(i) + 0.005);
  const cardGrossManual = manualTx ? grossOf(manualTx) : null;
  const cardSplitOk = cardGrossManual != null && splitInvoices.length >= 1 && (splitInvoices.length > 1 || splitInvoices.every((i) => paidOnly(i))) && Math.abs(splitInvoices.reduce((s2, i) => s2 + (paidOnly(i) ? bankRestOf(i) : total(i) - Number(i.paid_amount ?? 0)), 0) - cardGrossManual) < 0.005;
  const linkSplit = async () => {
    if (!manualTx || manualBusy) return;
    // Kaartuitbetaling (Europabank): facturen volledig op het bruto bedrag uit de mededeling, rest naar bankkosten.
    const gross = grossOf(manualTx);
    if (gross != null && splitInvoices.length >= 1 && (splitInvoices.length > 1 || splitInvoices.every((i) => paidOnly(i))) && Math.abs(splitInvoices.reduce((s2, i) => s2 + (paidOnly(i) ? bankRestOf(i) : total(i) - Number(i.paid_amount ?? 0)), 0) - gross) < 0.005) {
      if (!confirm(`${splitInvoices.length} facturen volledig afletteren op bruto ${eur(gross)}; ${eur(r2(gross - Math.abs(Number(manualTx.amount))))} commissie naar 653000 Bankkosten.`)) return;
      setManualBusy(true);
      try { if (splitInvoices.every((i) => paidOnly(i))) await linkPaidMulti(manualTx, splitInvoices, splitInvoices.map((i) => bankRestOf(i))); else await reconcile(manualTx, splitInvoices); toast.success(`${splitInvoices.length} facturen afgeletterd op bruto ${eur(gross)}`); setManualTx(null); setSplitAmounts({}); await refresh(); }
      catch (error) { toast.error(error instanceof Error ? error.message : 'Afletteren mislukt'); }
      finally { setManualBusy(false); }
      return;
    }
    if (!splitSummary.valid || splitError) return;
    if (!confirm(`${eur(splitSummary.sum)} afletteren over ${splitInvoices.length} facturen; ${eur(splitSummary.difference)} blijft open.\n${splitInvoices.map((i) => `${i.counterparty} ${i.number}: ${eur(parseAmount(splitAmounts[i.id]) ?? 0)}${paidOnly(i) ? ' (klant betaalde al — alleen bankkant, betaald bedrag wijzigt niet)' : ''}`).join('\n')}`)) return;
    setManualBusy(true);
    try {
      const { error } = await db.rpc(manualTx.waiting ? 'fin_allocate_waiting_bank' : 'fin_split_bank_payment', { _transaction: manualTx.id, _allocations: splitInvoices.map((i) => ({ type: i.purchase_id ? 'purchase' : paidOnly(i) ? 'paid' : 'finance', id: i.purchase_id ?? i.id, amount: parseAmount(splitAmounts[i.id]) })) });
      if (error) throw new Error(error.message);
      toast.success(`${eur(splitSummary.sum)} afgeletterd; ${eur(splitSummary.difference)} blijft open`);
      setManualTx(null); setSplitAmounts({}); await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Verdelen mislukt'); }
    finally { setManualBusy(false); }
  };
  const manualInvoice = invoiceChoices.find((i) => i.id === manualInvoiceId);
  const rawManualPreview = manualInvoice && manualTx && manualInvoice.doc_type !== 'creditnota' ? manualBankPreview(manualInvoice.direction, total(manualInvoice), Number(manualInvoice.paid_amount ?? 0), Number(manualTx.amount)) : null;
  const manualPreview = manualTx?.waiting ? null : rawManualPreview && manualInvoice?.purchase_id && !['goedgekeurd', 'betaling_klaargezet', 'betaald'].includes(manualInvoice.status) ? { ...rawManualPreview, error: 'Controleer en keur de aankoopfactuur eerst goed.' } : rawManualPreview;
  const linkManual = async () => {
    if (!manualTx || !manualInvoice || !manualPreview || manualPreview.error || manualBusy) return;
    if (!confirm(`${manualPreview.mode === 'refund' ? 'Terugstorting' : 'Betaling'} ${eur(Number(manualTx.amount))} koppelen aan ${manualInvoice.counterparty} ${manualInvoice.number}?${manualPreview.mode === 'overpayment' ? ` Teveel betaald: ${eur(manualPreview.overpaid)}.` : ''}`)) return;
    setManualBusy(true);
    try {
      if (manualInvoice.purchase_id) {
        const { error } = await db.rpc('fin_link_purchase_bank', { _transaction: manualTx.id, _purchase: manualInvoice.purchase_id, _mode: manualPreview.mode });
        if (error) throw new Error(error.message);
      } else if (manualPreview.mode !== 'payment') {
        const { error } = await db.rpc('fin_link_manual_bank', { _transaction: manualTx.id, _invoice: manualInvoice.id, _mode: manualPreview.mode });
        if (error) throw new Error(error.message);
      } else if (manualInvoice.status === 'betaald' && manualInvoice.direction === 'verkoop' && linkStatus?.get(manualInvoice.id)) {
        // Al betaalde verkoopfactuur: via het keuzevenster, zodat een verschil nooit stil verdwijnt.
        setPaidLink({ t: manualTx, inv: { ...manualInvoice, link: linkStatus.get(manualInvoice.id) } }); setManualTx(null); return;
      } else if (manualInvoice.status === 'betaald') await settle(manualTx, manualInvoice);
      else await reconcile(manualTx, manualInvoice);
      toast.success(manualPreview.mode === 'refund' ? 'Terugstorting gekoppeld; factuur blijft betaald' : 'Betaling gekoppeld en geboekt');
      setManualTx(null); await refresh();
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Koppelen mislukt'); }
    finally { setManualBusy(false); }
  };
  const invById = useMemo(() => new Map<string, any>(allInv.map((i: any) => [i.id, i])), [allInv]);
  const { data: wachtLines = [] } = useQuery({ queryKey: ["fin", "wacht", c], queryFn: async () => (await fetchAll((a, b) => db.from("fin_journal_lines").select("entry_id").eq("company_id", c).eq("account", WACHT).order("id").range(a, b))) as any[] });
  const { data: herEntries = [] } = useQuery({ queryKey: ["fin", "wacht-her", c], queryFn: async () => (await fetchAll((a, b) => db.from("fin_journal_entries").select("source_ref").eq("company_id", c).eq("source", "wacht").order("id").range(a, b))) as any[] });
  const wachtEntry = useMemo(() => new Set(wachtLines.map((l: any) => l.entry_id)), [wachtLines]);
  const herDone = useMemo(() => new Set(herEntries.map((e: any) => e.source_ref)), [herEntries]);
  const wachtIds = useMemo(() => new Set(tx.filter((t) => t.entry_id && !t.matched_invoice_id && wachtEntry.has(t.entry_id) && !herDone.has(t.id)).map((t) => t.id)), [tx, wachtEntry, herDone]);
  const wachtTx = tx.filter((t) => wachtIds.has(t.id) && Math.abs(t.original_amount) - t.allocated_amount > 0.005).map((t) => ({ ...t, amount: Math.sign(t.original_amount) * r2(Math.abs(t.original_amount) - t.allocated_amount) }));
  const herboek = async (t: any, account: string) => {
    if (account === WACHT) return;
    if (t.allocated_amount > 0) return void toast.error('Letter het resterende bedrag verder af via Factuur kiezen.');
    if (!confirm(`${eur(Number(t.amount))} van wachtrekening doorboeken naar ${account}?`)) return;
    try { await post(c, "divers", t.tx_date, `Uit wachtrekening · ${t.counterparty ?? t.description ?? ""}`.trim(), null, "wacht", t.id, paymentEntry(Number(t.amount), WACHT, account)); toast.success(`Doorgeboekt naar ${account}`); refresh(); }
    catch (e: any) { toast.error(e.message); }
  };
  const [zoekOpen, setZoekOpen] = useState("");
  const [zoekPaid, setZoekPaid] = useState("");
  const [betaalOpen, setBetaalOpen] = useState<string | null>(null);
  const [betaalZoek, setBetaalZoek] = useState<Record<string, string>>({});
  const paidOpen = paidNoTx.filter((i: any) => paidRest(i) > 0.005);
  // Rest die exact gelijk is aan een al geboekt, nog niet gekoppeld verschil: alleen de koppeling ontbreekt.
  const smallDiffs = useMemo(() => !linkStatus ? [] : paidAll.flatMap((i: any) => { const st = linkStatus.get(i.id); const amount = st && i.direction === "verkoop" ? bookedRest(st, booked.map((b) => b.amount)) : 0; return st && amount ? [{ i, st, amount }] : []; }), [paidAll, linkStatus, booked]);
  // Cash van de werkbon: apart, geen bankrest.
  const cashOpen = useMemo(() => !linkStatus ? [] : paidAll.flatMap((i: any) => { const st = linkStatus.get(i.id); return st && !st.historic && !st.uncertain && st.cash_rest > 0.005 ? [{ i, st }] : []; }), [paidAll, linkStatus]);
  const { data: diffs = [] } = useQuery({ queryKey: ["fin", "payment-differences", c], queryFn: async () => (await db.from("fin_payment_differences").select("*, fin_invoices(number, counterparty)").eq("company_id", c).order("created_at", { ascending: false }).limit(200)).data ?? [] });
  const releaseDiff = async (d: any) => {
    if (!confirm(`Koppeling van betalingsverschil ${eur(Number(d.amount))} met ${d.fin_invoices?.number ?? "de factuur"} losmaken?\nDe bestaande boeking blijft staan; het bedrag staat weer als nog af te letteren.`)) return;
    const { error } = await db.rpc("fin_release_payment_difference", { _difference: d.id });
    if (error) return void toast.error(error.message);
    toast.success("Betalingsverschil losgekoppeld"); refresh();
  };
  const linkCashDeposit = async (t: any, i: any, st: BankLinkStatus) => {
    const deel = r2(Math.min(Math.abs(Number(t.amount)), st.cash_rest));
    if (!confirm(`Storting ${t.tx_date} · ${t.counterparty ?? ""} · ${eur(Number(t.amount))} koppelen aan de cash van ${i.counterparty ?? ""} ${i.number} voor ${eur(deel)}?\nAlleen de bestaande bankverrichting wordt geboekt; het betaalde bedrag wijzigt niet.`)) return;
    const { error } = await db.rpc("fin_split_bank_payment", { _transaction: t.id, _allocations: [{ type: "paid_cash", id: i.id, amount: deel }] });
    if (error) return void toast.error(error.message);
    toast.success("Cashstorting gekoppeld"); refresh();
  };
  const [zoekVerwerkt, setZoekVerwerkt] = useState("");
  const zo = zoekOpen.trim().toLowerCase();
  const openVis = open.filter((i: any) => !zo || `${i.counterparty ?? ""} ${i.number ?? ""}`.toLowerCase().includes(zo)).slice(0, 300);
  return (
    <div className="space-y-3">
      <BankInvoiceLinkDialog
        open={!!manualTx}
        onOpenChange={(value) => { if (!value && !manualBusy) { setManualTx(null); setSplitAmounts({}); } }}
        description={manualTx ? `${manualTx.tx_date} · ${manualTx.counterparty ?? ''} · ${eur(Number(manualTx.amount))}` : ''}
        search={<Input className="shrink-0" aria-label="Zoek te koppelen factuur" placeholder="Zoek op factuurnummer, klant of leverancier…" value={invoiceSearch} onChange={(e) => setInvoiceSearch(e.target.value)} />}
        results={<>{invoiceChoices.filter((i) => {
          if (i.doc_type !== 'factuur' && i.doc_type !== 'creditnota') return false;
          const q = invoiceSearch.trim().toLowerCase();
          if (!q) return true;
          const openAmt = linkable(i);
          const tot = Math.abs(total(i));
          return `${i.number ?? ''} ${i.counterparty ?? ''} ${i.invoice_date ?? ''} ${i.doc_type === 'creditnota' ? 'creditnota cn' : ''} ${openAmt.toFixed(2)} ${openAmt.toFixed(2).replace('.', ',')} ${tot.toFixed(2)} ${tot.toFixed(2).replace('.', ',')}`.toLowerCase().includes(q);
        }).sort((a, b) => {
          const txAmt = Number(manualTx?.amount ?? 0);
          const rank = (i: any) => {
            const openAmt = linkable(i);
            const dirOk = (txAmt < 0) === docExpectsOutgoing(i);
            if (dirOk && openAmt > 0.005 && Math.abs(openAmt - Math.abs(txAmt)) < 0.005) return 0;
            if (dirOk && openAmt > 0.005) return 1;
            if (openAmt > 0.005) return 2;
            return 3;
          };
          const diff = rank(a) - rank(b);
          return diff !== 0 ? diff : String(b.invoice_date).localeCompare(String(a.invoice_date));
        }).map((i) => <label key={i.id} className="flex cursor-pointer items-start gap-2 border-b border-border py-2 text-sm">
          <input type="checkbox" name="manual-invoice" value={i.id} checked={splitAmounts[i.id] !== undefined} onChange={(e) => { const checked = e.target.checked; setSplitAmounts((current) => { const next = { ...current }; if (checked) { const available = Math.max(0, r2(Math.abs(Number(manualTx?.amount ?? 0)) - Object.values(current).reduce((sum, value) => sum + (parseAmount(value) ?? 0), 0))); next[i.id] = String(Math.min(available, linkable(i))); } else delete next[i.id]; const ids = Object.keys(next); setManualInvoiceId(ids.length === 1 ? ids[0] ?? '' : ''); return next; }); }} className="mt-1" />
          <span className="min-w-0 flex-1 break-words">{i.number} · {i.counterparty}<span className="block text-xs text-muted-foreground">{i.invoice_date} · {i.purchase_id ? 'aankoop uit deze app' : i.direction}{i.doc_type === 'creditnota' ? ' · creditnota' : ''} · {i.status}</span>{(() => { const st = !i.purchase_id && i.doc_type === 'factuur' ? linkStatus?.get(i.id) : undefined; const shown = st && st.customer_paid > 0.005; const ok = shown ? bankLinkState(st) === 'bank_afgeletterd' : reconciled(i); return <>{shown && <Badge variant="outline" className="mr-1 mt-1 border-success/30 bg-success/10 text-success">{i.status === 'betaald' ? 'Betaald door klant' : 'Deels betaald door klant'}</Badge>}<Badge variant="outline" className={ok ? 'mt-1 border-success/30 bg-success/10 text-success' : 'mt-1 border-warning/30 bg-warning/10 text-foreground'}>{shown ? bankLinkLabel(st) : ok ? 'Afgeletterd' : 'Niet afgeletterd'}</Badge></>; })()}</span>
          <span className="shrink-0 text-right">{eur(total(i))}{(() => { const st = !i.purchase_id && i.doc_type === 'factuur' ? linkStatus?.get(i.id) : undefined; return st && st.customer_paid > 0.005 ? <span className="block text-xs text-muted-foreground">Klant betaald {eur(st.customer_paid)}<br />Bank gekoppeld {eur(st.bank_linked)}{i.status !== 'betaald' ? <><br />Nog open {eur(docOpenAmount(i, total(i)))}</> : null}</span> : <span className="block text-xs text-muted-foreground">Betaald {eur(Number(i.paid_amount ?? 0))} · nog open {eur(docOpenAmount(i, total(i)))}</span>; })()}</span>
        </label>)}</>}
        selection={splitInvoices.length >= 1 && manualPreview?.mode !== 'refund' ? <div className="max-h-[28dvh] shrink-0 space-y-2 overflow-y-auto overscroll-contain border-t border-border pt-3 sm:max-h-none sm:overflow-visible">
          {splitInvoices.map((i) => <div key={i.id} className="flex items-center justify-between gap-2 text-sm"><span className="min-w-0 break-words">{i.counterparty} · {i.number}</span><Input className="w-28 shrink-0" aria-label={`Bedrag voor ${i.counterparty} ${i.number}`} inputMode="decimal" value={splitAmounts[i.id]} onChange={(e) => setSplitAmounts((current) => ({ ...current, [i.id]: e.target.value }))} /></div>)}
          <p className="text-sm">Toegekend {eur(splitSummary.sum)} · nog af te letteren {eur(splitSummary.difference)}</p>
          {splitError && <p className="text-sm text-destructive">Kies passende facturen en overschrijd het openstaande bedrag niet.</p>}
        </div> : undefined}
        refund={manualPreview?.mode === 'refund' ? <div className="text-sm" aria-live="polite">{manualPreview.error ? <p className="text-destructive">{manualPreview.error}</p> : <p>Terugstorting — factuur blijft betaald</p>}</div> : undefined}
        actions={<><Button variant="outline" disabled={manualBusy} onClick={() => { setManualTx(null); setSplitAmounts({}); }}>Annuleren</Button>{manualPreview?.mode !== 'refund' ? <Button disabled={(!cardSplitOk && (!splitSummary.valid || splitError)) || manualBusy} onClick={linkSplit}>{manualBusy ? 'Afletteren…' : cardSplitOk ? `Afletteren op bruto ${eur(cardGrossManual ?? 0)}` : 'Toegekend bedrag afletteren'}</Button> : <Button disabled={!!manualPreview.error || manualBusy || manualTx?.allocated_amount > 0} onClick={linkManual}>{manualBusy ? 'Koppelen…' : 'Terugstorting koppelen'}</Button>}</>}
      />
      <AccountList accounts={accounts} />
      <Link to="/facturen"><Button size="sm" variant="outline">Naar facturen</Button></Link>
      {standalone && <div className="flex flex-wrap gap-2" role="group" aria-label="Bankbron">
        <Button variant={source === "ponto" ? "default" : "outline"} aria-pressed={source === "ponto"} onClick={() => setSource("ponto")}>Ponto</Button>
        <Button variant={source === "coda" ? "default" : "outline"} aria-pressed={source === "coda"} onClick={() => setSource("coda")}>CODA-upload</Button>
      </div>}
      {(!standalone || source === "ponto") && <PontoCard c={c} bankAcc={bankAcc} onDone={refresh} />}
      {standalone && source === "coda" && <Card title="CODA-bankuittreksel">
        <div className="flex flex-wrap items-end gap-3">
          <label className="space-y-1 text-sm">Boekhoudrekening<Input list="fin-accounts" className="w-40" value={bankAcc} onChange={(e) => setBankAcc(e.target.value)} /></label>
          <Button variant="outline" onClick={() => codaInput.current?.click()}>CODA-bestand kiezen</Button>
          <input ref={codaInput} type="file" accept=".cod,.coda,.txt" aria-label="CODA-bankuittreksel" className="hidden" onChange={(e) => { const file = e.target.files?.[0]; if (file) void onCodaFile(file).catch(() => toast.error("CODA-bestand kon niet worden ingelezen")); e.target.value = ""; }} />
        </div>
      </Card>}
      {(!standalone || source === "ponto") && <PontoReceiptImport companyId={c} docs={allInv} linkStatus={linkStatus} booked={booked} onDone={refresh} />}
      <CardFeeReport companyId={c} />
      <Card title={`Spaarrekening inladen (${SAVINGS_ACCOUNT})`}>
        <SavingsDropZone onFile={onSavingsFile} />
        <p className="mt-1 text-xs text-muted-foreground">Uittreksel van de spaarrekening; alle verrichtingen worden op rekening {SAVINGS_ACCOUNT} ingelezen. Dubbels worden genegeerd.</p>
      </Card>
      <Card title="Bankuittreksels importeren">
        <div className="flex flex-wrap items-center gap-2">
          <Input list="fin-accounts" className="w-32" value={bankAcc} onChange={(e) => setBankAcc(e.target.value)} />
          <label className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-sm">CSV/Excel kiezen<input type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} /></label>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">Exporteer bij je bank (KBC, BNP, Belfius…) als CSV. Kolommen datum, bedrag, tegenpartij en mededeling worden herkend.</p>
      </Card>
      <CustomerCreditsWorklist onChanged={refresh} />
      <Card title={`Te verwerken (${tx.filter((t) => !t.entry_id).length})`}>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Input className="max-w-sm" placeholder="Zoek klant of leverancier (naam, mededeling, bedrag)…" value={zoek} onChange={(e) => { setZoek(e.target.value); setSel(new Set()); setSelInv(new Set()); }} />
          {zoek && <><span className="text-xs text-muted-foreground">{vis.length} betaling(en) gevonden</span><Button size="sm" variant="outline" onClick={() => setSel(new Set(vis.map((t) => t.id)))}>Alle gevonden selecteren</Button><Button size="sm" variant="ghost" onClick={() => { setZoek(""); setSel(new Set()); setSelInv(new Set()); }}>Wissen</Button></>}
        </div>
        {zoek.trim().length >= 2 && (() => {
          const s = tx.filter((t) => sel.has(t.id) && !t.entry_id);
          const somTx = r2(s.reduce((a, t) => a + Number(t.amount), 0));
          const gekozen = invHits.filter((i: any) => selInv.has(i.id));
          const somInv = r2(gekozen.reduce((a: number, i: any) => a + (i.direction === "aankoop" ? -1 : 1) * remaining(i), 0));
          const verschil = r2(somTx - somInv);
          return (
            <div className="mb-2 rounded border border-border p-2 text-sm">
              <div className="mb-1 font-medium">Openstaande facturen ({invHits.length})</div>
              {invHits.length === 0 ? <p className="text-xs text-muted-foreground">Geen openstaande facturen voor deze zoekterm.</p> : (
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {invHits.map((i: any) => (
                    <label key={i.id} className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-2"><input type="checkbox" checked={selInv.has(i.id)} onChange={() => setSelInv((x) => { const n = new Set(x); n.has(i.id) ? n.delete(i.id) : n.add(i.id); return n; })} />{i.invoice_date} · {i.counterparty} {i.number} <span className="text-xs text-muted-foreground">{i.direction === "aankoop" ? "aankoop" : "verkoop"}{i.doc_type === "creditnota" ? " · creditnota" : ""}</span></span>
                      <span>{eur(remaining(i))}</span>
                    </label>
                  ))}
                </div>
              )}
              {paidHits.length > 0 && <div className="mt-2 border-t border-border pt-2">
                <div className="mb-1 font-medium">Betaald door klant, bank nog af te letteren ({paidHits.length})</div>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {paidHits.map((i: any) => <div key={i.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 break-words">{i.invoice_date} · {i.counterparty} {i.number}<span className="block text-xs text-muted-foreground">{paidInfo(i)}</span></span>
                    <Button size="sm" variant="outline" disabled={s.length !== 1} title={s.length !== 1 ? "Vink eerst precies één betaling aan" : undefined} onClick={() => { const t = s[0]; if (t) void settlePaidWith(t, i); }}>Bank koppelen met gekozen betaling</Button>
                  </div>)}
                </div>
              </div>}
              {(s.length > 0 || gekozen.length > 0) && (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2">
                  <span>Betalingen {eur(somTx)} · facturen {eur(somInv)}</span>
                  <span className={Math.abs(verschil) < 0.01 ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>{Math.abs(verschil) < 0.01 ? "Sluit exact" : `Verschil ${eur(verschil)} blijft openstaan`}</span>
                  <Button size="sm" disabled={s.length !== 1 || gekozen.length < 1} onClick={() => afpunten(s, gekozen)}>{gekozen.length > 1 ? `Afpunten (${gekozen.length} facturen)` : "Afpunten"}</Button>
                </div>
              )}
            </div>
          );
        })()}
        {(() => {
          const zicht = vis;
          const alle = zicht.length > 0 && zicht.every((t) => sel.has(t.id));
          return (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded border border-border p-2 text-sm">
              <label className="flex items-center gap-1"><input type="checkbox" checked={alle} onChange={() => setSel(alle ? new Set() : new Set(zicht.map((t) => t.id)))} /> Alles selecteren</label>
              <span className="text-muted-foreground">{sel.size} geselecteerd{sel.size ? ` · ${eur(r2(tx.filter((t) => sel.has(t.id)).reduce((a, t) => a + Number(t.amount), 0)))}` : ""}</span>
              {sel.size > 0 && <><span className="ml-auto">Boek selectie op:</span><AccountPicker accounts={accounts} onPick={(a) => bulkBook(a)} /><Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>Wissen</Button></>}
              {(() => {
                const s = tx.filter((t) => sel.has(t.id) && !t.entry_id);
                const som = r2(s.reduce((a, t) => a + Number(t.amount), 0));
                const beide = s.some((t) => Number(t.amount) < 0) && s.some((t) => Number(t.amount) > 0);
                if (s.length < 2 || !beide) return null;
                return <div className="flex w-full flex-wrap items-center gap-2 border-t border-border pt-2">
                  <span className="font-medium">Tegen elkaar verrekenen via:</span>
                  <AccountPicker accounts={accounts} onPick={(a) => verreken(a)} />
                  <span className={Math.abs(som) < 0.01 ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>{Math.abs(som) < 0.01 ? "Heffen elkaar volledig op" : `Verschil ${eur(som)} blijft op deze rekening staan`}</span>
                </div>;
              })()}
            </div>
          );
        })()}
        <div className="max-h-[60dvh] space-y-2 overflow-y-auto">
          {vis.map((t) => {
            const amt = Number(t.amount);
            const hold = held.get(t.id);
            const m = hold || ownTransfer(t) ? undefined : matches.get(t.id);
            const found = !!m?.docs.length;
            // Uitgaand zonder enige verwijzing: een open document met exact dit bedrag mag je kiezen, maar staat er als onbewezen bij.
            const sameAmount = amt < 0 && m?.noEvidence ? open.filter((i: any) => docExpectsOutgoing(i) && Math.abs(Math.abs(remaining(i)) - effAmt(t)) < 0.005).slice(0, 3) : [];
            return (
              <div key={t.id} data-testid={`bank-tx-${t.id}`} className="rounded border border-border p-2 text-sm">
                <div className="flex justify-between gap-2"><label className="flex items-start gap-2"><input type="checkbox" className="mt-1" disabled={!!hold} checked={sel.has(t.id)} onChange={() => setSel((s) => { const n = new Set(s); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; })} /><span>{t.tx_date} · {t.counterparty}{t.counterparty_account ? <span className="text-xs text-muted-foreground"> · {t.counterparty_account}</span> : null} {t.bank_account ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{t.bank_account}</span> : null} <span className="text-xs text-muted-foreground">{t.description}</span></span></label><span className={amt < 0 ? "text-destructive" : ""}>{eur(amt)}</span></div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {t.review_only && <Badge variant="outline" className="border-warning/30 bg-warning/10 text-foreground">Ter controle klaargezet · wordt nooit vanzelf geboekt</Badge>}
                  {!!t.allocated_amount && <span className="w-full text-xs text-muted-foreground">Oorspronkelijk {eur(t.original_amount)} · afgeletterd {eur(t.allocated_amount)} · nog open {eur(Math.abs(amt))}</span>}
                  {hold && <p className="w-full rounded border border-warning/30 bg-warning/10 p-2 text-xs"><strong>In betwisting: {eur(Number(hold.disputed))}</strong> (bruto {eur(Number(hold.gross))}, factuur {eur(Number(hold.linked))}{Number(hold.fee) > 0 ? `, commissie ${eur(Number(hold.fee))} nog niet geboekt` : ""}). Dit bedrag staat op geen enkele rekening en kan niet geboekt worden tot je de betwisting opheft.</p>}
                  {m && found && <Button size="sm" variant="outline" className="h-auto whitespace-normal text-left" onClick={() => linkMatch(t, m)}>{m.docs[0]?.paid ? "Bank koppelen" : "Afletteren"}: {m.docs.map((d) => `${d.counterparty ?? ""} ${d.number ?? ""}`).join(" + ")} · {m.label}</Button>}
                  {m && !found && <p className="w-full text-xs text-muted-foreground">{m.label}</p>}
                  {m?.noEvidence && partialCands(t).map((i: any) => <Button key={i.id} size="sm" variant="outline" onClick={() => partialMatch(t, i)}>Deelbetaling: {i.counterparty} {i.number} · nog open {eur(remaining(i))}</Button>)}
                  {sameAmount.map((i: any) => <Button key={i.id} size="sm" variant="outline" className="h-auto whitespace-normal text-left" onClick={() => match(t, i)}>Alleen het bedrag is gelijk, controleer eerst: {i.counterparty} {i.number}</Button>)}
                  {!hold && <>
                  <Button size="sm" variant="outline" onClick={() => { setManualTx(t); setInvoiceSearch(''); setManualInvoiceId(''); setSplitAmounts({}); }}>Factuur kiezen</Button>
                  <AccountPicker accounts={accounts} onPick={(nr) => book(t, nr)} />
                  {!found && <Button size="sm" variant="ghost" onClick={() => book(t, WACHT)}>Naar wachtrekening</Button>}</>}
                </div>
              </div>
            );
          })}
        </div>
      </Card>
      <Card title={`Wachtrekening ${WACHT} – verrichtingen zonder factuur (${wachtTx.length} · ${eur(r2(wachtTx.reduce((a, t) => a + Number(t.amount), 0)))})`}>
        {wachtTx.length === 0 ? <p className="text-xs text-muted-foreground">Niets geparkeerd. Gebruik "Naar wachtrekening" bij een verrichting zonder factuur.</p> : (
          <div className="max-h-[50dvh] space-y-1 overflow-y-auto text-sm">
            <p className="text-xs text-muted-foreground">Deze bedragen mogen blijven staan tot de factuur er is, of je boekt ze door naar de juiste rekening.</p>
            {wachtTx.map((t) => (
              <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-2">
                <span>{t.tx_date} · {t.counterparty}{t.counterparty_account ? <span className="text-xs text-muted-foreground"> · {t.counterparty_account}</span> : null} {t.bank_account ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{t.bank_account}</span> : null} <span className="text-xs text-muted-foreground">{t.description}</span></span>
                <span className="flex flex-wrap items-center gap-2"><span className={Number(t.amount) < 0 ? "text-destructive" : ""}>{eur(Number(t.amount))}</span>
                  <Button size="sm" variant="outline" onClick={() => { setManualTx({ ...t, waiting: true }); setInvoiceSearch(t.counterparty ?? ''); setManualInvoiceId(''); setSplitAmounts({}); }}>Factuur kiezen</Button>
                  {!t.allocated_amount && <><span className="text-xs">Doorboeken naar:</span><AccountPicker accounts={accounts} onPick={(nr) => herboek(t, nr)} /></>}
                  {!!t.allocated_amount && <span className="text-xs text-muted-foreground">Afgeletterd {eur(t.allocated_amount)} · resterend {eur(Math.abs(Number(t.amount)))}</span>}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
      <PaidBankLinkDialog booked={booked} tx={paidLink?.t ?? null} invoice={paidLink?.inv ?? null} status={paidLink?.inv?.link ?? null} gross={paidLink ? grossOf(paidLink.t) ?? null : null} companyId={c} accounts={accounts}
        bankAccount={paidLink?.t?.bank_account ?? bankAcc} counterAccount={paidLink?.inv?.direction === 'aankoop' ? ctl.leveranciers : ctl.klanten} onClose={() => setPaidLink(null)} onDone={refresh} />
      <ClaimDifferenceDialog target={diffTarget} booked={booked} onClose={() => setDiffTarget(null)} onDone={refresh} />
      {reviews.length > 0 && <Card title={`Betwiste kaartontvangsten (${held.size} open)`}>
        <p className="mb-2 text-xs text-muted-foreground">Alleen het zekere factuurdeel is gekoppeld. Het betwiste deel is niet geboekt: geen verschil, opbrengst, klanttegoed of terugbetaling. Opheffen noteert je beslissing en boekt niets.</p>
        <ReceiptReviewList items={reviews} onDone={refresh} />
      </Card>}
      {smallDiffs.length > 0 && <Card title={`Verschil al geboekt, nog niet gekoppeld (${smallDiffs.length})`}>
        <p className="mb-2 text-xs text-muted-foreground">Van deze facturen blijft exact een bedrag over dat al als betalingsverschil in Boekhouding staat. Koppelen boekt niets nieuws.</p>
        <div className="max-h-[40dvh] space-y-1 overflow-y-auto text-sm">
          {smallDiffs.slice(0, 200).map(({ i, st, amount }: any) => <div key={i.id} className="rounded border border-border p-2">
            <div className="flex flex-wrap items-start justify-between gap-2"><span className="min-w-0 break-words">{i.invoice_date} · {i.counterparty} <span className="font-mono">{i.number}</span></span><span className="shrink-0">{eur(total(i))}</span></div>
            <Button size="sm" variant="outline" className="mt-1" onClick={() => setDiffTarget({ invoice: { id: i.id, number: i.number, counterparty: i.counterparty, direction: i.direction }, status: st, amount })}>Bestaand verschil {eur(amount)} koppelen…</Button>
          </div>)}
        </div>
      </Card>}
      {cashOpen.length > 0 && <Card title={`Cash ontvangen op de werkbon (${cashOpen.length} · ${eur(r2(cashOpen.reduce((a: number, x: any) => a + x.st.cash_rest, 0)))})`}>
        <details>
          <summary className="cursor-pointer text-xs text-muted-foreground">Cash verwacht geen bankontvangst en staat daarom niet bij de bank nog af te letteren. Stort je de cash op de bank, koppel dan hier die echte storting. Toon de lijst.</summary>
          <div className="mt-2 max-h-[40dvh] space-y-1 overflow-y-auto text-sm">
            {cashOpen.slice(0, 200).map(({ i, st }: any) => {
              const key = `cash:${i.id}`;
              const stortingen = tx.filter((t) => !t.entry_id && Number(t.amount) > 0 && grossOf(t) == null);
              const q = (betaalZoek[key] ?? "").trim().toLowerCase();
              const lijst = q ? stortingen.filter((t) => `${t.tx_date} ${t.counterparty ?? ""} ${t.description ?? ""} ${Math.abs(Number(t.amount)).toFixed(2)}`.toLowerCase().includes(q)) : stortingen;
              return <div key={i.id} className="rounded border border-border p-2">
                <div className="flex flex-wrap items-start justify-between gap-2"><span className="min-w-0 break-words">{i.invoice_date} · {i.counterparty} <span className="font-mono">{i.number}</span></span><span className="shrink-0">Cash {eur(st.cash_rest)}</span></div>
                <Button size="sm" variant="outline" className="mt-1" onClick={() => setBetaalOpen((o) => o === key ? null : key)}>{betaalOpen === key ? "Sluiten" : "Echte storting koppelen"}</Button>
                {betaalOpen === key && <div className="mt-2 rounded border border-border p-2">
                  <Input className="mb-2" aria-label={`Zoek storting voor ${i.number}`} placeholder="Zoek storting (naam, mededeling, bedrag, datum)…" value={betaalZoek[key] ?? ""} onChange={(e) => setBetaalZoek((z) => ({ ...z, [key]: e.target.value }))} />
                  {lijst.length === 0 ? <p className="text-xs text-muted-foreground">Geen openstaande ontvangst gevonden.</p> : <div className="max-h-64 space-y-1 overflow-y-auto">
                    {lijst.slice(0, 100).map((t) => <button key={t.id} type="button" className="flex w-full items-center justify-between gap-2 rounded border border-border px-2 py-1.5 text-left text-xs hover:bg-muted" onClick={() => linkCashDeposit(t, i, st)}>
                      <span>{t.tx_date} · {t.counterparty ?? ""} <span className="text-muted-foreground">{t.description}</span></span><span className="shrink-0">{eur(Number(t.amount))}</span>
                    </button>)}
                  </div>}
                </div>}
              </div>;
            })}
          </div>
        </details>
      </Card>}
      {overpayments.length > 0 && <Card title={`Te veel ontvangen van klanten (${overpayments.filter((o) => !o.reviewed_at).length} na te kijken)`}>
        <p className="mb-2 text-xs text-muted-foreground">Deze bedragen staan als schuld aan de klant in de boekhouding. Nakijken noteert alleen je beslissing; er wordt niets terugbetaald of afgeboekt. Ongedaan maken gaat via Verwerkt.</p>
        <OverpaymentList items={overpayments} onDone={refresh} />
      </Card>}
      {diffs.length > 0 && <Card title={`Gekoppelde betalingsverschillen (${diffs.length})`}>
        <div className="max-h-[40dvh] space-y-1 overflow-y-auto text-sm">
          {diffs.map((d: any) => <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-2">
            <span className="min-w-0 flex-1 break-words">{String(d.created_at).slice(0, 10)} · {d.fin_invoices?.counterparty} <span className="font-mono">{d.fin_invoices?.number}</span><span className="block text-xs text-muted-foreground">Bestaande boeking op rekening {d.account}</span></span>
            <span className="flex shrink-0 items-center gap-2"><span className="font-mono">{eur(Number(d.amount))}</span><Button size="sm" variant="outline" onClick={() => releaseDiff(d)}>Losmaken</Button></span>
          </div>)}
        </div>
      </Card>}
      {paidOpen.length > 0 && <Card title={`Betaald door klant, bank nog af te letteren (${paidOpen.length})`}>
        <p className="mb-2 text-xs text-muted-foreground">Deze facturen zijn betaald (bijvoorbeeld op de werkbon), maar de echte bankontvangst hangt er nog niet of maar deels aan. Koppel hier de bestaande bankverrichting: alleen de bankkant wordt geboekt, het betaalde bedrag wijzigt niet.</p>
        <Input className="mb-2 max-w-sm" aria-label="Zoek betaald gemarkeerde factuur" placeholder="Zoek factuur (naam, nummer, datum of bedrag)…" value={zoekPaid} onChange={(e) => setZoekPaid(e.target.value)} />
        <div className="max-h-[50dvh] space-y-1 overflow-y-auto text-sm">
          {paidOpen.filter((i: any) => !zoekPaid.trim() || paidHay(i).includes(zoekPaid.trim().toLowerCase())).slice(0, 300).map((i: any) => {
            const rest = paidRest(i);
            const kandidaten = tx.filter((t) => !t.entry_id && !held.has(t.id) && (Number(t.amount) < 0) === (i.direction === "aankoop"));
            const exact = kandidaten.filter((t) => matches.get(t.id)?.docs.some((d) => d.id === i.id));
            const q = (betaalZoek[i.id] ?? "").trim().toLowerCase();
            const gefilterd = q ? kandidaten.filter((t) => `${t.tx_date} ${t.counterparty ?? ""} ${t.description ?? ""} ${Math.abs(Number(t.amount)).toFixed(2)} ${eur(Number(t.amount))}`.toLowerCase().includes(q)) : kandidaten;
            return <div key={i.id} className="rounded border border-border p-2">
              <div className="flex flex-wrap items-start justify-between gap-2"><span className="min-w-0 break-words">{i.invoice_date} · {i.counterparty} <span className="font-mono">{i.number}</span></span><span className="shrink-0">{eur(total(i))}</span></div>
              <div className="mt-1 flex flex-wrap gap-1 text-xs">
                <Badge variant="outline" className="border-success/30 bg-success/10 text-success">Betaald door klant {eur(Number(i.link.customer_paid))}</Badge>
                <Badge variant="outline">Bank gekoppeld {eur(paidBankDone(i))}</Badge>
                <Badge variant="outline" className="border-warning/30 bg-warning/10 text-foreground">Bank nog af te letteren {eur(rest)}</Badge>
                {Number(i.credited) > 0.005 && <Badge variant="outline">Verrekend met creditnota {eur(Number(i.credited))}</Badge>}
              </div>
              {i.link.wb_paid != null && <p className="mt-1 text-xs text-muted-foreground">Betaling op werkbon: {eur(Number(i.link.wb_paid))} · {i.link.wb_method ?? "betaalwijze onbekend"}{i.link.wb_paid_at ? ` · ${new Date(i.link.wb_paid_at).toLocaleDateString("nl-BE")}` : ""}{Number(i.link.wb_paid) > total(i) + 0.005 ? " · hoger dan de factuur: het meerdere wordt apart nagekeken" : ""}</p>}
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {exact.slice(0, 3).map((t) => { const m = matches.get(t.id); return m ? <Button key={t.id} size="sm" variant="outline" className="h-auto whitespace-normal text-left" onClick={() => linkMatch(t, m)}>Bank koppelen met {t.tx_date} · {t.counterparty ?? ""} {eur(Number(t.amount))} · {m.label}{m.docs.length > 1 ? ` (samen met ${m.docs.filter((d) => d.id !== i.id).map((d) => d.number).join(", ")})` : ""}</Button> : null; })}
                <Button size="sm" variant="outline" onClick={() => setBetaalOpen((o) => o === i.id ? null : i.id)}>{betaalOpen === i.id ? "Sluiten" : `Andere betaling kiezen (${kandidaten.length})`}</Button>
              </div>
              {betaalOpen === i.id && <div className="mt-2 rounded border border-border p-2">
                <Input className="mb-2" aria-label={`Zoek betaling voor ${i.number}`} placeholder="Zoek betaling (naam, mededeling, bedrag, datum)…" value={betaalZoek[i.id] ?? ""} onChange={(e) => setBetaalZoek((z) => ({ ...z, [i.id]: e.target.value }))} />
                {gefilterd.length === 0 ? <p className="text-xs text-muted-foreground">Geen openstaande {i.direction === "aankoop" ? "uitgaande" : "inkomende"} betaling gevonden. Staat de betaling al bij Verwerkt, maak die koppeling dan eerst ongedaan; is ze nog niet binnen, synchroniseer of lees de bank in.</p> : (
                  <div className="max-h-64 space-y-1 overflow-y-auto">
                    {gefilterd.slice(0, 100).map((t) => <button key={t.id} type="button" className="flex w-full items-center justify-between gap-2 rounded border border-border px-2 py-1.5 text-left text-xs hover:bg-muted" onClick={() => settlePaidWith(t, i)}>
                      <span>{t.tx_date} · {t.counterparty ?? ""} <span className="text-muted-foreground">{t.description}</span></span>
                      <span className="shrink-0">{eur(Number(t.amount))}{t.allocated_amount ? <span className="text-muted-foreground"> (nog open)</span> : null}</span>
                    </button>)}
                  </div>
                )}
              </div>}
            </div>;
          })}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">Alleen bij volledig bewijs (juiste betalingsreferentie, of één kaartbetaling op dezelfde dag met exact hetzelfde bedrag op de werkbon) lettert de app zelf af. In alle andere gevallen bevestig je zelf. Staat de ontvangst nog niet in de lijst, synchroniseer of lees de bank dan eerst in.</p>
      </Card>}
      <Card title={`Facturen zonder gekoppelde betaling (${open.length})`}>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <Input className="max-w-sm" placeholder="Zoek factuur of creditnota (naam of nummer)…" value={zoekOpen} onChange={(e) => setZoekOpen(e.target.value)} />
          <Button size="sm" variant="outline" disabled={cnImporting} onClick={async () => {
            setCnImporting(true);
            try {
              const res = await runImportSimplaCn({ data: { companyId: c } });
              toast.success(res.totalNew > 0 ? `${res.importedSales} verkoop- en ${res.importedPurchases} aankoopcreditnota's uit Simpla ingelezen` : "Alle creditnota's uit Simpla zijn al ingelezen");
              await refresh();
            } catch (e: any) { toast.error(e.message || "Inlezen uit Simpla mislukt"); }
            finally { setCnImporting(false); }
          }}>{cnImporting ? "Bezig met inlezen…" : "Creditnota's uit Simpla inlezen"}</Button>
        </div>
        <div className="max-h-[50dvh] space-y-1 overflow-y-auto text-sm">
          {openVis.map((i: any) => {
            const isCn = i.doc_type === "creditnota";
            const cnOpenAbs = r2(Math.abs(remaining(i)));
            const offsetOpen = cnOffsetId === i.id;
            const candidates = offsetOpen
              ? open
                  .filter((f: any) => f.doc_type === "factuur" && f.direction === i.direction && Math.abs(remaining(f)) >= 0.01)
                  .sort((a: any, b: any) => {
                    const aSame = (a.counterparty ?? "").toLowerCase() === (i.counterparty ?? "").toLowerCase() ? 0 : 1;
                    const bSame = (b.counterparty ?? "").toLowerCase() === (i.counterparty ?? "").toLowerCase() ? 0 : 1;
                    if (aSame !== bSame) return aSame - bSame;
                    return String(b.invoice_date ?? "").localeCompare(String(a.invoice_date ?? ""));
                  })
              : [];
            return (
              <div key={i.id} className="rounded border border-border p-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{i.invoice_date} · {i.counterparty} <span className="font-mono">{i.number}</span> <span className="text-xs text-muted-foreground">{i.direction === "aankoop" ? "aankoop" : "verkoop"}{isCn ? " · creditnota" : ""}</span></span>
                  <span className="flex items-center gap-2">
                    <span>{eur(remaining(i))}</span>
                    {isCn && cnOpenAbs >= 0.01 && (
                      <Button size="sm" variant="outline" onClick={() => {
                        if (offsetOpen) { setCnOffsetId(null); return; }
                        setCnOffsetId(i.id);
                        setCnTargetId("");
                        setCnAmount(String(cnOpenAbs));
                      }}>{offsetOpen ? "Sluiten" : "Afpunten met factuur"}</Button>
                    )}
                    {canUndoUnpaidInvoice(i, paymentAllocations) && (
                      <Button size="sm" variant="outline" className="text-destructive" onClick={async () => {
                        if (!confirm(`${isCn ? "Creditnota" : "Factuur"} ${i.number ?? ""} van ${i.counterparty ?? "onbekend"} ongedaan maken? De boeking wordt teruggedraaid en het document komt terug bij de te beoordelen facturen. Er wordt niets verwijderd.`)) return;
                        try {
                          const n = await unapproveInvoice(c, i);
                          toast.success(n ? `Ongedaan gemaakt: ${n} boeking(en) teruggedraaid` : "Ongedaan gemaakt");
                          await refresh();
                        } catch (e: any) { toast.error(e.message || "Ongedaan maken mislukt"); }
                      }}>Ongedaan maken</Button>
                    )}
                  </span>
                </div>
                {offsetOpen && (
                  <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-border pt-2">
                    <label className="min-w-[220px] flex-1 text-xs">
                      Openstaande {i.direction === "aankoop" ? "aankoopfactuur" : "verkoopfactuur"}
                      <SearchableSelect className="mt-1 w-full rounded border border-border bg-background p-1.5 text-sm" value={cnTargetId} onChange={(e) => {
                        const id = e.target.value;
                        setCnTargetId(id);
                        const chosen = candidates.find((f: any) => f.id === id);
                        if (chosen) setCnAmount(String(r2(Math.min(cnOpenAbs, Math.abs(remaining(chosen))))));
                      }}>
                        <option value="">Kies een factuur…</option>
                        {candidates.map((f: any) => (
                          <option key={f.id} value={f.id}>{f.invoice_date} · {f.counterparty} {f.number} ({eur(remaining(f))})</option>
                        ))}
                      </SearchableSelect>
                    </label>
                    <label className="w-32 text-xs">
                      Bedrag (€)
                      <Input className="mt-1" type="number" step="0.01" min="0.01" max={cnOpenAbs} value={cnAmount} onChange={(e) => setCnAmount(e.target.value)} />
                    </label>
                    <Button size="sm" disabled={cnBusy || !cnTargetId || !(Number(cnAmount) > 0)} onClick={async () => {
                      setCnBusy(true);
                      try {
                        const { error } = await db.rpc("fin_offset_credit_note", { _credit: i.id, _invoice: cnTargetId, _amount: Number(cnAmount), _date: today() });
                        if (error) throw error;
                        toast.success(`Creditnota ${i.number ?? ""} voor ${eur(Number(cnAmount))} afgepunt`);
                        setCnOffsetId(null);
                        setCnTargetId("");
                        await refresh();
                      } catch (e: any) { toast.error(e.message || "Afpunten mislukt"); }
                      finally { setCnBusy(false); }
                    }}>{cnBusy ? "Bezig…" : "Afpunten"}</Button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">Deze facturen staan nog open op Klanten/Leveranciers tot er een betaling aan gekoppeld wordt.</p>
      </Card>
      <Card title={`Verwerkt (${tx.filter((t) => t.entry_id || t.matched_purchase_invoice_id).length})`}>
        {rebillQuery.isError && <p role="alert" className="text-destructive">Historische herfacturaties konden niet geladen worden. {rebillQuery.error.message}</p>}
        <Input className="mb-2 max-w-sm" aria-label="Zoek verwerkte betaling" placeholder="Zoek betaling (naam, mededeling, bedrag, factuur)…" value={zoekVerwerkt} onChange={(e) => setZoekVerwerkt(e.target.value)} />
        <div className="max-h-[50dvh] space-y-1 overflow-y-auto text-sm">
          {tx.filter((t) => { if (!t.entry_id && !t.matched_purchase_invoice_id) return false; const q = zoekVerwerkt.trim().toLowerCase(); if (!q) return true; const m = t.matched_invoice_id ? invById.get(t.matched_invoice_id) : null; return `${t.counterparty ?? ""} ${t.description ?? ""} ${t.amount} ${t.tx_date} ${m?.number ?? ""} ${m?.counterparty ?? ""}`.toLowerCase().includes(q); }).slice(0, 300).map((t) => {
            const inv = t.matched_invoice_id ? invById.get(t.matched_invoice_id) : null;
            return (
            <div key={t.id} className="flex items-center justify-between gap-2 rounded border border-border p-2">
              <span>{t.tx_date} · {t.counterparty}{t.counterparty_account ? <span className="text-xs text-muted-foreground"> · {t.counterparty_account}</span> : null} {t.bank_account ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{t.bank_account}</span> : null}{" "}
                {historical.has(t.id) ? <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">Historische herfacturatie · {eur(Number(historical.get(t.id)!.replacement_amount))} naar vervangfactuur · {eur(Number(historical.get(t.id)!.surplus_amount))} op saldofactuur · dezelfde bankboeking behouden{historical.get(t.id)!.receipt_mode === 'ongekoppeld' ? ` · ontvangst zonder factuurkoppeling, bewijs: ${historical.get(t.id)!.evidence_document}` : ''}</span>
                  : inv ? <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">Factuur {inv.number} · {inv.counterparty} · {inv.invoice_date}</span>
                  : t.matched_purchase_invoice_id ? <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">Aankoopfactuur {appPurchases.find((p) => p.purchase_id === t.matched_purchase_invoice_id)?.number} · {appPurchases.find((p) => p.purchase_id === t.matched_purchase_invoice_id)?.counterparty}</span>
                  : t.matched_invoice_id ? <span className="text-xs text-muted-foreground">afgeletterd</span>
                  : paymentAllocations.some((a) => a.transaction_id === t.id) ? <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs">Verdeeld: {paymentAllocations.filter((a) => a.transaction_id === t.id).map((a) => { const i = invoiceChoices.find((i) => a.purchase_invoice_id ? i.purchase_id === a.purchase_invoice_id : i.id === a.invoice_id); return `${i?.counterparty ?? ''} ${i?.number ?? ''} ${eur(Number(a.amount))}`; }).join(' · ')}</span>
                  : wachtIds.has(t.id) ? <span className="text-xs text-primary">op wachtrekening</span>
                  : <span className="text-xs text-muted-foreground">geboekt zonder factuur</span>}
              </span>
              <span className="flex items-center gap-2"><span className={Number(t.amount) < 0 ? "text-destructive" : ""}>{eur(Number(t.amount))}</span>
                <Button size="sm" variant="outline" disabled={historical.has(t.id) || (wachtIds.has(t.id) && t.allocated_amount > 0)} onClick={async () => { if (!confirm("Koppeling en boeking van deze betaling ongedaan maken?")) return; try { if (t.entry_id) await undoEntry(c, t.entry_id); else await undoPurchaseBankTx(t.id); toast.success("Losgekoppeld"); refresh(); } catch (e: any) { toast.error(e.message); } }}>Ongedaan maken</Button></span>
            </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/** Zoekbare rekeningkiezer: typ meteen in de zoekbalk en krijg direct suggesties, klik om te boeken. */
function AccountPicker({ accounts, onPick }: { accounts: { id: string; number: string; name: string }[]; onPick: (nr: string) => void }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const lijst = useMemo(() => {
    const s = q.trim().toLowerCase();
    const f = s ? accounts.filter((a) => `${a.number} ${a.name}`.toLowerCase().includes(s)) : accounts;
    return f.slice(0, 30);
  }, [accounts, q]);
  return (
    <div className="relative">
      <Input
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="Andere rekening…"
        className="w-56 text-xs"
      />
      {open && (
        <div className="absolute z-20 mt-1 max-h-56 w-72 overflow-y-auto rounded-md border border-border bg-popover shadow-lg">
          {lijst.length === 0 && <p className="p-2 text-xs text-muted-foreground">Geen rekening gevonden.</p>}
          {lijst.map((a) => (
            <Button variant="ghost"
              key={a.id}
              type="button"
              className="block w-full truncate px-2 py-1.5 text-left text-xs hover:bg-muted"
              onMouseDown={(e) => { e.preventDefault(); setOpen(false); setQ(""); onPick(a.number); }}
            >
              <span className="font-mono">{a.number}</span> {a.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Ponto ----------
function PontoCard({ c, bankAcc, onDone }: { c: string; bankAcc: string; onDone: () => void }) {
  const accountsFn = useServerFn(pontoAccounts);
  const syncFn = useServerFn(pontoSync);
  const { data: accs, error, refetch } = useQuery({ queryKey: ["ponto", "accounts"], queryFn: () => accountsFn(), retry: false });
  const [since, setSince] = useState(`${new Date().getFullYear()}-01-01`);
  const [busy, setBusy] = useState(false);
  const sync = async () => {
    setBusy(true);
    try {
      const r = await syncFn({ data: { companyId: c, bankAccount: bankAcc, since } });
      toast.success(`${r.inserted} nieuwe bankverrichtingen opgehaald (${r.fetched} bekeken)`);
      for (const w of r.warnings ?? []) toast.warning(w, { duration: 10000 });
      onDone(); refetch();
    } catch (e: any) { toast.error(e.message ?? "Ophalen mislukt"); }
    finally { setBusy(false); }
  };
  return (
    <Card title="Ponto – live bankrekeningen">
      <PontoConnection />
      {error ? <p className="text-sm text-destructive">Ponto niet bereikbaar: {(error as Error).message}</p> : !accs ? <p className="text-sm text-muted-foreground">Laden…</p> : (
        <div className="mb-2 grid gap-2 sm:grid-cols-2">
          {accs.map((a: any) => (
            <div key={a.id} className="rounded border border-border p-2 text-sm">
              <div className="font-medium">{a.description || "Rekening"}</div>
              <div className="text-xs text-muted-foreground">{a.iban}</div>
              <div className="text-lg font-semibold">{eur(a.balance)}</div>
              {a.synchronizedAt && <div className="text-xs text-muted-foreground">Bijgewerkt: {new Date(a.synchronizedAt).toLocaleString("nl-BE")}</div>}
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Vanaf</span>
        <Input type="date" className="w-40" value={since} onChange={(e) => setSince(e.target.value)} />
        <Button size="sm" disabled={busy} onClick={sync}>{busy ? "Ophalen…" : "Verrichtingen ophalen uit Ponto"}</Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Alleen lezen — er worden nooit betalingen uitgevoerd. Ponto werkt de bank zelf 4× per dag bij. Opgehaalde verrichtingen verschijnen hieronder om af te letteren.</p>
    </Card>
  );
}
