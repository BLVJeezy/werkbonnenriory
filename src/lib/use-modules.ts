import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { disabledModules, disabledOptions, optionEnabled, type ModuleKey, type OptionKey } from "@/lib/modules";
import { ownSettings } from "@/lib/tenant-settings";
import { myTenant } from "@/lib/my-tenant";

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
      // Onderdelen die voor dit bedrijf vergrendeld zijn, tellen als verborgen; vergrendelen kan alleen iets wegnemen.
      const tenant = await myTenant();
      return [...(data?.disabled_modules ?? []), ...(tenant?.lockedModules ?? [])];
    },
    staleTime: 60_000,
  });
  return { disabled: q.data ? disabledModules(q.data) : NONE, ready: !q.isPending };
}

/**
 * Of een keuze binnen een onderdeel voor dit bedrijf aan staat. Tijdens het laden en bij een leesfout geldt
 * de vroegere werking (aan): het is een weergavekeuze die de globale beheerder per bedrijf kan uitzetten.
 */
export function useOption(key: OptionKey): boolean {
  const { disabled } = useDisabledModules();
  const tenant = useQuery({ queryKey: ["mijn-bedrijf"], queryFn: myTenant, staleTime: 300_000 });
  return optionEnabled(key, disabledOptions(tenant.data?.optionsOff), disabled);
}
