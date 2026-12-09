import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useFinanceAuth } from "@/lib/finance-auth";
import { useFinanceCompany } from "@/lib/use-finance-company";
import { Bank } from "./boekhouding";

export const Route = createFileRoute("/_authenticated/bank")({
  head: () => ({ meta: [
    { title: "Bank — Riory Werkbonnen" },
    { name: "description", content: "Bankverrichtingen via Ponto of CODA en bestaande facturen afletteren bij Riory." },
    { property: "og:title", content: "Bank — Riory Werkbonnen" },
    { property: "og:description", content: "Ponto, CODA-bankuittreksels en aflettering van Riory-bankverrichtingen." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
    { name: "robots", content: "noindex" },
  ] }),
  component: BankPage,
});

function BankPage() {
  const { user, loading } = useFinanceAuth();
  const { companies, companyId } = useFinanceCompany(!!user);
  if (loading) return <p className="text-sm text-muted-foreground">Laden…</p>;
  if (!user) return <p className="text-sm text-destructive">Bank is alleen beschikbaar voor beheerders.</p>;
  return <div className="min-w-0 space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
      <h1 className="text-2xl font-black">Bank</h1>
      <Link to="/boekhouding" search={{ tab: "rekeningen" }}><Button variant="outline" size="sm"><ArrowLeft className="mr-1 size-4" />Boekhouding</Button></Link>
    </div>
    {companies.isError ? <p role="alert" className="text-sm text-destructive">Bankgegevens kunnen niet worden geladen.</p>
      : companies.isPending || (companies.data?.length && !companyId) ? <p className="text-sm text-muted-foreground">Bankgegevens laden…</p>
      : companyId ? <Bank c={companyId} standalone />
      : <p className="text-sm text-muted-foreground">Geen toegankelijke Riory-boekhouding gevonden.</p>}
  </div>;
}