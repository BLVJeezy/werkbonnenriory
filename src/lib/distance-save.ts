/**
 * Wie de berekende kilometers op de taak mag bewaren.
 * - "own": beheerder en klassieke ploeglogin bewaren met hun eigen rechten (bestaand gedrag).
 * - "server": een medewerker met eigen login mag zelf geen administratieve velden wijzigen; de server bewaart
 *   de door hemzelf berekende afstand, maar alleen zolang er nog geen afstand staat, zodat een door de
 *   beheerder ingevuld aantal nooit overschreven wordt.
 * - "none": niets bewaren.
 */
export type DistanceSave = "own" | "server" | "none";

export function distanceSavePlan(o: { km: number | null; isAdmin: boolean; personalEmployee: boolean; currentKm: number | null }): DistanceSave {
  if (o.km == null) return "none";
  if (o.isAdmin || !o.personalEmployee) return "own";
  return o.currentKm == null ? "server" : "none";
}
