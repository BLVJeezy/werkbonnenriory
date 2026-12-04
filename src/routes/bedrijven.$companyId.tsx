import { createFileRoute, Outlet } from "@tanstack/react-router";
import { CompanyLayout } from "@/components/bedrijven/CompanyLayout";

export const Route = createFileRoute("/bedrijven/$companyId")({ component: CompanyRoute });

function CompanyRoute() {
  const { companyId } = Route.useParams();
  return (
    <CompanyLayout companyId={companyId}>
      <Outlet />
    </CompanyLayout>
  );
}
