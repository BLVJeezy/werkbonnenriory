import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { myTenant } from "./my-tenant";
import { companyProductGroups, type DashboardProduct } from "./product-revenue";

const NO_PRODUCTS: DashboardProduct[] = [];

export function useDashboardProducts() {
  const tenant = useQuery({ queryKey: ["mijn-bedrijf"], queryFn: myTenant, staleTime: 300_000 });
  const catalogue = useQuery({
    queryKey: ["dashboard-catalogue", tenant.data?.id],
    enabled: !!tenant.data?.id,
    queryFn: async () => {
      if (!tenant.data?.id) throw new Error("Geen bedrijf geselecteerd");
      const products: DashboardProduct[] = [];
      for (;;) {
        const { data, error } = await supabase.from("products").select("id, name")
          .eq("tenant_id", tenant.data.id).order("id").range(products.length, products.length + 999);
        if (error) throw error;
        if (!data?.length) return products;
        products.push(...data);
      }
    },
  });
  // Stable references: the dashboard memoises its product totals on them.
  const products = catalogue.data ?? NO_PRODUCTS;
  const home = tenant.data?.isHome === true;
  const groups = useMemo(() => companyProductGroups(products, home), [products, home]);
  return {
    tenant: tenant.data,
    products,
    groups,
    ready: !!tenant.data && catalogue.isSuccess,
    error: tenant.error ?? catalogue.error,
  };
}