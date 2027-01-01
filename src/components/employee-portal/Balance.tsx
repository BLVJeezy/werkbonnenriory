import { AlertTriangle } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { hoursDecimal, hoursMinutes } from "@/lib/tikklok/month-report";
import { getMyBalance } from "@/lib/tikklok/my-portal.functions";
import type { loadMyBalance, MyBalance } from "@/lib/tikklok/my-portal.server";
import { portalKeys } from "./shared";

const nl = (day: string) => day.split("-").reverse().join("/");

/** Zelfde saldo als op het overurenscherm van de beheerder; ververst vanzelf na een correctie of goedkeuring. */
export function useMyBalance(enabled: boolean) {
  const load = useServerFn(getMyBalance);
  return useQuery({ queryKey: portalKeys.balance, queryFn: () => load(), enabled, refetchInterval: 30_000, refetchOnWindowFocus: true });
}

type Portal = Awaited<ReturnType<typeof loadMyBalance>>;
/** Het deel dat alleen vaste medewerkers hebben; `null` zolang het laadt en voor onderaannemers. */
export const staffPart = (data: Portal | undefined) => (data?.kind === "employee" ? data : null);

function Line({ label, minutes, sign = "", strong }: { label: string; minutes: number; sign?: string; strong?: boolean }) {
  return (
    <div className={`flex flex-wrap items-baseline justify-between gap-x-3 ${strong ? "border-t pt-2 font-bold" : ""}`}>
      <dt>{label}</dt><dd className="ml-auto whitespace-nowrap tabular-nums">{sign}{hoursMinutes(minutes)} · {hoursDecimal(minutes)}</dd>
    </div>
  );
}

export function BalanceCard({ balance, detail }: { balance: MyBalance; detail?: boolean }) {
  if (!balance) return <section className="rounded-lg border bg-card p-4"><h2 className="font-bold">Mijn overuren</h2><p className="mt-1 text-sm text-muted-foreground">Je weekuren staan nog niet in je dossier. Daarom is er nog geen saldo berekend. Vraag het aan je werkgever.</p></section>;
  const provisional = balance.reasons.length > 0;
  return (
    <section aria-labelledby="saldo-titel" className="rounded-lg border bg-card p-4">
      <h2 id="saldo-titel" className="font-bold">Mijn overuren</h2>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 tabular-nums" data-testid="saldo"><span className="text-2xl font-black">{hoursMinutes(balance.balanceMinutes)}</span><span className="text-sm">{hoursDecimal(balance.balanceMinutes)}</span><span className="text-sm text-muted-foreground">{provisional ? "voorlopig saldo" : "nog op te nemen"}</span></p>
      {provisional && (
        <div role="status" className="mt-3 rounded-lg border border-warning bg-warning/15 p-3 text-sm">
          <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4 shrink-0" aria-hidden />Voorlopig: dit wordt nog nagekeken</p>
          <ul className="mt-1 list-disc pl-5">{balance.reasons.map((r) => <li key={r.text}>{r.text}{r.days.length > 0 && ` (${r.days.slice(0, 3).map(nl).join(", ")}${r.days.length > 3 ? ` en ${r.days.length - 3} andere` : ""})`}</li>)}</ul>
        </div>
      )}
      <dl className="mt-3 space-y-1.5 text-sm">
        <Line label="Opgebouwd" minutes={balance.earnedMinutes} />
        {balance.correctedMinutes > 0 && <Line label="Beginsaldo en correcties" minutes={balance.correctedMinutes} sign="+ " />}
        <Line label="Gerecupereerd" minutes={balance.recoveredMinutes} sign="− " />
        <Line label="Uitbetaald" minutes={balance.paidMinutes} sign="− " />
        {balance.unmatchedMinutes > 0 && <Line label="Afboeking die nog nagekeken wordt, niet afgetrokken" minutes={balance.unmatchedMinutes} sign="+ " />}
        <Line label="Saldo" minutes={balance.balanceMinutes} strong />
      </dl>
      {balance.from && <p className="mt-2 text-xs text-muted-foreground">Periode: vanaf {nl(balance.from)}{balance.until && balance.until >= balance.from ? `, afgesloten weken tot en met ${nl(balance.until)}` : ""}. Een week met te weinig uren verlaagt je saldo niet.</p>}
      {detail && balance.weeks.length > 0 && (
        <details className="mt-3 border-t pt-3 text-sm">
          <summary className="min-h-9 cursor-pointer font-semibold">Laatste weken bekijken</summary>
          <ul className="divide-y">
            {balance.weeks.map((w) => (
              <li key={w.weekStart} className="py-2">
                <p className="font-semibold">Week van {nl(w.weekStart)}{w.current && " · loopt nog"}</p>
                <dl className="text-muted-foreground"><Line label="Gewerkt" minutes={w.worked} /><Line label="Te werken" minutes={w.expected} /><Line label="Overuren" minutes={w.over} />{w.extra > 0 && <Line label="Toegevoegd" minutes={w.extra} />}{w.recovered > 0 && <Line label="Gerecupereerd" minutes={w.recovered} />}{w.paid > 0 && <Line label="Uitbetaald" minutes={w.paid} />}</dl>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
