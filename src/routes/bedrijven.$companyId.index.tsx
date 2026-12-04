import { createFileRoute } from "@tanstack/react-router";
import { useCompany } from "@/components/bedrijven/context";
import { MyJobsScreen } from "@/components/bedrijven/MyJobs";
import { PlanningScreen } from "@/components/bedrijven/Planning";

export const Route = createFileRoute("/bedrijven/$companyId/")({ component: CompanyHome });

// Zaakvoerder en planner openen op de planning, een uitvoerder op het eigen werk.
function CompanyHome() {
  const { role } = useCompany();
  return role === "technician" ? <MyJobsScreen /> : <PlanningScreen />;
}
