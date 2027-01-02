import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { fetchAll } from "@/lib/fetch-all";
import { useFinanceCompany } from "@/lib/use-finance-company";
import { toBankLinkStatus, type BankLinkStatus } from "@/lib/bank-link-status";

/** Bankkoppeling per verkoopfactuur van deze app (sleutel = factuur-id), voor wie de boekhouding mag zien. */
export function useBankLinkByInvoice(enabled = true) {
  const { companyId } = useFinanceCompany(enabled);
  return useQuery({
    queryKey: ["fin", "bank-link-by-invoice", companyId], enabled: enabled && !!companyId, staleTime: 30_000,
    queryFn: async () => {
      const rows = await fetchAll<Record<string, unknown>>((a, b) => supabase.rpc("fin_bank_link_status", { _company: companyId }).not("local_invoice_id", "is", null).order("invoice_id").range(a, b));
      const over = await fetchAll<{ invoice_id: string; amount: number }>((a, b) => supabase.from("fin_customer_overpayments").select("invoice_id, amount").eq("company_id", companyId).is("reviewed_at", null).order("id").range(a, b));
      const overpaid = new Map<string, number>();
      for (const o of over) overpaid.set(o.invoice_id, (overpaid.get(o.invoice_id) ?? 0) + Number(o.amount));
      const map = new Map<string, BankLinkStatus>();
      for (const row of rows) { const st = toBankLinkStatus(row); if (st.local_invoice_id) map.set(st.local_invoice_id, { ...st, overpaid: overpaid.get(st.invoice_id) ?? 0 }); }
      return map;
    },
  });
}
