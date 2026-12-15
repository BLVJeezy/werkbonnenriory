/**
 * Volgorde van offertelijnen. De lijst op het scherm is de volgorde op het document:
 * lijnen onder dezelfde titel staan altijd bij elkaar, en een titel verhuist met al zijn lijnen.
 * Elke functie geeft dezelfde lijst terug wanneer er niets te verplaatsen valt.
 */
type Grouped = { group?: string | undefined };

/** Zet lijnen met dezelfde titel bij elkaar, op de plaats waar die titel het eerst voorkomt. */
export function keepGroupsTogether<T extends Grouped>(lines: T[]): T[] {
  const out: T[] = [];
  for (const line of lines) {
    const last = line.group ? out.map((x) => x.group).lastIndexOf(line.group) : -1;
    if (last >= 0) out.splice(last + 1, 0, line);
    else out.push(line);
  }
  return out.every((line, i) => line === lines[i]) ? lines : out;
}

/** Wisselt een lijn met de lijn erboven (-1) of eronder (1), alleen binnen dezelfde titel. */
export function moveLine<T extends Grouped>(lines: T[], index: number, dir: -1 | 1): T[] {
  const a = lines[index];
  const b = lines[index + dir];
  if (!a || !b || (a.group ?? "") !== (b.group ?? "")) return lines;
  const out = [...lines];
  out[index] = b;
  out[index + dir] = a;
  return out;
}

/** Opeenvolgende lijnen met dezelfde titel (of zonder titel) vormen één blok. */
function blocks<T extends Grouped>(lines: T[]): T[][] {
  const out: T[][] = [];
  for (const line of lines) {
    const current = out.at(-1);
    if (current && (current[0]?.group ?? "") === (line.group ?? "")) current.push(line);
    else out.push([line]);
  }
  return out;
}

/** Verplaatst een titel met al zijn lijnen één blok omhoog (-1) of omlaag (1). */
export function moveGroup<T extends Grouped>(lines: T[], group: string, dir: -1 | 1): T[] {
  const list = blocks(keepGroupsTogether(lines));
  const at = list.findIndex((block) => block[0]?.group === group);
  const own = list[at];
  const other = list[at + dir];
  if (!own || !other) return lines;
  list[at] = other;
  list[at + dir] = own;
  return list.flat();
}
