import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { disabledModules, type ModuleKey } from "@/lib/modules";
import { ownSettings } from "@/lib/tenant-settings";

export const MODULES_QUERY_KEY = ["onderdelen"] as const;
const NONE: ReadonlySet<ModuleKey> = new Set();

/**
 * Welke onderdelen de beheerder verborgen heeft. `ready` is false tijdens het laden, zodat een
 * verborgen pagina niet even opflitst. Lukt het lezen niet, dan geldt de vroegere werking (alles
 * zichtbaar): de schakelaars zijn een weergavekeuze, de toegang zelf zit in de rollen en de database.
 */
export function useDisabledModules(): { disabled: ReadonlySet<ModuleKey>; ready: boolean } {
  const q = useQuery({
    queryKey: MODULES_QUERY_KEY,
    queryFn: async () => {
      const { data, error } = await ownSettings(supabase.from("settings").select("disabled_modules")).maybeSingle();
      if (error) throw error;
      return data?.disabled_modules ?? [];
    },
    staleTime: 60_000,
  });
  return { disabled: q.data ? disabledModules(q.data) : NONE, ready: !q.isPending };
}
