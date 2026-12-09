/**
 * Eén leespunt voor "de instellingen van dit bedrijf". Elk bedrijf heeft precies één instellingenrij
 * (unieke sleutel op tenant_id); er bestaat dus geen vaste rij 1 meer waar code naar mag verwijzen.
 *
 * - Met een bedrijf (`tenantId`): uitdrukkelijk die rij. Verplicht voor code die met volledige rechten
 *   en buiten `tenantDb` werkt, want daar schermt de database niets af.
 * - Zonder: de rij die de vrager mag zien. Voor een aangemelde gebruiker laat de afscherming per
 *   bedrijf alleen de eigen rij door; een achtergrondtaak krijgt ze via `tenantDb`.
 *
 * Ziet de vrager toch meer dan één rij, dan mislukt `.single()`/`.maybeSingle()`: liever geen
 * instellingen dan die van een ander bedrijf.
 */
type Scopable<Q> = { gt(column: "id", value: number): Q; eq(column: "tenant_id", value: string): Q };

export function ownSettings<Q>(query: Q, tenantId?: string | null): Q {
  const q = query as unknown as Scopable<Q>;
  return tenantId ? q.eq("tenant_id", tenantId) : q.gt("id", 0);
}
