import { useEffect, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { JLine } from "@/lib/boekhouding";
import type { Overview, OverviewInvoice } from "@/lib/payroll-booking/overview";
import {
  payrollBookingOverview, previewPayrollInvoice, processPayrollInvoice, processPayrollInvoices, savePayrollBookingSettings, type PayrollPreview,
} from "@/lib/payroll-booking/payroll-booking.functions";
import type { ProcessResult, RunResult } from "@/lib/payroll-booking/process";
import { ROLES, ROLE_LABEL, type Evaluation, type Role } from "@/lib/payroll-booking/rules";

type Row = { code: string; label: string; role: Role; account: string };
/** What the screen needs from the server; tests pass their own. */
export type BookingApi = {
  overview(): Promise<Overview>;
  save(input: { enabled: boolean; employerVat: string; mapping: Row[]; unattended: boolean; unattendedFrom: string | null }): Promise<unknown>;
  preview(invoiceId: string): Promise<PayrollPreview>;
  process(invoiceId: string): Promise<ProcessResult>;
  processAll(): Promise<RunResult>;
};
const KEY = ["payroll-booking"] as const;
const eur = (n: number) => n.toLocaleString("nl-BE", { style: "currency", currency: "EUR" });
const day = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("nl-BE", { day: "numeric", month: "short", year: "numeric" }) : "—");
const month = (p: string | null) => (p ? new Date(`${p}-15T12:00:00Z`).toLocaleDateString("nl-BE", { month: "long", year: "numeric" }) : "—");
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "Dat is niet gelukt.");
const STATUS: Record<OverviewInvoice["status"], string> = { nieuw: "Nog niet verwerkt", te_controleren: "Te controleren", geboekt: "Geboekt" };
const PURCHASE_STATUS: Record<string, string> = { te_controleren: "te controleren", goedgekeurd: "goedgekeurd", betaling_klaargezet: "betaling klaargezet", betaald: "betaald" };
type Proposal = { rows: Row[]; open: { code: string; label: string }[] };
function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section aria-labelledby={id} className="space-y-3 rounded-lg border bg-card p-4"><h2 id={id} className="text-base font-bold">{title}</h2>{children}</section>;
}
function Journal({ title, date, lines }: { title: string; date: string; lines: JLine[] }) {
  return (
    <div className="min-w-0">
      <h4 className="text-sm font-semibold">{title} · {day(date)}</h4>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left text-muted-foreground"><th className="py-1 pr-2 font-medium">Rekening</th><th className="py-1 pr-2 font-medium">Omschrijving</th><th className="py-1 pr-2 text-right font-medium">Debet</th><th className="py-1 text-right font-medium">Credit</th></tr></thead>
          <tbody>{lines.map((l, i) => <tr key={i} className="border-b border-border/60"><td className="py-1 pr-2 font-mono">{l.account}</td><td className="py-1 pr-2">{l.description}</td><td className="py-1 pr-2 text-right">{l.debit ? eur(l.debit) : ""}</td><td className="py-1 text-right">{l.credit ? eur(l.credit) : ""}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

function Settings({ data, api, proposal }: { data: Overview; api: BookingApi; proposal: Proposal }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(data.enabled);
  const [vat, setVat] = useState(data.employerVat ?? "");
  const [unattended, setUnattended] = useState(data.unattended);
  const [from, setFrom] = useState(data.unattendedFrom ?? "");
  const [rows, setRows] = useState<Row[]>(data.mapping.map(({ code, label, role, account }) => ({ code, label, role, account })));
  useEffect(() => { setEnabled(data.enabled); setVat(data.employerVat ?? ""); setUnattended(data.unattended); setFrom(data.unattendedFrom ?? ""); setRows(data.mapping.map(({ code, label, role, account }) => ({ code, label, role, account }))); }, [data]);
  const save = useMutation({ mutationFn: () => api.save({ enabled, employerVat: vat, mapping: rows, unattended: enabled && unattended, unattendedFrom: enabled && unattended && from ? from : null }), onSuccess: () => { toast.success("Koppeling bevestigd en bewaard"); qc.invalidateQueries({ queryKey: KEY }); }, onError: (e) => toast.error(message(e)) });
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, n) => (n === i ? { ...r, ...patch } : r)));
  const nameOf = (n: string) => data.chart.find((a) => a.number === n)?.name;
  const same = (a: Row, b: Row) => a.code === b.code && a.label.trim().toLowerCase() === b.label.trim().toLowerCase();
  const fresh = proposal.rows.filter((p) => !rows.some((r) => same(r, p)));
  const open = proposal.open.filter((p) => !rows.some((r) => r.code === p.code && r.label.trim().toLowerCase() === p.label.trim().toLowerCase()));
  return (
    <Card id="pb-settings" title="Rekeningkoppeling en inschakelen">
      <p className="text-sm text-muted-foreground">Links de code en omschrijving zoals ze op de bijlage van het sociaal secretariaat staan, rechts jouw eigen rekening. De codes van het secretariaat zijn niet dezelfde als jouw rekeningnummers. Er wordt nooit een rekening aangemaakt of gewijzigd; verandert een rekening later van naam, dan moet je de koppeling opnieuw bevestigen.</p>
      <p className="text-sm">Leveranciersrekening volgens je rekeningschema: <span className="font-mono font-semibold">{data.supplierAccount ?? "ontbreekt"}</span></p>
      {data.mappingProblems.length > 0 && <ul role="alert" className="list-disc space-y-1 rounded-md border border-destructive bg-destructive/10 p-3 pl-7 text-sm">{data.mappingProblems.map((r, i) => <li key={i}>{r.message}</li>)}</ul>}
      <div className="max-w-xs space-y-1"><Label htmlFor="pb-vat">Eigen btw-nummer (werkgever)</Label><Input id="pb-vat" value={vat} onChange={(e) => setVat(e.target.value)} placeholder="BE0123456789" /></div>
      <ul className="space-y-3">
        {rows.map((r, i) => (
          <li key={i} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
            <div className="space-y-1"><Label htmlFor={`pb-code-${i}`}>Code</Label><Input id={`pb-code-${i}`} inputMode="numeric" value={r.code} onChange={(e) => set(i, { code: e.target.value.trim() })} /></div>
            <div className="min-w-0 space-y-1"><Label htmlFor={`pb-label-${i}`}>Omschrijving op de bijlage</Label><Input id={`pb-label-${i}`} value={r.label} onChange={(e) => set(i, { label: e.target.value })} /></div>
            <div className="min-w-0 space-y-1"><Label htmlFor={`pb-role-${i}`}>Soort</Label>
              <select id={`pb-role-${i}`} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={r.role} onChange={(e) => set(i, { role: e.target.value as Role })}>{ROLES.map((x) => <option key={x} value={x}>{ROLE_LABEL[x]}</option>)}</select></div>
            <div className="min-w-0 space-y-1"><Label htmlFor={`pb-account-${i}`}>Eigen rekening</Label>
              <select id={`pb-account-${i}`} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm" value={r.account} onChange={(e) => set(i, { account: e.target.value })}>
                <option value="">Kies een rekening</option>{r.account && !nameOf(r.account) && <option value={r.account}>{r.account} (niet in het rekeningschema)</option>}
                {data.chart.map((a) => <option key={a.number} value={a.number}>{a.number} {a.name}</option>)}</select></div>
            <Button type="button" variant="outline" size="sm" onClick={() => setRows(rows.filter((_, n) => n !== i))} aria-label={`Koppeling ${r.code || i + 1} verwijderen`}>Verwijderen</Button>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={() => setRows([...rows, { code: "", label: "", role: "kost", account: "" }])}>Code toevoegen</Button>
        {fresh.length > 0 && <Button type="button" variant="outline" onClick={() => setRows([...rows, ...fresh])}>Voorstel overnemen ({fresh.length})</Button>}
      </div>
      {(fresh.length > 0 || open.length > 0) && (
        <div role="note" className="space-y-1 rounded-md border p-3 text-sm">
          {fresh.length > 0 && <p>Voor {fresh.length} regel(s) uit de gecontroleerde factuur is er een voorstel op basis van de namen in je rekeningschema. Het is alleen een voorstel: kijk elke regel na en bewaar zelf. Er wordt niets bewaard tot je bevestigt.</p>}
          {open.length > 0 && <p>Zonder voorstel, zelf te koppelen: {open.map((o) => `${o.code} ${o.label}`).join(" · ")}</p>}
        </div>
      )}
      <div className="flex items-start gap-2 rounded-md border p-3">
        <Checkbox id="pb-enabled" checked={enabled} onCheckedChange={(v) => setEnabled(v === true)} />
        <Label htmlFor="pb-enabled" className="leading-snug">Loonfacturen automatisch boeken wanneer alle controles slagen. Uitgevinkt wordt er niets geboekt.</Label>
      </div>
      <div className="space-y-2 rounded-md border p-3">
        <div className="flex items-start gap-2">
          <Checkbox id="pb-unattended" checked={enabled && unattended} disabled={!enabled} onCheckedChange={(v) => setUnattended(v === true)} />
          <Label htmlFor="pb-unattended" className="leading-snug">Ook zonder mij boeken (onbewaakt). Alleen facturen die op of na de startdatum gedateerd en ontvangen zijn; oudere facturen blijven voor jou. Bij de minste twijfel komt de factuur hier ter controle.</Label>
        </div>
        <div className="max-w-xs space-y-1"><Label htmlFor="pb-from">Startdatum onbewaakt boeken (in de toekomst)</Label><Input id="pb-from" type="date" value={from} disabled={!enabled || !unattended} onChange={(e) => setFrom(e.target.value)} /></div>
        <p className="text-sm text-muted-foreground">De onbewaakte verwerking draait pas wanneer ze ook apart is ingepland; dat is nu niet het geval.</p>
      </div>
      <Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>Koppeling bevestigen en bewaren</Button>
    </Card>
  );
}

function InvoiceCard({ inv, enabled, api, onProposal }: { inv: OverviewInvoice; enabled: boolean; api: BookingApi; onProposal: (p: Proposal) => void }) {
  const qc = useQueryClient();
  const [preview, setPreview] = useState<Evaluation | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const check = useMutation({ mutationFn: () => api.preview(inv.id), onError: (e) => toast.error(message(e)), onSuccess: (r) => {
    setPreview(r.evaluation); onProposal({ rows: r.proposal.map(({ code, label, role, account }) => ({ code, label, role, account })), open: r.open }); } });
  const book = useMutation({ mutationFn: () => api.process(inv.id), onError: (e) => toast.error(message(e)), onSuccess: (r) => {
    if (r.status === "geboekt") toast.success(r.replay ? "Deze factuur was al geboekt" : "Beide dagboeken zijn geboekt"); else if (r.status === "uitgeschakeld") toast.info("Automatisch boeken staat uit"); else toast.warning("Niet geboekt: eerst te controleren");
    setPreview(null); refresh(); } });
  return (
    <li className="space-y-3 rounded-md border p-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <div className="min-w-0"><h3 className="truncate font-semibold">Factuur {inv.invoiceNumber ?? "zonder nummer"}</h3>
          <p className="text-sm text-muted-foreground">{day(inv.invoiceDate)} · {eur(inv.total)} · loonperiode {month(inv.period)}</p>
          <p className="text-sm text-muted-foreground">In Aankoopfacturen: {inv.purchaseStatus ? PURCHASE_STATUS[inv.purchaseStatus] ?? inv.purchaseStatus : "onbekend"}. Boeken hier wijzigt die status en de betaling niet.</p></div>
        <span className={`shrink-0 self-start rounded px-2 py-1 text-xs font-semibold ${inv.status === "geboekt" ? "bg-success/15 text-success" : inv.status === "te_controleren" ? "bg-warning/20 text-foreground" : "bg-muted text-muted-foreground"}`}>{STATUS[inv.status]}</span>
      </div>
      {inv.status === "te_controleren" && inv.reasons.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm">{inv.reasons.map((r, i) => <li key={i}>{r.message}</li>)}</ul>}
      {inv.status === "geboekt" && inv.purchaseStatus === "te_controleren" && <p role="status" className="rounded-md border border-warning bg-warning/10 p-2 text-sm">Deze factuur staat in Aankoopfacturen nog op "te controleren". Keur ze daar goed om ze aan een betaling te kunnen koppelen; boek ze niet opnieuw.</p>}
      {inv.status === "geboekt" ? <p className="text-sm text-muted-foreground">Geboekt op {day(inv.postedAt)}{inv.postedMode === "automaat" ? " door de onbewaakte verwerking" : ""}. De betaling en de bank zijn niet aangeraakt. Boek deze factuur niet nog eens met de hand in het aankoopdagboek.</p> : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" disabled={check.isPending} onClick={() => check.mutate()}>Controleren</Button>
        </div>
      )}
      {preview?.status === "te_controleren" && <div role="status" className="rounded-md border border-warning bg-warning/10 p-3 text-sm"><p className="font-semibold">Kan niet automatisch geboekt worden:</p><ul className="list-disc space-y-1 pl-5">{preview.reasons.map((r, i) => <li key={i}>{r.message}</li>)}</ul></div>}
      {preview?.status === "klaar" && (
        <div className="space-y-3 rounded-md border border-primary/50 p-3">
          <p className="text-sm">Alle controles slagen. Loonperiode <strong>{month(preview.period)}</strong>. {preview.directDebit ? "Volgens de factuur en het Peppol-document wordt dit bedrag gedomicilieerd; hier wordt niets betaald." : "Er wordt niets betaald of klaargezet voor betaling."}</p>
          <Journal title="Divers dagboek" date={preview.diversDate} lines={preview.divers} />
          <Journal title="Aankoopdagboek" date={preview.aankoopDate} lines={preview.aankoop} />
          <Button type="button" disabled={!enabled || book.isPending} onClick={() => book.mutate()}>Beide dagboeken boeken</Button>
          {!enabled && <p className="text-sm text-muted-foreground">Boeken kan pas nadat het automatisch boeken is ingeschakeld.</p>}
        </div>
      )}
    </li>
  );
}

export function PayrollBookingView({ api }: { api: BookingApi }) {
  const qc = useQueryClient();
  const overview = useQuery({ queryKey: KEY, queryFn: () => api.overview() });
  const all = useMutation({ mutationFn: () => api.processAll(), onError: (e) => toast.error(message(e)), onSuccess: (r) => {
    if (r.status === "uitgeschakeld") toast.info("Automatisch boeken staat uit"); else toast.success(`${r.booked} geboekt, ${r.review} te controleren${r.skipped ? `, ${r.skipped} overgeslagen` : ""}${r.errors.length ? `, ${r.errors.length} mislukt` : ""}`);
    qc.invalidateQueries({ queryKey: KEY }); } });
  const data = overview.data;
  const [proposal, setProposal] = useState<Proposal>({ rows: [], open: [] });
  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <header className="space-y-1">
        <h1 className="text-2xl font-black uppercase tracking-tight">Loonfacturen boeken</h1>
        <p className="text-sm text-muted-foreground">Facturen van het sociaal secretariaat die via Peppol binnenkwamen, geboekt in het Divers dagboek en het Aankoopdagboek op basis van de originele PDF met journaalposten die in het Peppol-document zit. Bij de minste twijfel wordt er niets geboekt.</p>
      </header>
      {overview.isPending && <p className="text-sm text-muted-foreground">Laden…</p>}
      {overview.isError && <p role="alert" className="text-sm text-destructive">De gegevens konden niet geladen worden.</p>}
      {data && !data.ready && <p role="note" className="rounded-md border p-3 text-sm">Dit onderdeel is voorbereid maar nog niet geactiveerd. Er wordt niets geboekt.</p>}
      {data?.ready && (<>
        <p role="status" className={`rounded-md border p-3 text-sm ${data.enabled ? "border-primary bg-primary/10" : ""}`}>{data.enabled ? `Automatisch boeken staat aan.${data.unattended && data.unattendedFrom ? ` Onbewaakt vanaf ${day(data.unattendedFrom)}.` : " Onbewaakt boeken staat uit."}` : "Automatisch boeken staat uit. Je kunt facturen controleren, maar er wordt niets geboekt."}</p>
        <Card id="pb-invoices" title="Loonfacturen">
          <Button type="button" disabled={!data.enabled || all.isPending} onClick={() => all.mutate()}>Alle nieuwe facturen verwerken</Button>
          {data.invoices.length === 0 ? <p className="text-sm text-muted-foreground">Nog geen facturen van het sociaal secretariaat ontvangen.</p>
            : <ul className="space-y-3">{data.invoices.map((inv) => <InvoiceCard key={inv.id} inv={inv} enabled={data.enabled} api={api} onProposal={setProposal} />)}</ul>}
        </Card>
        <Settings data={data} api={api} proposal={proposal} />
      </>)}
    </div>
  );
}

export function PayrollBookingPage() {
  const overview = useServerFn(payrollBookingOverview), save = useServerFn(savePayrollBookingSettings);
  const preview = useServerFn(previewPayrollInvoice), one = useServerFn(processPayrollInvoice), all = useServerFn(processPayrollInvoices);
  const api: BookingApi = {
    overview: () => overview(), save: (data) => save({ data }),
    preview: (invoiceId) => preview({ data: { invoiceId } }), process: (invoiceId) => one({ data: { invoiceId } }), processAll: () => all(),
  };
  return <PayrollBookingView api={api} />;
}
