import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { overpaymentPlan, paidLinkPlan, type BankLinkStatus, type PaidLinkOption } from "@/lib/bank-link-status";

const eur = (n: number) => new Intl.NumberFormat("nl-BE", { style: "currency", currency: "EUR" }).format(n);
type Account = { number: string; name?: string | null };
/** Al geboekt betalingsverschil dat nog aan geen factuur hangt. */
export type BookedEntry = { entry_id: string; entry_date: string; description: string | null; amount: number; account: string };
export type LinkTx = { id: string; tx_date: string; amount: number; counterparty?: string | null; description?: string | null; bank_account?: string | null; allocated_amount?: number };
export type LinkInvoice = { id: string; number?: string | null; counterparty?: string | null; direction: string };

const accountLabel = (nr: string | null | undefined, accounts: Account[]) => nr ? `${nr} ${accounts.find((a) => a.number === nr)?.name ?? ""}`.trim() : "";

function Amounts({ rows }: { rows: [string, string, boolean?][] }) {
  return <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 rounded border border-border p-3 text-sm">
    {rows.map(([k, v, strong]) => <div key={k} className="contents"><dt className={strong ? "font-bold" : "text-muted-foreground"}>{k}</dt><dd className={`text-right font-mono ${strong ? "font-bold" : ""}`}>{v}</dd></div>)}
  </dl>;
}
function ExistingEntries({ list, value, onChange }: { list: BookedEntry[]; value: string; onChange: (id: string) => void }) {
  if (!list.length) return <p className="text-xs text-muted-foreground">Geen bestaande, nog niet gebruikte handmatige boeking van exact dit bedrag op de rekening Betalingsverschillen gevonden.</p>;
  return <div className="max-h-40 space-y-1 overflow-y-auto">
    {list.map((c) => <label key={c.entry_id} className={`flex cursor-pointer items-start gap-2 rounded border p-2 text-xs ${value === c.entry_id ? "border-primary bg-primary/5" : "border-border"}`}>
      <input type="radio" name="bestaande-boeking" className="mt-0.5" checked={value === c.entry_id} onChange={() => onChange(c.entry_id)} />
      <span className="min-w-0 flex-1 break-words">{c.entry_date} · {c.description || "zonder omschrijving"}<span className="block font-mono text-muted-foreground">Dr {c.account} {eur(c.amount)} · boeking {c.entry_id.slice(0, 8)}</span></span>
    </label>)}
  </div>;
}

/** Eén bestaande bankontvangst koppelen aan één al betaalde factuur. Een verschil wordt alleen geboekt na een uitdrukkelijke keuze. */
export function PaidBankLinkDialog(props: {
  tx: LinkTx | null; invoice: LinkInvoice | null; status: BankLinkStatus | null; gross: number | null; companyId: string; accounts: Account[];
  bankAccount: string; counterAccount: string; booked: BookedEntry[]; onClose: () => void; onDone: () => void | Promise<void>;
}) {
  const { accounts, booked, onClose, onDone } = props;
  const open = !!props.tx && !!props.invoice && !!props.status;
  // Tijdens het sluiten blijft de laatst getoonde inhoud staan, zodat er geen lege bedragen opflitsen.
  const last = useRef({ tx: props.tx, invoice: props.invoice, status: props.status, gross: props.gross, bankAccount: props.bankAccount, counterAccount: props.counterAccount });
  if (open) last.current = { tx: props.tx, invoice: props.invoice, status: props.status, gross: props.gross, bankAccount: props.bankAccount, counterAccount: props.counterAccount };
  const { tx, invoice, status, gross, bankAccount, counterAccount } = last.current;
  const [choice, setChoice] = useState<PaidLinkOption | "betwist" | "overbetaling" | "">("");
  const [entry, setEntry] = useState("");
  const [debtAccount, setDebtAccount] = useState("");
  const [feeOk, setFeeOk] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setChoice(""); setEntry(""); setDebtAccount(""); setFeeOk(false); setNote(""); }, [tx?.id, invoice?.id]);
  const received = Math.abs(Number(tx?.amount ?? 0));
  const plan = paidLinkPlan(status?.bank_rest ?? 0, received, { gross, partlyUsed: !!tx?.allocated_amount, booked: booked.map((b) => b.amount) });
  // Meer op de kaart dan de factuur: standaard in betwisting (niets boeken); klanttegoed alleen als de gebruiker dat zelf kiest.
  const over = status && !tx?.allocated_amount ? overpaymentPlan(status, received, gross) : null;
  const debtAccounts = accounts.filter((a) => /^(46|48|499)/.test(a.number));
  const matching = booked.filter((c) => Math.abs(c.amount - plan.difference) < 0.005);
  const single = !over && plan.options.length === 1 ? plan.options[0] : undefined;
  const picked = single ?? (over ? choice || "betwist" : choice || undefined);
  const diffAbs = Math.abs(plan.difference);
  const ready = !!picked && !busy && (picked !== "bestaand" || !!entry) && (picked !== "betwist" || (!!over && !!note.trim())) && (picked !== "overbetaling" || (!!over && !!debtAccount && (over.feeProven || feeOk)));

  const run = async () => {
    if (!tx || !invoice || !picked) return;
    setBusy(true);
    try {
      const split = (amount: number) => supabase.rpc("fin_split_bank_payment", { _transaction: tx.id, _allocations: [{ type: "paid", id: invoice.id, amount }] });
      const res = picked === "betwist" && over ? await supabase.rpc("fin_hold_disputed_receipt", { _transaction: tx.id, _invoice: invoice.id, _gross: over.gross, _note: note })
        : picked === "overbetaling" && over ? await supabase.rpc("fin_settle_paid_with_overpayment", { _transaction: tx.id, _invoice: invoice.id, _gross: over.gross, _excess: over.excess, _account: debtAccount, _fee_confirmed: feeOk })
        : picked === "commissie" ? await supabase.rpc("fin_settle_paid_invoice", { _transaction: tx.id, _invoice: invoice.id, _bank_account: bankAccount, _counter_account: counterAccount, ...(gross != null ? { _gross: gross } : {}) })
        : picked === "exact" && !tx.allocated_amount ? await supabase.rpc("fin_settle_paid_invoice", { _transaction: tx.id, _invoice: invoice.id, _bank_account: bankAccount, _counter_account: counterAccount })
        : picked === "bestaand" ? await supabase.rpc("fin_settle_paid_with_booked_difference", { _transaction: tx.id, _invoice: invoice.id, _existing_entry: entry })
        : await split(plan.linkAmount);
      if (res.error) throw new Error(res.error.message);
      toast.success(picked === "betwist" && over ? `Factuurdeel gekoppeld; ${eur(over.excess)} staat in betwisting en is niet geboekt` : picked === "overbetaling" && over ? `Bank gekoppeld; ${eur(over.excess)} staat apart als te veel ontvangen, na te kijken` : picked === "bestaand" ? "Bank gekoppeld; het bestaande betalingsverschil is aan de factuur gehangen" : "Bank gekoppeld; factuur blijft betaald");
      await onDone(); onClose();
    } catch (e) { toast.error(e instanceof Error ? e.message : "Koppelen mislukt"); }
    finally { setBusy(false); }
  };

  return <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Bank koppelen aan betaalde factuur</DialogTitle>
        <DialogDescription>{invoice?.counterparty} · {invoice?.number}. Alleen de bestaande bankverrichting wordt geboekt; het betaalde bedrag van de factuur wijzigt niet.</DialogDescription>
      </DialogHeader>
      {open && status && tx && <div className="space-y-3">
        <Amounts rows={[
          ["Betaald door klant", eur(status.customer_paid)],
          ["Bank al gekoppeld", eur(status.bank_linked)],
          ["Nog bank afletteren", eur(status.bank_rest), true],
          [`Werkelijke bankontvangst ${tx.tx_date}`, eur(received), true],
          ...(gross != null ? [["Bruto volgens de mededeling", eur(gross)] as [string, string], ["Commissie (653000)", eur(Math.round((gross - received) * 100) / 100)] as [string, string]] : []),
          ...(over ? [[gross != null ? "Te veel ontvangen" : "Kaartbedrag op de werkbon (bruto)", eur(gross != null ? over.excess : over.gross), gross != null] as [string, string, boolean], ...(gross == null ? [["Commissie (653000)", eur(over.fee)] as [string, string], ["Te veel ontvangen", eur(over.excess), true] as [string, string, boolean]] : [])] : []),
          ...(!over && gross == null && diffAbs > 0.004 ? [[plan.difference > 0 ? "Verschil: te weinig ontvangen" : "Verschil: te veel ontvangen", eur(diffAbs), true] as [string, string, boolean]] : []),
        ]} />
        <p className="break-words text-xs text-muted-foreground">{tx.counterparty} {tx.description}{tx.allocated_amount ? ` · van deze verrichting is al ${eur(tx.allocated_amount)} verdeeld` : ""}</p>
        {plan.blocked && !over && <p className="rounded border border-destructive/30 bg-destructive/10 p-2 text-sm">{plan.blocked}</p>}
        {single === "exact" && <p className="text-sm">De ontvangst sluit exact op het nog af te letteren bedrag.</p>}
        {single === "commissie" && <p className="text-sm">Het bruto bedrag staat in de mededeling en sluit exact; de commissie gaat naar 653000.</p>}
        {single === "deel" && <p className="text-sm">{plan.difference > 0
          ? `${eur(plan.linkAmount)} wordt gekoppeld; ${eur(diffAbs)} blijft nog met de bank af te letteren. Er wordt geen verschil afgeboekt.`
          : `${eur(plan.linkAmount)} wordt gekoppeld; ${eur(diffAbs)} van deze ontvangst blijft open voor andere facturen.`}</p>}
        {over && <p className="text-sm">Op de kaart staat {eur(over.excess)} meer dan deze factuur. Dat bedrag wordt nooit als betalingsverschil of opbrengst geboekt en er wordt niets terugbetaald.</p>}
        {over && <RadioGroup value={picked ?? ""} onValueChange={(v) => setChoice(v as "betwist" | "overbetaling")} className="gap-2">
          <div className="flex items-start gap-2 rounded border border-border p-2"><RadioGroupItem value="betwist" id="pd-betwist" className="mt-1" /><Label htmlFor="pd-betwist" className="min-w-0 flex-1 font-normal leading-snug"><span className="font-bold">{eur(over.excess)} in betwisting houden</span><span className="block text-xs text-muted-foreground">Alleen {eur(status.bank_rest)} wordt aan de factuur gekoppeld. De rest blijft ongeboekt en geblokkeerd tot je de betwisting opheft.</span></Label></div>
          <div className="flex items-start gap-2 rounded border border-border p-2"><RadioGroupItem value="overbetaling" id="pd-over" className="mt-1" /><Label htmlFor="pd-over" className="min-w-0 flex-1 font-normal leading-snug"><span className="font-bold">{eur(over.excess)} is klanttegoed: boeken als schuld aan de klant</span><span className="block text-xs text-muted-foreground">De factuur wordt afgeletterd voor {eur(status.bank_rest)}; het teveel komt op de lijst om na te kijken.</span></Label></div>
        </RadioGroup>}
        {over && picked === "betwist" && <div className="space-y-1"><Label htmlFor="pd-reden">Waarom is het bedrag betwist?</Label><Input id="pd-reden" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
          <p className="break-words font-mono text-xs text-muted-foreground">Dr {bankAccount} {eur(status.bank_rest)} / Cr {counterAccount} {eur(status.bank_rest)} · ongeboekt {eur(Math.round((received - status.bank_rest) * 100) / 100)}</p></div>}
        {over && picked === "overbetaling" && <div className="space-y-3 rounded border border-border p-3">
          <div className="space-y-1"><Label htmlFor="pd-rekening">Schuldrekening voor het teveel</Label>
            <Select value={debtAccount} onValueChange={setDebtAccount}><SelectTrigger id="pd-rekening"><SelectValue placeholder="Kies een rekening" /></SelectTrigger><SelectContent>{debtAccounts.map((a) => <SelectItem key={a.number} value={a.number}>{accountLabel(a.number, accounts)}</SelectItem>)}</SelectContent></Select>
            {!debtAccounts.length && <p className="text-xs text-destructive">Geen actieve schuld- of wachtrekening (46…, 48… of 499…) in het rekeningschema.</p>}</div>
          {!over.feeProven && <div className="flex items-start gap-2"><Checkbox id="pd-fee" checked={feeOk} onCheckedChange={(v) => setFeeOk(v === true)} className="mt-0.5" /><Label htmlFor="pd-fee" className="min-w-0 flex-1 font-normal leading-snug">Ik heb op de terminal- of CCV-afrekening gezien dat de commissie {eur(over.fee)} is.</Label></div>}
          <p className="break-words font-mono text-xs text-muted-foreground">Dr {bankAccount} {eur(received)}{over.fee > 0 ? ` + Dr 653000 ${eur(over.fee)}` : ""} / Cr {counterAccount} {eur(status.bank_rest)} + Cr {debtAccount || "…"} {eur(over.excess)}</p>
        </div>}
        {plan.options.length > 1 && !over && <RadioGroup value={choice} onValueChange={(v) => setChoice(v as PaidLinkOption)} className="gap-2">
          <p className="text-sm font-bold">Het verschil wordt niet vanzelf weggewerkt. Kies wat ermee gebeurt:</p>
          {plan.options.includes("bestaand") && <div className="rounded border border-border p-2">
            <div className="flex items-start gap-2">
              <RadioGroupItem value="bestaand" id="pd-bestaand" className="mt-1" />
              <Label htmlFor="pd-bestaand" className="min-w-0 flex-1 font-normal leading-snug"><span className="font-bold">Het verschil is al geboekt: kies de bestaande boeking</span><span className="block text-xs text-muted-foreground">Alleen de ontvangst van {eur(received)} wordt geboekt; er komt geen tweede kost.</span></Label>
            </div>
            {choice === "bestaand" && <div className="mt-2"><ExistingEntries list={matching} value={entry} onChange={setEntry} /></div>}
          </div>}
          {plan.options.includes("open") && <div className="flex items-start gap-2 rounded border border-border p-2">
            <RadioGroupItem value="open" id="pd-open" className="mt-1" />
            <Label htmlFor="pd-open" className="min-w-0 flex-1 font-normal leading-snug"><span className="font-bold">Niets afboeken</span><span className="block text-xs text-muted-foreground">{plan.difference > 0 ? `${eur(plan.linkAmount)} koppelen; ${eur(diffAbs)} blijft nog met de bank af te letteren.` : `${eur(plan.linkAmount)} koppelen; ${eur(diffAbs)} van deze ontvangst blijft open.`}</span></Label>
          </div>}
        </RadioGroup>}
      </div>}
      <DialogFooter className="gap-2">
        <Button variant="outline" disabled={busy} onClick={onClose}>Annuleren</Button>
        <Button disabled={!ready} onClick={run}>{busy ? "Bezig…" : "Bank koppelen"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export type DifferenceTarget = { invoice: LinkInvoice; status: BankLinkStatus; amount: number };
/** Een verschil dat al in Boekhouding staat aan zijn factuur hangen; er komt geen boeking bij. */
export function ClaimDifferenceDialog({ target: current, booked, onClose, onDone }: { target: DifferenceTarget | null; booked: BookedEntry[]; onClose: () => void; onDone: () => void | Promise<void> }) {
  const last = useRef(current);
  if (current) last.current = current;
  const target = last.current;
  const [entry, setEntry] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setEntry(""), [target?.invoice.id]);
  const run = async () => {
    if (!target) return;
    setBusy(true);
    try { const { error } = await supabase.rpc("fin_claim_payment_difference", { _invoice: target.invoice.id, _entry: entry }); if (error) throw new Error(error.message); toast.success("Bestaand betalingsverschil aan de factuur gehangen"); await onDone(); onClose(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Koppelen mislukt"); }
    finally { setBusy(false); }
  };
  return <Dialog open={!!current} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader><DialogTitle>Bestaand verschil {eur(target?.amount ?? 0)} koppelen</DialogTitle><DialogDescription>{target?.invoice.counterparty} · {target?.invoice.number}. Er wordt niets nieuws geboekt.</DialogDescription></DialogHeader>
      {target && <div className="space-y-3"><Amounts rows={[["Betaald door klant", eur(target.status.customer_paid)], ["Werkelijk via de bank gekoppeld", eur(target.status.bank_linked), true], ["Verschil", eur(target.amount), true]]} />
        <ExistingEntries list={booked.filter((b) => Math.abs(b.amount - target.amount) < 0.005)} value={entry} onChange={setEntry} /></div>}
      <DialogFooter className="gap-2"><Button variant="outline" disabled={busy} onClick={onClose}>Annuleren</Button><Button disabled={busy || !entry} onClick={run}>{busy ? "Bezig…" : "Koppelen"}</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export type ReceiptReview = { id: string; transaction_id: string; created_at: string; gross: number; fee: number; linked: number; disputed: number; bank_open: number; note: string; released_at: string | null; release_note: string | null; fin_invoices: { number: string | null; counterparty: string | null } | null };
/** Betwiste kaartbedragen: opheffen vraagt een beslissing en boekt niets. */
export function ReceiptReviewList({ items, onDone }: { items: ReceiptReview[]; onDone: () => void | Promise<void> }) {
  return <NoteList items={items.map((r) => ({ id: r.id, title: r.fin_invoices, amount: Number(r.disputed), done: r.released_at, doneText: `Opgeheven: ${r.release_note ?? ""}`,
    detail: `Kaart bruto ${eur(Number(r.gross))} · factuur gekoppeld ${eur(Number(r.linked))} · bank ongeboekt ${eur(Number(r.bank_open))}${Number(r.fee) > 0 ? ` · commissie ${eur(Number(r.fee))} niet geboekt` : ""} · ${r.note}` }))}
    action="Betwisting opheffen…" question="Wat is er beslist?" save="Betwisting opheffen" run={(id, note) => supabase.rpc("fin_release_receipt_review", { _id: id, _note: note })} success="Betwisting opgeheven; er is niets geboekt" onDone={onDone} />;
}

export type Overpayment = { id: string; created_at: string; amount: number; gross: number; fee: number; account: string; reviewed_at: string | null; review_note: string | null; fin_invoices: { number: string | null; counterparty: string | null } | null };
/** Klanttegoed uit te veel ontvangen kaartbedragen: eerst wat nog na te kijken is. Afvinken boekt of betaalt niets. */
export function OverpaymentList({ items, onDone }: { items: Overpayment[]; onDone: () => void | Promise<void> }) {
  return <NoteList items={items.map((o) => ({ id: o.id, title: o.fin_invoices, amount: Number(o.amount), done: o.reviewed_at, doneText: `Nagekeken: ${o.review_note ?? ""}`, detail: `Kaart bruto ${eur(Number(o.gross))} · commissie ${eur(Number(o.fee))} · schuldrekening ${o.account}` }))}
    action="Na te kijken…" question="Wat gebeurt er met dit bedrag?" save="Opslaan als nagekeken" run={(id, note) => supabase.rpc("fin_review_overpayment", { _id: id, _note: note })} success="Nagekeken en genoteerd" onDone={onDone} />;
}

type NoteItem = { id: string; title: { number: string | null; counterparty: string | null } | null; amount: number; detail: string; done: string | null; doneText: string };
function NoteList({ items, action, question, save, run, success, onDone }: { items: NoteItem[]; action: string; question: string; save: string; run: (id: string, note: string) => PromiseLike<{ error: { message: string } | null }>; success: string; onDone: () => void | Promise<void> }) {
  const [open, setOpen] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (id: string) => {
    setBusy(true);
    try { const { error } = await run(id, note); if (error) throw new Error(error.message); toast.success(success); setOpen(null); setNote(""); await onDone(); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Opslaan mislukt"); }
    finally { setBusy(false); }
  };
  return <div className="max-h-[40dvh] space-y-1 overflow-y-auto text-sm">
    {[...items].sort((a, b) => Number(!!a.done) - Number(!!b.done)).map((o) => <div key={o.id} className="rounded border border-border p-2">
      <div className="flex flex-wrap items-start justify-between gap-2"><span className="min-w-0 flex-1 break-words">{o.title?.counterparty} <span className="font-mono">{o.title?.number}</span><span className="block text-xs text-muted-foreground">{o.detail}</span></span><span className="shrink-0 font-mono font-bold">{eur(o.amount)}</span></div>
      {o.done ? <p className="mt-1 break-words text-xs text-muted-foreground">{new Date(o.done).toLocaleDateString("nl-BE")} · {o.doneText}</p>
        : open === o.id ? <div className="mt-2 space-y-2"><Label htmlFor={`note-${o.id}`}>{question}</Label><Input id={`note-${o.id}`} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /><div className="flex flex-wrap gap-2"><Button size="sm" disabled={busy || !note.trim()} onClick={() => submit(o.id)}>{save}</Button><Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(null)}>Annuleren</Button></div></div>
        : <Button size="sm" variant="outline" className="mt-1" onClick={() => { setOpen(o.id); setNote(""); }}>{action}</Button>}
    </div>)}
  </div>;
}
