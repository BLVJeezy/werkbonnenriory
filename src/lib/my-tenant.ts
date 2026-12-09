import { supabase } from "@/integrations/supabase/client";

/** Het bedrijf van de aangemelde gebruiker. `isHome` = het eerste bedrijf (Riory), waarvan de bestaande bestandspaden zijn. */
export type MyTenant = { id: string; name: string; isHome: boolean; lockedModules: string[]; optionsOff: string[] };

let cache: { userId: string; promise: Promise<MyTenant | null> } | null = null;

export async function myTenant(): Promise<MyTenant | null> {
  const { data: { session } } = await supabase.auth.getSession();
  const userId = session?.user.id;
  if (!userId) return null;
  if (cache?.userId !== userId) {
    cache = {
      userId,
      promise: (async () => {
        const [{ data, error }, options] = await Promise.all([supabase.rpc("my_tenant"), supabase.rpc("my_tenant_options")]);
        if (error) throw error;
        const row = data?.[0];
        // Lukt het lezen van de keuzes niet, dan geldt de vroegere werking: niets uitgezet.
        return row ? { id: row.id, name: row.name, isHome: row.is_home, lockedModules: row.locked_modules ?? [], optionsOff: options.error ? [] : options.data ?? [] } : null;
      })(),
    };
  }
  try { return await cache.promise; } catch (error) { cache = null; throw error; }
}

/** Bestanden van het eerste bedrijf houden hun bestaande pad; elk ander bedrijf bewaart onder t/<bedrijf>/, wat de opslagregels afdwingen. */
export const tenantStoragePath = (tenant: Pick<MyTenant, "id" | "isHome"> | null, path: string) =>
  !tenant || tenant.isHome ? path : `t/${tenant.id}/${path}`;

export async function storagePathForMe(path: string): Promise<string> {
  return tenantStoragePath(await myTenant(), path);
}
