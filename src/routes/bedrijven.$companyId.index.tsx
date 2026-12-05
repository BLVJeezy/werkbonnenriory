import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useCompany } from "@/components/bedrijven/context";
import { Message } from "@/components/bedrijven/parts";
import { MyJobsScreen } from "@/components/bedrijven/MyJobs";
import { PlanningScreen } from "@/components/bedrijven/Planning";

export const Route = createFileRoute("/bedrijven/$companyId/")({ component: CompanyHome });

// Zaakvoerder en planner openen op de planning, een uitvoerder op het eigen werk.
function CompanyHome() {
  const { role, company } = useCompany();
  if (company.document_mode === "leverbonnen") {
    if (role === "technician") return <Message>Dit bedrijf gebruikt geen werkbonnen.</Message>;
    return <Navigate to="/bedrijven/$companyId/leverbonnen" params={{ companyId: company.id }} replace />;
  }
  return role === "technician" ? <MyJobsScreen /> : <PlanningScreen />;
}
