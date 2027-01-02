import { FOLD_LABEL, isAmbiguous, type Fold } from "@/lib/tikklok/clock-edit";

/** In de nacht van de wintertijd komt een uur twee keer voor. Dan kiest de gebruiker zelf welke keer bedoeld is. */
export function FoldChoice({ label, day, time, value, onChange }: { label: string; day: string; time: string; value: Fold | undefined; onChange: (fold: Fold) => void }) {
  if (!day || !time || !isAmbiguous(day, time)) return null;
  return (
    <fieldset className="rounded-md border border-warning bg-warning/15 p-3 text-sm">
      <legend className="px-1 font-semibold">{label} {time} komt die nacht twee keer voor</legend>
      {(Object.keys(FOLD_LABEL) as Fold[]).map((fold) => (
        <label key={fold} className="flex min-h-9 items-center gap-2"><input type="radio" name={`fold-${label}`} className="size-4 accent-primary" checked={value === fold} onChange={() => onChange(fold)} />{FOLD_LABEL[fold]}</label>
      ))}
    </fieldset>
  );
}
