/** Standalone test entry, not a production route. Actual Auth page + actual employee leaf routes. */
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider, redirect } from "@tanstack/react-router";
import { Route as Auth } from "../routes/auth";
import { Route as Work } from "../routes/_authenticated/mijn-werk";
import { Route as Hours } from "../routes/_authenticated/mijn-uren";
import { Route as Documents } from "../routes/_authenticated/mijn-documenten";
import { Toaster } from "../components/ui/sonner";
import { Route as Planning } from "../routes/_authenticated/planning";
import { RoleGrants } from "../components/employee-portal/RoleGrants";
import { Route as Notices } from "../routes/_authenticated/meldingen";
import { ClockAccess, ClockCutover } from "../components/employee-portal/ClockAccess";
import { NoticeCenter } from "../components/employee-portal/Notices";
import { fixtureReadCount } from "./clock-notices-browser.fixture";
import { Route as Payroll } from "../routes/_authenticated/loonbetalingen";
import { fixturePayslipIds, fixtureTryPayslip } from "./payroll-browser.fixture";
import { supabase, fixtureIsAdmin } from "./employee-portal-browser.fixture";
import { fixtureExpireGrants } from "./role-grants-browser.fixture";
import { ids, pids } from "./role-grants-db";
import "../styles.css";

const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const root = createRootRoute({ component: () => <QueryClientProvider client={qc}><Outlet /><Toaster /></QueryClientProvider> });
const auth = Auth.update({ getParentRoute: () => root, path: "/auth" });
const signed = createRoute({ getParentRoute: () => root, id: "_authenticated", beforeLoad: async () => { if (!(await supabase.auth.getUser()).data.user) throw redirect({ to: "/auth" }); }, component: () => <main className="min-h-dvh bg-background p-4 text-foreground"><Outlet /><NoticeCenter enabled={!fixtureIsAdmin()} /></main> });
const work = Work.update({ getParentRoute: () => signed, path: "/mijn-werk" });
const hours = Hours.update({ getParentRoute: () => signed, path: "/mijn-uren" });
const documents = Documents.update({ getParentRoute: () => signed, path: "/mijn-documenten" });
const notices = Notices.update({ getParentRoute: () => signed, path: "/meldingen" });
// Deliberately not guarded here: the test shows that the server refuses a non-admin on this page.
const payroll = Payroll.update({ getParentRoute: () => signed, path: "/loonbetalingen" });
const planning = Planning.update({ getParentRoute: () => signed, path: "/planning" });
// Fixture-only stand-in for the admin's employee list: the real RoleGrants control for one fictional employee.
const beheer = createRoute({ getParentRoute: () => signed, path: "/fixture-beheer", beforeLoad: () => { if (!fixtureIsAdmin()) throw redirect({ to: "/mijn-werk" }); },
  component: () => <div className="mx-auto max-w-2xl space-y-3"><h1 className="text-xl font-black uppercase">Medewerkers (fixture)</h1><p className="font-semibold">Testpersoon Planner</p>
    <RoleGrants employeeId={pids.empPlanner} employeeName="Testpersoon Planner" hasLogin active />
    <p className="font-semibold">Testpersoon A</p><ClockAccess employeeId={ids.empA} employeeName="Testpersoon A" active />
    <p className="font-semibold">Testpersoon B</p><ClockAccess employeeId={ids.empB} employeeName="Testpersoon B" active />
    <ClockCutover />
    <button type="button" className="block underline" onClick={async () => { await supabase.auth.signOut(); qc.clear(); await router.navigate({ to: "/auth" }); }}>Fixture uitloggen</button></div> });
const dashboard = createRoute({ getParentRoute: () => signed, path: "/dashboard", beforeLoad: () => { throw redirect({ to: fixtureIsAdmin() ? "/fixture-beheer" : "/mijn-werk" }); } });
(window as unknown as { fixtureExpireGrants: typeof fixtureExpireGrants }).fixtureExpireGrants = fixtureExpireGrants;
(window as unknown as { fixtureReadCount: typeof fixtureReadCount }).fixtureReadCount = fixtureReadCount;
const tree = root.addChildren([auth, signed.addChildren([work, payroll, notices, hours, documents, planning, beheer, dashboard])]);
const router = createRouter({ routeTree: tree, context: { queryClient: qc } });
// Fixture-only helpers: one page session holds the in-memory database, so the test navigates and switches person without a reload.
Object.assign(window, { fixturePayslipIds, fixtureTryPayslip, fixtureGo: (to: string) => router.navigate({ to }), fixtureSignOut: async () => { await supabase.auth.signOut(); qc.clear(); await router.navigate({ to: "/auth" }); } });
const element = document.getElementById("fixture-root");
if (element) createRoot(element).render(<RouterProvider router={router} />);
