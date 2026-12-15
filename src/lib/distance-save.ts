/**
 * Hoe de berekende kilometers op de taak bewaard worden. De kilometers horen bij de taak van de ploeg,
 * niet bij de persoon die ze opent.
 * - "own": de beheerder bewaart met zijn eigen rechten en mag een bestaand aantal vervangen.
 * - "server": voor elke ploeglogin of medewerker bewaart de server de afstand, maar alleen zolang er nog
 *   geen staat, zodat een door de beheerder ingevuld aantal nooit overschreven wordt.
 * - "none": niets bewaren.
 */
export type DistanceSave = "own" | "server" | "none";

export function distanceSavePlan(o: { km: number | null; isAdmin: boolean; currentKm: number | null }): DistanceSave {
  if (o.km == null) return "none";
  if (o.isAdmin) return "own";
  return o.currentKm == null ? "server" : "none";
}
