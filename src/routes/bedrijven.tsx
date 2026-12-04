import { useEffect, useState } from "react";
import { createFileRoute, Outlet } from "@tanstack/react-router";
import { PILOT_PRODUCT_NAME, PilotShell, type PilotRuntime } from "@/components/bedrijven/Shell";
import { createPilotTransport } from "@/lib/bedrijven/client";
import { pilotConfigFromBuild } from "@/lib/bedrijven/config";

// Aparte omgeving voor andere bedrijven: eigen backend en eigen login, geen link vanuit de bestaande app.
// Zonder geldige pilotconfiguratie blijft dit scherm dicht (zie src/lib/bedrijven/config.ts).
let runtime: PilotRuntime | null = null;
function resolveRuntime(): PilotRuntime {
  if (!runtime) {
    const config = pilotConfigFromBuild(window.location.origin);
    runtime = config.ok ? { state: "ready", transport: createPilotTransport(config) } : { state: "closed" };
  }
  return runtime;
}

export const Route = createFileRoute("/bedrijven")({
  head: () => ({
    meta: [
      { title: PILOT_PRODUCT_NAME },
      { name: "description", content: "Planning, klanten en werkbonnen voor uw eigen bedrijf." },
      { property: "og:title", content: PILOT_PRODUCT_NAME },
      { property: "og:description", content: "Planning, klanten en werkbonnen voor uw eigen bedrijf." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "apple-mobile-web-app-title", content: "Werkbonnen" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: BedrijvenRoute,
});

function BedrijvenRoute() {
  const [state, setState] = useState<PilotRuntime>({ state: "loading" });
  useEffect(() => setState(resolveRuntime()), []);
  return (
    <PilotShell runtime={state}>
      <Outlet />
    </PilotShell>
  );
}
