import { createFileRoute } from "@tanstack/react-router";
import { DeliveryNotesScreen } from "@/components/bedrijven/DeliveryNotes";

export const Route = createFileRoute("/bedrijven/$companyId/leverbonnen")({ component: DeliveryNotesScreen });
