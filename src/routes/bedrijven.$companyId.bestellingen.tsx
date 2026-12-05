import { createFileRoute } from "@tanstack/react-router";
import { ShopOrdersScreen } from "@/components/bedrijven/ShopOrders";

export const Route = createFileRoute("/bedrijven/$companyId/bestellingen")({ component: ShopOrdersScreen });
