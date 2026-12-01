/** Standalone test entry, not a production route. Actual Auth page + actual employee leaf routes. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, redirect } from "@tanstack/react-router";
import { Route as Auth } from "../routes/auth";
import { Route as Work } from "../routes/_authenticated/mijn-werk";
import { Route as Hours } from "../routes/_authenticated/mijn-uren";
import { Route as Documents } from "../routes/_authenticated/mijn-documenten";
import { Toaster } from "../components/ui/sonner";
import { supabase } from "./employee-portal-browser.fixture";
import "../styles.css";

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const root = createRootRoute({ component: () => <QueryClientProvider client={qc}><Outlet /><Toaster /></QueryClientProvider> });
const auth = Auth.update({ getParentRoute: () => root, path: "/auth" });
const signed = createRoute({ getParentRoute: () => root, id: "_authenticated", beforeLoad: async () => { if (!(await supabase.auth.getUser()).data.user) throw redirect({ to: "/auth" }); }, component: () => <main className="min-h-dvh bg-background p-4 text-foreground"><Outlet /></main> });
const work = Work.update({ getParentRoute: () => signed, path: "/mijn-werk" });
const hours = Hours.update({ getParentRoute: () => signed, path: "/mijn-uren" });
const documents = Documents.update({ getParentRoute: () => signed, path: "/mijn-documenten" });
const dashboard = createRoute({ getParentRoute: () => signed, path: "/dashboard", beforeLoad: () => { throw redirect({ to: "/mijn-werk" }); } });
const tree = root.addChildren([auth, signed.addChildren([work, hours, documents, dashboard])]);
const router = createRouter({ routeTree: tree, context: { queryClient: qc } });
const element = document.getElementById("fixture-root");
if (element) createRoot(element).render(<RouterProvider router={router} />);
