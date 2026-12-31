import { useState } from "react";
import { CalendarIcon } from "lucide-react";
import { nlBE } from "date-fns/locale";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { brusselsDay, serviceText, type ServiceRange } from "@/lib/service-date";

const toDate = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const toDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Kalenderkeuze voor één prestatiedag of een periode; dagen na vandaag zijn niet te kiezen. */
export function ServiceDatePicker({ value, onChange, label, clearable = false, disabled = false }: { value: ServiceRange | null; onChange: (v: ServiceRange | null) => void; label: string; clearable?: boolean; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [several, setSeveral] = useState(false);
  const today = toDate(brusselsDay());
  const period = several || (!!value && value.start !== value.end);
  const shared = {
    locale: nlBE, today, defaultMonth: value ? toDate(value.end) : today, endMonth: today,
    disabled: { after: today }, autoFocus: true, className: "pointer-events-auto p-3",
  };
  return (
    <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v) setSeveral(false); }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled} aria-label={`${label}: ${value ? serviceText(value) : "nog niet gekozen"}`} className={cn("h-11 w-full justify-start gap-2 text-left font-mono font-normal sm:w-auto sm:min-w-56", !value && "text-muted-foreground")}>
          <CalendarIcon className="h-4 w-4 shrink-0" />{value ? serviceText(value) : "Kies datum"}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto max-w-[calc(100vw_-_1rem)] p-0" align="start">
        {period
          ? <Calendar {...shared} mode="range" selected={value ? { from: toDate(value.start), to: toDate(value.end) } : undefined} onSelect={(r) => { if (r?.from) onChange({ start: toDay(r.from), end: toDay(r.to ?? r.from) }); }} />
          : <Calendar {...shared} mode="single" selected={value ? toDate(value.start) : undefined} onSelect={(d) => { if (!d) return; onChange({ start: toDay(d), end: toDay(d) }); setOpen(false); }} />}
        <div className="flex flex-wrap items-center gap-2 border-t p-3">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={period} onChange={(e) => { setSeveral(e.target.checked); if (!e.target.checked && value) onChange({ start: value.end, end: value.end }); }} />
            Meerdere dagen
          </label>
          <div className="ml-auto flex gap-2">
            {clearable && value && <Button type="button" variant="ghost" size="sm" onClick={() => { onChange(null); setOpen(false); }}>Wissen</Button>}
            {period && <Button type="button" size="sm" onClick={() => setOpen(false)}>Klaar</Button>}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
