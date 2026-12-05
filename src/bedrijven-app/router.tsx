/**
 * Eigen router van het losse bouwdoel: uitsluitend de schermen van de bedrijvenomgeving, zonder de
 * buitenlaag, de adressen of de verbinding van de bestaande app. De schermen zelf zijn de echte
 * routebestanden uit src/routes/bedrijven*; alleen hun plaats in de boom wordt hier opnieuw bepaald.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Link, Outlet, redirect, RouterProvider, type AnyRoute } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { CenterCard } from "@/components/bedrijven/parts";
import { Toaster } from "@/components/ui/sonner";
import { Route as Index } from "@/routes/bedrijven.index";
import { Route as Company } from "@/routes/bedrijven.$companyId";
import { Route as Home } from "@/routes/bedrijven.$companyId.index";
import { Route as Jobs } from "@/routes/bedrijven.$companyId.mijn-werk";
import { Route as Customers } from "@/routes/bedrijven.$companyId.klanten";
import { Route as Activities } from "@/routes/bedrijven.$companyId.activiteiten";
import { Route as Team } from "@/routes/bedrijven.$companyId.team";
import { Route as Delivery } from "@/routes/bedrijven.$companyId.leverbonnen";
import { Route as Orders } from "@/routes/bedrijven.$companyId.bestellingen";
import { Route as Settings } from "@/routes/bedrijven.$companyId.instellingen";

function NotFound() {
  return (
    <CenterCard title="Pagina niet gevonden">
      <p>Deze pagina bestaat niet.</p>
      <Link to="/bedrijven" className="font-semibold text-primary underline">Naar het begin</Link>
    </CenterCard>
  );
}

/** `makeShell` levert de laag op /bedrijven: de echte (eigen backend) of die van de lokale demo. */
export function createBedrijvenRouter(makeShell: (parent: () => AnyRoute) => AnyRoute) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <Outlet />
        <Toaster richColors />
      </QueryClientProvider>
    ),
    notFoundComponent: NotFound,
  });
  const start = createRoute({
    getParentRoute: () => root,
    path: "/",
    beforeLoad: () => {
      throw redirect({ to: "/bedrijven", replace: true });
    },
  });
  const shell = makeShell(() => root);
  const company = Company.update({ getParentRoute: () => shell, path: "$companyId" } as never);
  const tree = root.addChildren([
    start,
    shell.addChildren([
      Index.update({ getParentRoute: () => shell, path: "/" } as never),
      company.addChildren([
        Home.update({ getParentRoute: () => company, path: "/" } as never),
        Jobs.update({ getParentRoute: () => company, path: "mijn-werk" } as never),
        Customers.update({ getParentRoute: () => company, path: "klanten" } as never),
        Activities.update({ getParentRoute: () => company, path: "activiteiten" } as never),
        Team.update({ getParentRoute: () => company, path: "team" } as never),
        Delivery.update({ getParentRoute: () => company, path: "leverbonnen" } as never),
        Orders.update({ getParentRoute: () => company, path: "bestellingen" } as never),
        Settings.update({ getParentRoute: () => company, path: "instellingen" } as never),
      ]),
    ]),
  ]);
  // De typen van de router horen bij de boom van de hoofdapp; deze losse boom heeft dezelfde adressen.
  return createRouter({ routeTree: tree, defaultNotFoundComponent: NotFound } as never);
}

export function mountBedrijven(router: ReturnType<typeof createBedrijvenRouter>) {
  const element = document.getElementById("app");
  if (element) createRoot(element).render(<RouterProvider router={router as never} />);
}
