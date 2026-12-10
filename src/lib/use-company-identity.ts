import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { myTenant } from "@/lib/my-tenant";
import { ownSettings } from "@/lib/tenant-settings";
import { companyProfile } from "@/lib/company-profile";
import rioryLogo from "@/assets/riory-mail-logo.png.asset.json";

/** Never show the home company's identity while the current company is unknown. */
export function useCompanyIdentity() {
  const tenant = useQuery({ queryKey: ["mijn-bedrijf"], queryFn: myTenant, staleTime: 300_000 });
  const settings = useQuery({ queryKey: ["factuurinstellingen"], queryFn: async () => (await ownSettings(supabase.from("settings").select("*")).single()).data });
  const home = tenant.data?.isHome === true;
  const profile = companyProfile({ ...settings.data, profile_fallback: home });
  const name = home ? "Riory Werkbonnen" : settings.data?.company_name?.trim() || tenant.data?.name || "Bedrijfsportaal";
  const logo = home ? rioryLogo.url : settings.data?.company_logo || null;
  return { home, ready: !!tenant.data && !!settings.data, profile, name, logo };
}
