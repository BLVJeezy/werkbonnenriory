import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { loadPostedPayrollInvoices, periodLabel, type PostedPayrollInvoice } from "@/lib/payroll-booking/posted";

/** Booked payroll invoices; an empty list while the feature's database part is not applied or without access. */
export function usePostedPayrollInvoices() {
  return useQuery({ queryKey: ["payroll-booking", "posted"], queryFn: () => loadPostedPayrollInvoices(supabase), staleTime: 30_000 });
}

export function PostedNoticeView({ posted }: { posted: PostedPayrollInvoice }) {
  const period = periodLabel(posted.period), day = posted.postedAt ? new Date(posted.postedAt).toLocaleDateString("nl-BE", { timeZone: "Europe/Brussels" }) : null;
  return (
    <p role="status" className="rounded border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
      <strong>Al geboekt via Loonfacturen boeken</strong>{period ? ` (lonen ${period})` : ""}{day ? ` op ${day}` : ""}: Divers dagboek en Aankoopdagboek. Niet opnieuw boeken in Boekhouding; goedkeuren en betalen hier blijft gewoon mogelijk.{" "}
      <Link to="/loonfacturen" className="underline">Bekijk bij Loonfacturen</Link>
    </p>
  );
}

/** On a purchase invoice: shown only when this invoice was booked through Loonfacturen boeken. */
export function PayrollPostedNotice({ purchaseInvoiceId }: { purchaseInvoiceId: string }) {
  const { data = [] } = usePostedPayrollInvoices();
  const posted = data.find((p) => p.purchaseInvoiceId === purchaseInvoiceId);
  return posted ? <PostedNoticeView posted={posted} /> : null;
}
