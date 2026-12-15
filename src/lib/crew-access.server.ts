/**
 * Een ploeg waarvoor prijzen of klantgegevens verborgen zijn, kan haar taken niet meer rechtstreeks uit de tabellen lezen.
 * Servercode die in haar naam een taak verwerkt (werkbon mailen, voorbeeld, sms, kilometers) heeft de volledige rij wel nodig.
 * Deze helper geeft de gewone verbinding van de gebruiker terug wanneer die volstaat, en anders — pas nadat de database
 * bevestigde dat de taak van haar ploeg is — een verbinding met volledige rechten binnen het eigen bedrijf.
 * Wat de functie daarna terugstuurt, moet ze zelf blijven afschermen.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export async function workOrderReadDb<C>(supabase: C, userId: string, workOrderId: string): Promise<C> {
  const { data: restricted } = await (supabase as Any).rpc("crew_is_restricted");
  if (restricted !== true) return supabase;
  const { data: owns } = await (supabase as Any).rpc("crew_owns_work_order", { _id: workOrderId, _open: false });
  if (owns !== true) throw new Error("Werkbon niet gevonden of geen toegang");
  const { adminDbForUser } = await import("./tenant.server");
  return (await adminDbForUser(userId)) as unknown as C;
}
