import { createFileRoute } from "@tanstack/react-router";
import { ActivitiesScreen } from "@/components/bedrijven/Activities";

export const Route = createFileRoute("/bedrijven/$companyId/activiteiten")({ component: ActivitiesScreen });
