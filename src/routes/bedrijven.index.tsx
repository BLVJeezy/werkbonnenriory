import { createFileRoute, Navigate } from "@tanstack/react-router";
import { CompanyChooser } from "@/components/bedrijven/CompanyLayout";
import { usePilot } from "@/components/bedrijven/context";

export const Route = createFileRoute("/bedrijven/")({ component: BedrijvenIndex });

function BedrijvenIndex() {
  const { memberships } = usePilot();
  const only = memberships.length === 1 ? memberships[0] : undefined;
  if (only) return <Navigate to="/bedrijven/$companyId" params={{ companyId: only.company.id }} replace />;
  return <CompanyChooser />;
}
