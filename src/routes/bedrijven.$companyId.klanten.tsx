import { createFileRoute } from "@tanstack/react-router";
import { CustomersScreen } from "@/components/bedrijven/Customers";

export const Route = createFileRoute("/bedrijven/$companyId/klanten")({ component: CustomersScreen });
