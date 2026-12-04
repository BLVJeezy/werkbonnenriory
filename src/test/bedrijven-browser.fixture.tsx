/**
 * Losstaande testpagina, geen route van de app. De echte schermen van de bedrijvenomgeving draaien
 * hier tegen de database in het geheugen (twee verzonnen bedrijven), met de rechten zoals de database
 * ze afdwingt. Geen echte login, geen backend, geen bestaande gegevens.
 */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { Toaster } from "../components/ui/sonner";
import { PilotShell, type PilotRuntime } from "../components/bedrijven/Shell";
import { Route as Index } from "../routes/bedrijven.index";
import { Route as Company } from "../routes/bedrijven.$companyId";
import { Route as Home } from "../routes/bedrijven.$companyId.index";
import { Route as Jobs } from "../routes/bedrijven.$companyId.mijn-werk";
import { Route as Customers } from "../routes/bedrijven.$companyId.klanten";
import { Route as Activities } from "../routes/bedrijven.$companyId.activiteiten";
import { Route as Team } from "../routes/bedrijven.$companyId.team";
import { Route as Settings } from "../routes/bedrijven.$companyId.instellingen";
import { createBzDb, createTestTransport } from "./bedrijven-db";
import "../styles.css";

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let runtime: PilotRuntime = { state: "loading" };
const root = createRootRoute({ component: () => <QueryClientProvider client={qc}><Outlet /><Toaster richColors /></QueryClientProvider> });
const shell = createRoute({ getParentRoute: () => root, path: "/bedrijven", component: () => <PilotShell runtime={runtime}><Outlet /></PilotShell> });
const company = Company.update({ getParentRoute: () => shell, path: "$companyId" } as never);
const tree = root.addChildren([
  shell.addChildren([
    Index.update({ getParentRoute: () => shell, path: "/" } as never),
    company.addChildren([
      Home.update({ getParentRoute: () => company, path: "/" } as never),
      Jobs.update({ getParentRoute: () => company, path: "mijn-werk" } as never),
      Customers.update({ getParentRoute: () => company, path: "klanten" } as never),
      Activities.update({ getParentRoute: () => company, path: "activiteiten" } as never),
      Team.update({ getParentRoute: () => company, path: "team" } as never),
      Settings.update({ getParentRoute: () => company, path: "instellingen" } as never),
    ]),
  ]),
]);
const router = createRouter({ routeTree: tree, context: { queryClient: qc } });

void createBzDb().then((db) => {
  runtime = { state: "ready", transport: createTestTransport(db) };
  // Alleen voor de test: binnen dezelfde pagina navigeren (herladen wist de database in het geheugen).
  Object.assign(window, { fixtureCompanies: { A: db.companyA, B: db.companyB }, fixtureGo: (to: string) => router.navigate({ to } as never) });
  const element = document.getElementById("fixture-root");
  if (element) createRoot(element).render(<RouterProvider router={router} />);
});
