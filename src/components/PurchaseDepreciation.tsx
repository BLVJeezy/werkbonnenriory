import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { euro } from "@/lib/billing";
import { depreciationSchedule, type Investment } from "@/lib/finance";
import {
  defaultDepreciationDraft, depreciationPostingPlan, depreciationPreview, depreciationRuleFor, parseDepreciationDraft,
  postElapsedDepreciation, purchaseAccountForAccumulated, type DeprDraft, type DeprRule, type DeprStore, type LedgerState,
} from "@/lib/purchase-depreciation";

export const brusselsToday = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Brussels" });
const ym = (m: string) => `${m.slice(5, 7)}/${m.slice(0, 4)}`;
const dmy = (d: string | null) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : "—");

export type LinkedPlan = Investment & { id: string; name: string; company_id: string; purchase_line_index: number | null };
const PLAN_COLUMNS = "id,name,company_id,purchase_line_index,capitalizable_amount,purchase_amount,start_date,useful_life_months,residual_value,opening_accumulated,opening_cutoff,is_land,disposal_date";
const toPlan = (r: any): LinkedPlan => ({
  id: r.id, name: r.name, company_id: r.company_id, purchase_line_index: r.purchase_line_index,
  capitalizable_amount: r.capitalizable_amount == null ? null : Number(r.capitalizable_amount), purchase_amount: r.purchase_amount == null ? null : Number(r.purchase_amount),
  start_date: r.start_date, useful_life_months: r.useful_life_months == null ? null : Number(r.useful_life_months), residual_value: Number(r.residual_value ?? 0),
  opening_accumulated: Number(r.opening_accumulated ?? 0), opening_cutoff: r.opening_cutoff, is_land: !!r.is_land, disposal_date: r.disposal_date,
});

export async function loadLinkedPlans(purchaseId: string): Promise<LinkedPlan[]> {
  const { data, error } = await supabase.from("fin_investments").select(PLAN_COLUMNS).eq("purchase_invoice_id", purchaseId);
  if (error) throw new Error(error.message);
  return (data ?? []).map(toPlan);
}

/** What the journal already holds: the purchase entry of this invoice, booked depreciation months and closed years. */
async function loadLedger(purchaseId: string, investmentId: string | null, companyId: string | null): Promise<LedgerState> {
  const purchase = await supabase.from("fin_journal_entries").select("id,fin_journal_lines(account,debit)").eq("journal", "aankoop").eq("source_ref", purchaseId);
  if (purchase.error) throw new Error(purchase.error.message);
  const purchaseDebits = new Set<string>();
  for (const e of purchase.data ?? []) for (const l of (e.fin_journal_lines ?? []) as { account: string; debit: number }[]) if (Number(l.debit) > 0) purchaseDebits.add(l.account);
  const bookedRefs = new Set<string>();
  if (investmentId) {
    const b = await supabase.from("fin_journal_entries").select("source_ref").eq("source", "afschrijving").like("source_ref", `${investmentId}:%`);
    if (b.error) throw new Error(b.error.message);
    for (const r of b.data ?? []) if (r.source_ref) bookedRefs.add(r.source_ref);
  }
  const closedYears = new Set<string>();
  if (!companyId) companyId = (await supabase.from("companies").select("id").eq("name", "Riory BV").limit(1).maybeSingle()).data?.id ?? null;
  if (companyId) {
    const c = await supabase.from("fin_journal_entries").select("entry_date").eq("company_id", companyId).eq("source", "jaarafsluiting");
    if (c.error) throw new Error(c.error.message);
    for (const r of c.data ?? []) closedYears.add(String(r.entry_date).slice(0, 4));
  }
  return { purchaseDebits, bookedRefs, closedYears };
}

/** The existing database routes behind the pure flow: fin_capitalize_purchase_line and fin_post_entry. */
export const depreciationStore: DeprStore = {
  async capitalize(a) {
    const { data, error } = await supabase.rpc("fin_capitalize_purchase_line", { _purchase: a.purchaseId, _line_index: a.lineIndex, _asset_account: a.assetAccount, _life: a.life, _start: a.start, _name: a.name, _residual: a.residual });
    if (error || !data) throw new Error(error?.message ?? "Afschrijvingsplan aanmaken mislukt");
    return String(data);
  },
  async investment(id) {
    const { data } = await supabase.from("fin_investments").select(PLAN_COLUMNS).eq("id", id).maybeSingle();
    return data ? toPlan(data) : null;
  },
  ledger: (purchaseId, investmentId, companyId) => loadLedger(purchaseId, investmentId, companyId),
  async post(e) {
    const { error } = await supabase.rpc("fin_post_entry", { _company: e.companyId, _journal: "divers", _date: e.date, _description: e.description, _reference: e.reference, _source: "afschrijving", _source_ref: e.sourceRef, _lines: e.lines });
    if (error) throw new Error(error.message);
  },
};

type Line = { description: string; amount: number; account?: string | null };

export function PurchaseDepreciation({ purchaseId, lines, fallbackName, invoiceDate, locked, plans, drafts, onDrafts, accounts, onChanged }: {
  purchaseId: string; lines: Line[]; fallbackName: string; invoiceDate: string | null; locked: boolean; plans: LinkedPlan[];
  drafts: Record<number, DeprDraft>; onDrafts: (d: Record<number, DeprDraft>) => void; accounts: { number: string; name: string }[]; onChanged: () => void;
}) {
  const today = brusselsToday();
  const active = new Set(accounts.map((a) => a.number));
  const nameOf = (n: string) => accounts.find((a) => a.number === n)?.name ?? "";
  const { data: purchaseLedger } = useQuery({ queryKey: ["purchase-depr-ledger", purchaseId], queryFn: () => loadLedger(purchaseId, null, null) });

  return <>
    {lines.map((l, i) => {
      const plan = plans.find((p) => p.purchase_line_index === i);
      const rule = depreciationRuleFor(l.account);
      const wrong = purchaseAccountForAccumulated(l.account);
      const title = l.description || `Lijn ${i + 1}`;
      if (plan) return <LinkedPlanCard key={i} purchaseId={purchaseId} title={title} plan={plan} rule={rule} wrong={wrong} active={active} today={today} onChanged={onChanged} />;
      if (wrong) return <p key={i} className="rounded-md border border-destructive bg-destructive/10 p-2 text-xs">⚠ {title}: deze lijn staat op {l.account} ({nameOf(l.account ?? "") || "cumulatieve afschrijving"}). Dat is de rekening waarop de afschrijvingen zich opstapelen, niet de aankoop. Zet de lijn op {wrong} {nameOf(wrong)}; daarna kun je hier de afschrijving regelen.</p>;
      if (!rule || locked) return null;
      const d = drafts[i] ?? defaultDepreciationDraft(rule, l.description || fallbackName, invoiceDate);
      const set = (patch: Partial<DeprDraft>) => onDrafts({ ...drafts, [i]: { ...d, ...patch } });
      const parsed = parseDepreciationDraft(d, Number(l.amount));
      const preview = depreciationPreview(parsed.investment, today);
      const posting = depreciationPostingPlan({ investmentId: "nieuw", rows: preview.rows, today, rule, activeAccounts: active, ledger: purchaseLedger ?? { purchaseDebits: new Set(), bookedRefs: new Set(), closedYears: new Set() } });
      return (
        <div key={i} className="space-y-2 rounded-md border bg-muted/50 p-2">
          <div className="flex items-start gap-2">
            <Checkbox id={`depr-${i}`} checked={d.on} onCheckedChange={(c) => set({ on: c === true })} />
            <Label htmlFor={`depr-${i}`} className="leading-snug">Afschrijving automatisch regelen<span className="block text-xs font-normal text-muted-foreground">{title} · {euro(Number(l.amount))} ex btw · rekening {rule.asset} {nameOf(rule.asset) || rule.label}</span></Label>
          </div>
          {d.on && <>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="space-y-0.5 text-xs sm:col-span-2">Naam investering<Input className="h-8" value={d.name} onChange={(e) => set({ name: e.target.value })} /></label>
              <label className="space-y-0.5 text-xs">Datum van ingebruikname<Input type="date" className="h-8" value={d.start} onChange={(e) => set({ start: e.target.value, confirmed: false })} /></label>
              <label className="space-y-0.5 text-xs">Levensduur (maanden)<Input type="number" min={1} max={600} className="h-8" placeholder={rule.months == null ? "zelf in te vullen" : undefined} value={d.life} onChange={(e) => set({ life: e.target.value })} /></label>
              <label className="space-y-0.5 text-xs">Restwaarde €<Input className="h-8" inputMode="decimal" value={d.residual} onChange={(e) => set({ residual: e.target.value })} /></label>
              <div className="flex items-center gap-2 self-end pb-1">
                <Checkbox id={`depr-ok-${i}`} checked={d.confirmed} onCheckedChange={(c) => set({ confirmed: c === true })} />
                <Label htmlFor={`depr-ok-${i}`} className="text-xs">In gebruik genomen op {d.start ? dmy(d.start) : "…"}{d.start && d.start === (invoiceDate ?? "").slice(0, 10) ? " (factuurdatum)" : ""} — klopt</Label>
              </div>
            </div>
            {rule.months == null && <p className="text-xs text-muted-foreground">Voor {rule.label.toLowerCase()} stelt de app geen levensduur voor: vul zelf het aantal maanden in.</p>}
            <ul className="space-y-0.5 text-xs">
              <li><span className="font-mono font-semibold">{rule.asset}</span> {nameOf(rule.asset)} — de aankoop zelf (deze factuurlijn)</li>
              <li><span className="font-mono font-semibold">{rule.cost}</span> {nameOf(rule.cost)} — afschrijvingskost, <strong>debet</strong></li>
              <li><span className="font-mono font-semibold">{rule.accumulated}</span> {nameOf(rule.accumulated)} — cumulatieve afschrijving, <strong>credit</strong></li>
            </ul>
            {parsed.errors.filter((e) => !e.startsWith("bevestig")).length > 0
              ? <p className="text-xs text-destructive">Nog aan te vullen: {parsed.errors.filter((e) => !e.startsWith("bevestig")).join(", ")}.</p>
              : <div className="space-y-1 rounded border bg-background p-2 text-xs">
                  <p>{euro(preview.perDay)} per kalenderdag vanaf {dmy(d.start)}, {preview.totalDays} dagen tot en met {preview.lastMonth ? ym(preview.lastMonth) : "—"}. Tot en met vandaag: {preview.daysElapsed} {preview.daysElapsed === 1 ? "dag" : "dagen"} = {euro(preview.elapsedAmount)}. Latere dagen worden nooit vooruit geboekt.</p>
                  <PostingStatus plan={posting} rule={rule} fresh />
                </div>}
            <p className="text-xs text-muted-foreground">Het plan wordt bij Opslaan aan deze factuurlijn gekoppeld. De btw en de factuur zelf wijzigen niet.</p>
          </>}
        </div>
      );
    })}
  </>;
}

function PostingStatus({ plan, rule, fresh = false }: { plan: ReturnType<typeof depreciationPostingPlan>; rule: DeprRule | null; fresh?: boolean }) {
  const list = (rows: { month: string; depreciation: number }[]) => rows.map((r) => `${ym(r.month)} ${euro(r.depreciation)}`).join(" · ");
  return <>
    {plan.booked.length > 0 && <p>Al geboekt: {plan.booked.length} {plan.booked.length === 1 ? "maand" : "maanden"} ({euro(plan.booked.reduce((s, r) => s + r.depreciation, 0))}). Die worden nooit opnieuw geboekt.</p>}
    {plan.post.length > 0 && rule && <p className="font-semibold">{fresh ? "Wordt bij Opslaan geboekt" : "Kan nu geboekt worden"} ({rule.cost} debet / {rule.accumulated} credit): {list(plan.post)}.</p>}
    {plan.waiting.length > 0 && <p className="font-semibold text-destructive">Nog niet geboekt: {list(plan.waiting)}.</p>}
    {plan.blockers.map((b) => <p key={b} className="text-destructive">{b}</p>)}
    {plan.blockers.length > 0 && !plan.waiting.length && <p>Er wordt {fresh ? "bij Opslaan" : "nu"} niets in het dagboek geboekt; het schema staat wel klaar en telt per dag mee in de maandkosten op het dashboard.</p>}
    {plan.blockers.length > 0 && plan.waiting.length > 0 && <p>Het schema staat klaar en telt per dag mee in de maandkosten op het dashboard, maar deze maanden staan niet in het dagboek.</p>}
    {plan.historic.length > 0 && <p>Oudere maanden ({list(plan.historic)}) worden hier niet met terugwerkende kracht geboekt.</p>}
    {plan.running && <p className="text-muted-foreground">Lopende maand {ym(plan.running.month)}: wordt pas geboekt wanneer ze voorbij is.</p>}
    {!plan.blockers.length && !plan.post.length && !plan.waiting.length && <p className="text-muted-foreground">Er is op dit moment geen volledig verstreken maand te boeken.</p>}
  </>;
}

function LinkedPlanCard({ purchaseId, title, plan, rule, wrong, active, today, onChanged }: {
  purchaseId: string; title: string; plan: LinkedPlan; rule: DeprRule | null; wrong: string | null; active: Set<string>; today: string; onChanged: () => void;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const key = ["purchase-depr-ledger", purchaseId, plan.id];
  const { data: ledger } = useQuery({ queryKey: key, queryFn: () => loadLedger(purchaseId, plan.id, plan.company_id) });
  const rows = depreciationSchedule(plan);
  const preview = depreciationPreview(plan, today);
  const posting = ledger ? depreciationPostingPlan({ investmentId: plan.id, rows, today, rule, activeAccounts: active, ledger }) : null;
  async function bookNow() {
    if (!posting?.post.length || !rule) return;
    if (!confirm(`${posting.post.length} volledig verstreken ${posting.post.length === 1 ? "maand" : "maanden"} boeken op ${rule.cost} debet / ${rule.accumulated} credit?`)) return;
    setBusy(true);
    try {
      const r = await postElapsedDepreciation(depreciationStore, { purchaseId, investmentId: plan.id, rule, activeAccounts: active, today });
      toast.success(r.posted ? `${r.posted} ${r.posted === 1 ? "maand" : "maanden"} afschrijving geboekt` : "Er was niets te boeken");
    } catch (e) { toast.error(e instanceof Error ? e.message : "Boeken mislukt"); }
    await qc.invalidateQueries({ queryKey: key });
    setBusy(false); onChanged();
  }
  return (
    <div className="space-y-1 rounded-md border border-primary/40 p-2 text-xs">
      <p className="font-semibold text-primary">✓ {title}: afschrijvingsplan al gekoppeld — er wordt geen nieuw plan gemaakt</p>
      <p>{plan.name} · in gebruik sinds {dmy(plan.start_date)} · {plan.useful_life_months ?? "?"} maanden · restwaarde {euro(plan.residual_value)}{rows.length ? ` · ${euro(preview.perDay)} per dag` : ""}</p>
      {wrong && <p className="text-destructive">⚠ Deze lijn staat op de rekening voor cumulatieve afschrijving. De aankoop hoort op {wrong}; pas de rekening van de lijn aan. Het bestaande plan blijft gekoppeld en wordt niet opnieuw gemaakt of gewijzigd.</p>}
      {!rows.length && <p className="text-destructive">Het schema is onvolledig (startdatum, levensduur of bedrag ontbreekt).</p>}
      {rows.length > 0 && !wrong && !rule && <p className="text-muted-foreground">Voor de rekening van deze lijn zijn hier geen vaste afschrijvingsrekeningen ingesteld; er wordt vanaf deze pagina niets geboekt.</p>}
      {rows.length > 0 && rule && posting && <>
        <PostingStatus plan={posting} rule={rule} />
        {posting.post.length > 0 && <Button type="button" size="sm" disabled={busy} onClick={bookNow}>{busy ? "Boeken…" : "Verstreken maanden boeken"}</Button>}
      </>}
    </div>
  );
}
