import type { QueryClient } from "@tanstack/react-query";

/**
 * Alles wat van geklokte uren, rooster, afwezigheid of overurencorrecties afhangt. Roep dit aan na elke wijziging
 * daarvan, zodat maandrooster, weektotalen en openstaand saldo zonder herladen mee veranderen.
 */
export function refreshHours(qc: QueryClient) {
  for (const key of ["tikklok:monthReport", "tikklok:clockWarnings", "tikklok:report", "tikklok:liveStatus", "tikklok:adminOvertime", "tikklok:overtimeShortfalls", "tikklok:timeChanges", "tikklok:timeEntryRequests"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}
