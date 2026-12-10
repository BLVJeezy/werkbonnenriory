import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { ownSettings } from "@/lib/tenant-settings";

/**
 * Of dit bedrijf vrijgesteld is van btw (kleineondernemersregeling). Tijdens het laden en bij een leesfout geldt
 * "niet vrijgesteld": de database weigert bij een vrijgesteld bedrijf toch elk document met btw.
 */
export function useVatExempt(): boolean {
  const q = useQuery({
    queryKey: ["btw-vrijstelling"],
    queryFn: async () => (await ownSettings(supabase.from("settings").select("vat_exempt")).maybeSingle()).data?.vat_exempt === true,
    staleTime: 60_000,
  });
  return q.data === true;
}
