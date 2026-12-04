import { createFileRoute } from "@tanstack/react-router";
import { MyJobsScreen } from "@/components/bedrijven/MyJobs";

export const Route = createFileRoute("/bedrijven/$companyId/mijn-werk")({ component: MyJobsScreen });
