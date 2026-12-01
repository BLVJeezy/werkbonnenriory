import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { belgianHolidays, type HolidayParameter } from "@/lib/tikklok/paid-holidays";

export function PayrollHolidays({ value, onChange }: { value: HolidayParameter[]; onChange: (rows: HolidayParameter[]) => void }) {
  const [year, setYear] = useState(new Date().getFullYear());
  function update(holidayDate: string, key: "hours" | "amount" | "replacementDate", raw: string) {
    const current = value.find((p) => p.holidayDate === holidayDate) ?? { holidayDate, replacementDate: null, hours: null, amount: null };
    const next = { ...current, [key]: key === "replacementDate" ? raw || null : raw.trim() === "" ? null : Number(raw.replace(",", ".")) };
    onChange([...value.filter((p) => p.holidayDate !== holidayDate), next]);
  }
  return <fieldset className="col-span-2 space-y-4 border-t border-border pt-4">
    <legend className="font-semibold">Betaalde wettelijke feestdagen</legend>
    <div className="max-w-36"><Label htmlFor="holiday-year">Kalenderjaar</Label><Input id="holiday-year" type="number" min={2000} max={2100} value={year} onChange={(e) => { const y = Number(e.target.value); if (y >= 2000 && y <= 2100) setYear(y); }} /></div>
    <p className="text-sm text-muted-foreground">Vast rooster: gewone daguren uit het dossier. Variabel rooster: bevestig uren of feestdagloon. Weekend of sluitingsdag: vul de afgesproken vervangingsdag in. Bij maandloon is de feestdag al inbegrepen.</p>
    {belgianHolidays(year).map((holiday) => {
      const p = value.find((p) => p.holidayDate === holiday.date);
      return <div key={holiday.date} className="grid grid-cols-1 gap-3 border-b border-border pb-4 sm:grid-cols-3">
        <div className="sm:col-span-3 font-medium text-sm">{holiday.name} · {new Date(`${holiday.date}T12:00:00Z`).toLocaleDateString("nl-BE", { weekday: "short", day: "numeric", month: "long" })}</div>
        <div><Label htmlFor={`replacement-${holiday.date}`}>Vervangingsdag</Label><Input id={`replacement-${holiday.date}`} type="date" value={p?.replacementDate ?? ""} onChange={(e) => update(holiday.date, "replacementDate", e.target.value)} /></div>
        <div><Label htmlFor={`hours-${holiday.date}`}>Betaalde uren</Label><Input id={`hours-${holiday.date}`} inputMode="decimal" placeholder="Volgens rooster" value={p?.hours == null ? "" : String(p.hours).replace(".", ",")} onChange={(e) => update(holiday.date, "hours", e.target.value)} /></div>
        <div><Label htmlFor={`amount-${holiday.date}`}>Feestdagloon bruto (€)</Label><Input id={`amount-${holiday.date}`} inputMode="decimal" placeholder="Uren × uurloon" value={p?.amount == null ? "" : String(p.amount).replace(".", ",")} onChange={(e) => update(holiday.date, "amount", e.target.value)} /></div>
      </div>;
    })}
    <p className="text-sm text-muted-foreground">0 uren / € 0: geen recht na controle. Afwezigheid, arbeid op een feestdag, inhaalrust en beëindiging van het contract vereisen controle door het sociaal secretariaat.</p>
  </fieldset>;
}