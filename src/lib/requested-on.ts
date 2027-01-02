const DAY = new Intl.DateTimeFormat("nl-BE", { timeZone: "Europe/Brussels", day: "2-digit", month: "2-digit", year: "numeric" });

export type RequestDates = { received_at?: string | null; created_at?: string | null; source_message_id?: string | null };

/**
 * Wanneer een taak aangevraagd is, los van de dag waarop ze ingepland staat. Alleen weergave, Belgische kalenderdag.
 * Een taak uit een mail zonder ontvangstdatum is pas bij het inlezen aangemaakt: die dag is geen aanvraagdatum en blijft onbekend.
 */
export function requestedOn({ received_at, created_at, source_message_id }: RequestDates): string {
  const day = (value: string | null | undefined) => (value && Number.isFinite(Date.parse(value)) ? DAY.format(new Date(value)) : null);
  const received = day(received_at);
  if (received) return `Aangevraagd op ${received}`;
  const created = source_message_id ? null : day(created_at);
  return created ? `Aangemaakt op ${created}` : "Aanvraagdatum onbekend";
}
