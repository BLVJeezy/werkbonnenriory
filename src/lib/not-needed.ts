/** "Niet meer nodig": reden is verplicht bij wegzetten en blijft intern (nooit klant, portaal, sms of mail). */
export const NOT_NEEDED_REASON_MAX = 1000;
export const NO_REASON_LABEL = "Geen reden vastgelegd";

/** Trimt de reden; leeg of enkel witruimte geeft null (= niet toegestaan). */
export function normalizeNotNeededReason(raw: string | null | undefined): string | null {
  const reason = (raw ?? "").replace(/\u00a0/g, " ").trim().slice(0, NOT_NEEDED_REASON_MAX).trim();
  return reason ? reason : null;
}

/** Eén update: markering + reden samen; het moment zet de database zelf in dezelfde stap. */
export function markNotNeededPatch(raw: string | null | undefined): { not_needed: true; not_needed_reason: string } {
  const reason = normalizeNotNeededReason(raw);
  if (!reason) throw new Error("Geef een reden op waarom deze taak niet meer nodig is.");
  return { not_needed: true, not_needed_reason: reason };
}

/** Herstellen raakt alleen de markering; dag, ploeg en activiteit blijven staan. */
export function restoreNotNeededPatch(): { not_needed: false } {
  return { not_needed: false };
}

export type NotNeededSource = {
  id: string;
  number: number | null;
  customer_name: string | null;
  scheduled_date: string | null;
  not_needed: boolean;
  not_needed_reason: string | null;
  not_needed_at: string | null;
};

/** Rijen voor de aparte lijst: alleen weggezette taken, nieuwste eerst, oude zonder datum onderaan. Niets wordt verzonnen. */
export function notNeededListRows<T extends NotNeededSource>(rows: T[]) {
  return rows
    .filter((row) => row.not_needed)
    .map((row) => ({
      ...row,
      reasonLabel: normalizeNotNeededReason(row.not_needed_reason) ?? NO_REASON_LABEL,
      hasReason: normalizeNotNeededReason(row.not_needed_reason) !== null,
    }))
    .sort((a, b) => (b.not_needed_at ?? "").localeCompare(a.not_needed_at ?? ""));
}
