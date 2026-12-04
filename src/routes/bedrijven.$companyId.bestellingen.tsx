import { createFileRoute } from "@tanstack/react-router";
import { Message } from "@/components/bedrijven/parts";

export const Route = createFileRoute("/bedrijven/$companyId/bestellingen")({ component: Pending });

// Het scherm volgt nog; gegevenslaag en databasebestand staan klaar (docs/bedrijven-pilot.md).
function Pending() {
  return <Message>Dit onderdeel is nog niet beschikbaar.</Message>;
}
