import { createFileRoute } from "@tanstack/react-router";
import { TeamScreen } from "@/components/bedrijven/Team";

export const Route = createFileRoute("/bedrijven/$companyId/team")({ component: TeamScreen });
