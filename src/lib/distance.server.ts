import { destinationAddress } from "@/lib/address";
import { branchesByProximity } from "@/lib/branches";
import { geocodeCandidates } from "@/lib/geocode-candidates";
import { ownSettings } from "@/lib/tenant-settings";

const UA = "RioryWerkbonnen/1.0 (info@riory.be)";

async function geocodeOnce(q: string): Promise<[number, number] | null> {
  const r = await fetch(
    `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=be,nl&q=${encodeURIComponent(q)}`,
    { headers: { "User-Agent": UA } },
  );
  if (!r.ok) return null;
  const j = (await r.json()) as { lat: string; lon: string }[];
  return j[0] ? [Number(j[0].lon), Number(j[0].lat)] : null;
}

/** Probeert het adres van precies naar ruw; als laatste de postcode, zodat een tikfout nooit de kilometers wegneemt. */
export async function geocode(q: string): Promise<[number, number] | null> {
  for (const c of geocodeCandidates(q)) {
    const hit = await geocodeOnce(c);
    if (hit) return hit;
  }
  return null;
}

async function routeKm(a: [number, number], b: [number, number]): Promise<number | null> {
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.join(",")};${b.join(",")}?overview=false`, {
    headers: { "User-Agent": UA },
  });
  if (!r.ok) return null;
  const j = (await r.json()) as { routes?: { distance: number }[] };
  const meters = j.routes?.[0]?.distance;
  if (meters == null) return null;
  return Math.round((meters * 2) / 100) / 10;
}

export type Origin = { km: number | null; branchId: string | null; branchName: string | null };

/**
 * Round-trip km vanaf de dichtstbijzijnde actieve vestiging (rijafstand van de twee
 * hemelsbreed dichtste vergeleken). Zonder vestigingen: het algemene vertrekadres.
 */
export async function nearestOrigin(supabase: any, destination: string, forcedBranchId?: string | null): Promise<Origin> {
  const b = await geocode(destination);
  if (!b) return { km: null, branchId: null, branchName: null };
  const { data: branches } = await supabase.from("branches").select("id, name, lat, lon, active, dutch_billing");
  const all = (branches ?? []) as { id: string; name: string; lat: number | null; lon: number | null; active: boolean }[];
  const forced = forcedBranchId ? all.find((x) => x.id === forcedBranchId && x.lat != null) : undefined;
  const candidates = forced ? [forced] : branchesByProximity(all, b).slice(0, 2);
  if (candidates.length) {
    let best: Origin = { km: null, branchId: null, branchName: null };
    for (const c of candidates) {
      const km = await routeKm([c.lon as number, c.lat as number], b);
      if (km != null && (best.km == null || km < best.km)) best = { km, branchId: c.id, branchName: c.name };
    }
    return best;
  }
  // Een ploeg leest het vertrekadres via de afgeschermde leesweg; de beheerder en servertaken rechtstreeks.
  const s = (await ownSettings(supabase.from("settings").select("base_address")).maybeSingle()).data
    ?? (await supabase.rpc("company_settings").select("base_address").maybeSingle()).data;
  const a = s ? await geocode(s.base_address) : null;
  return { km: a ? await routeKm(a, b) : null, branchId: null, branchName: null };
}

type DistanceRow = Parameters<typeof destinationAddress>[0] & { id: string; distance_km: number | string | null; paid_at: string | null; customer_id: string | null };

/**
 * Kilometers voor een taak die er nog geen heeft, vlak vóór het factureren: zo krijgt een werkbon die niemand
 * meer geopend heeft toch zijn kilometers. Een al afgerekende bon blijft zoals hij betaald is.
 * Geeft het aantal km terug dat op de factuur hoort (bestaand, nieuw berekend of null).
 */
export async function fillMissingDistance(supabase: any, wo: DistanceRow): Promise<number | null> {
  if (wo.distance_km != null) return Number(wo.distance_km);
  const destination = destinationAddress(wo);
  if (wo.paid_at || !destination) return null;
  try {
    const { data: cust } = wo.customer_id ? await supabase.from("customers").select("branch_id, branch_manual").eq("id", wo.customer_id).maybeSingle() : { data: null };
    const o = await nearestOrigin(supabase, destination, cust?.branch_manual ? cust.branch_id : null);
    if (o.km == null) return null;
    const { error } = await supabase.from("work_orders").update({ distance_km: o.km, branch_id: o.branchId }).eq("id", wo.id).is("distance_km", null);
    if (error) console.error("fillMissingDistance: afstand niet bewaard", error.message);
    return o.km;
  } catch (e) {
    console.error("fillMissingDistance", e instanceof Error ? e.message : e);
    return null;
  }
}
