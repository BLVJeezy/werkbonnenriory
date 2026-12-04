import { createFileRoute } from "@tanstack/react-router";
import { SettingsScreen } from "@/components/bedrijven/Settings";

export const Route = createFileRoute("/bedrijven/$companyId/instellingen")({ component: SettingsScreen });
