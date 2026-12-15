import { repeatLabel, type RepeatUnit } from "./recurrence";

/**
 * Frequentie per lijn van een contractvoorstel. Een lijn zonder eigen frequentie volgt die van het voorstel.
 * Elke frequentie wordt na akkoord een eigen contract, zodat planning en facturatie per beurt
 * hun bestaande regels houden.
 */
export type Frequency = { every: number; unit: RepeatUnit };
type WithFrequency = { repeatEvery?: number | null | undefined; repeatUnit?: string | null | undefined };

const UNITS: readonly string[] = ["week", "maand", "jaar"];

/** Leest "6-maand"; null bij leeg of ongeldig, zodat de lijn de frequentie van het voorstel volgt. */
export function parseFrequency(value: string | null | undefined): Frequency | null {
  const [every, unit] = (value ?? "").split("-");
  const n = Number(every);
  if (!Number.isInteger(n) || n < 1 || n > 520 || !unit || !UNITS.includes(unit)) return null;
  return { every: n, unit: unit as RepeatUnit };
}

export const frequencyKey = (f: Frequency) => `${f.every}-${f.unit}`;
export const frequencyLabel = (f: Frequency) => repeatLabel(f.every, f.unit);

/** De frequentie van één lijn: zijn eigen keuze, anders die van het voorstel. */
export function lineFrequency(line: WithFrequency, fallback: Frequency): Frequency {
  return parseFrequency(`${line.repeatEvery ?? ""}-${line.repeatUnit ?? ""}`) ?? fallback;
}

/** Verdeelt lijnen per frequentie, in de volgorde waarin elke frequentie het eerst voorkomt; lijnen houden hun volgorde. */
export function splitByFrequency<T extends WithFrequency>(lines: T[], fallback: Frequency): (Frequency & { lines: T[] })[] {
  const out: (Frequency & { lines: T[] })[] = [];
  for (const line of lines) {
    const f = lineFrequency(line, fallback);
    const hit = out.find((g) => g.every === f.every && g.unit === f.unit);
    if (hit) hit.lines.push(line);
    else out.push({ ...f, lines: [line] });
  }
  return out;
}
