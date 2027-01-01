import { useCompanyIdentity } from "@/lib/use-company-identity";
import { SavingsQuarterAlert } from "@/components/SavingsQuarterAlert";
import { Gift } from "lucide-react";
import { createFileRoute, Link, Outlet, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { useRole, useRoleError, useLargeText, usePerms, useEmployeeCrews, usePortalSections } from "@/lib/use-role";
import { employeePathAllowed } from "@/lib/employee-portal";
import { moduleForPath, pathEnabled } from "@/lib/modules";
import { useCompanyDocuments } from "@/lib/use-company-documents";
import { documentPathEnabled } from "@/lib/company-documents";
import { useDisabledModules } from "@/lib/use-modules";
import { switchMyActiveCrew } from "@/lib/employee-crew.functions";
import { largeTextOn, textSizeStatus, readDeviceChoice, writeDeviceChoice, type DeviceChoice } from "@/lib/text-size";
import {
  BarChart3,
  CalendarClock,
  BookOpen,
  Building2,
  Calculator,
  CalendarDays,
  Camera,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Clock,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  LogOut,
  Mail,
  MapPin,
  Menu,
  Package,
  PackageCheck,
  Receipt,
  Settings,
  Timer,
  Truck,
  Users,
  Wallet,
  X,
  BellRing,
  Landmark,
} from "lucide-react";
import { NoticeCenter } from "@/components/employee-portal/Notices";
import { ScreenHelpPanel, ScreenHelpToggle } from "@/components/ScreenHelp";
import { OverdueAfterNoticeAlert } from "@/components/OverdueAfterNoticeAlert";
import { AdminNotifications } from "@/components/AdminNotifications";
import { GlobalSearch } from "@/components/GlobalSearch";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    // Keep crews signed in on weak mobile connections: a failed network check
    // must not count as signed out while a stored session still exists.
    const { data: s } = await supabase.auth.getSession();
    if (!s.session) throw redirect({ to: "/auth" });
    const { data, error } = await supabase.auth.getUser();
    if (data.user) {
      const { data: roles, error: roleError } = await supabase.from("user_roles").select("role").eq("user_id", data.user.id);
      // A network failure is not proof that this account has no staff access.
      if (roleError) throw roleError;
      const isInternal = roles?.some((r) => r.role === "admin" || r.role === "technician" || r.role === "marketing");
      if (!isInternal) {
        // Een globale beheerder die in geen bedrijf werkt, hoort in het beheerportaal.
        const { data: platform } = await supabase.rpc("is_platform_admin");
        if (platform === true) throw redirect({ to: "/platform" });
        // Customers (and any login without a staff role, e.g. a Google sign-in) belong in the portal on riory.be.
        await supabase.auth.signOut();
        throw redirect({ href: "https://www.riory.be/klantportaal" });
      }
      return;
    }
    const status = (error as { status?: number } | null)?.status;
    if (status === 401 || status === 403) throw redirect({ to: "/auth" });
  },
  component: Layout,
});

const navCls =
  "group flex min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-secondary-foreground/80 transition-colors hover:bg-secondary-foreground/10 hover:text-secondary-foreground lg:min-h-9 lg:py-1.5";
const active = {
  className:
    "bg-primary text-primary-foreground font-semibold shadow-xs hover:bg-primary/90 hover:text-primary-foreground",
};

const PAGE_META: { prefix: string; group: string; label: string }[] = [
  { prefix: "/mijn-werk", group: "Mijn werk", label: "Mijn werk" },
  { prefix: "/meldingen", group: "Mijn werk", label: "Meldingen" },
  { prefix: "/mijn-uren", group: "Mijn werk", label: "Mijn uren" },
  { prefix: "/mijn-kalender", group: "Mijn werk", label: "Mijn kalender" },
  { prefix: "/mijn-documenten", group: "Mijn werk", label: "Mijn documenten" },
  { prefix: "/rondbrengen", group: "Mijn werk", label: "Rondbrengen" },
  { prefix: "/planning", group: "Mijn werk", label: "Planning" },
  { prefix: "/dashboard", group: "Overzicht", label: "Dashboard" },
  { prefix: "/kalender", group: "Overzicht", label: "Kalender" },
  { prefix: "/afgewerkte-werkbonnen", group: "Overzicht", label: "Afgewerkte werkbonnen" },
  { prefix: "/niet-meer-nodig", group: "Overzicht", label: "Niet meer nodig" },
  { prefix: "/werkbonnen", group: "Overzicht", label: "Werkbon" },
  { prefix: "/interventiekaart", group: "Overzicht", label: "Interventiekaart" },
  { prefix: "/bestelbonnen", group: "Verkoop & Klanten", label: "Bestelbonnen" },
  { prefix: "/offertes", group: "Verkoop & Klanten", label: "Offertes" },
  { prefix: "/contracten", group: "Verkoop & Klanten", label: "Contracten" },
  { prefix: "/klanten", group: "Verkoop & Klanten", label: "Klanten" },
  { prefix: "/syndici", group: "Verkoop & Klanten", label: "Syndici" },
  { prefix: "/fotos", group: "Verkoop & Klanten", label: "Foto's" },
  { prefix: "/nieuwsbrieven", group: "Verkoop & Klanten", label: "Nieuwsbrieven" },
  { prefix: "/facturen", group: "Facturatie & Boekhouding", label: "Facturen" },
  { prefix: "/aankoopfacturen", group: "Facturatie & Boekhouding", label: "Aankoopfacturen" },
  { prefix: "/loonbetalingen", group: "Facturatie & Boekhouding", label: "Loonbetalingen" },
  { prefix: "/loonfacturen", group: "Facturatie & Boekhouding", label: "Loonfacturen boeken" },
  { prefix: "/boekhouding", group: "Facturatie & Boekhouding", label: "Boekhouding" },
  { prefix: "/bank", group: "Facturatie & Boekhouding", label: "Bank" },
  { prefix: "/finance", group: "Facturatie & Boekhouding", label: "Finance" },
  { prefix: "/leveranciers", group: "Facturatie & Boekhouding", label: "Leveranciers" },
  { prefix: "/producten", group: "Beheer", label: "Producten" },
  { prefix: "/ploegproducten", group: "Beheer", label: "Producten per ploeg" },
  { prefix: "/medewerkers", group: "Beheer", label: "Medewerkers" },
  { prefix: "/instellingen", group: "Beheer", label: "Instellingen" },
  { prefix: "/handleiding", group: "Beheer", label: "Handleiding" },
];

function Layout() {
  const identity = useCompanyIdentity();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const role = useRole();
  const perms = usePerms();
  const sections = usePortalSections();
  const { disabled, ready: modulesReady } = useDisabledModules();
  // A switch only ever hides: every menu entry keeps its own role condition and gets this one on top.
  const documents = useCompanyDocuments();
  const shown = (path: string) => modulesReady && documents.ready && pathEnabled(path, disabled) && documentPathEnabled(path, documents.mode);
  const platformAdmin = useQuery({
    queryKey: ["platform", "beheerder"], enabled: role === "admin", staleTime: 300_000,
    queryFn: async () => { const { data, error } = await supabase.rpc("is_platform_admin"); if (error) throw error; return data === true; },
  });
  // Een globale beheerder werkt hier tijdelijk als beheerder van één bedrijf; dat moet altijd zichtbaar zijn.
  const platformMe = useQuery({
    queryKey: ["platform", "ik"], enabled: platformAdmin.data === true, staleTime: 300_000,
    queryFn: async () => { const { data, error } = await supabase.rpc("platform_me"); if (error) throw error; return data?.[0] ?? null; },
  });
  const leaveTenant = async () => {
    const { error } = await supabase.rpc("platform_leave_tenant");
    if (error) { toast.error("Terugkeren naar het beheerportaal mislukte"); return; }
    window.location.assign("/platform");
  };
  const marketingHome = pathEnabled("/nieuwsbrieven", disabled) ? "/nieuwsbrieven" : "/klanten";
  const home = role === "admin" ? "/dashboard" : role === "marketing" ? marketingHome : sections.personal ? "/mijn-werk" : "/kalender";
  const adminSet = useLargeText();
  const { activeCrewId, allowedCrews } = useEmployeeCrews();
  const switchCrew = useServerFn(switchMyActiveCrew);
  const [switchingCrew, setSwitchingCrew] = useState(false);
  const [device, setDevice] = useState<DeviceChoice>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const large = largeTextOn(adminSet, device);
  const { pathname } = useLocation();
  const fullScreen = pathname === '/medewerkers';
  const currentMeta = PAGE_META.find((m) => pathname.startsWith(m.prefix));
  const personalAllowed = employeePathAllowed(pathname, sections, !!perms?.showSigned);
  const marketingAllowed = ["/nieuwsbrieven", "/fotos", "/klanten"].some((p) => pathname.startsWith(p));
  useEffect(() => {
    if (role === "marketing" && !marketingAllowed && modulesReady) navigate({ to: marketingHome, replace: true });
  }, [role, marketingAllowed, pathname, navigate, modulesReady, marketingHome]);
  const meError = useRoleError();

  useEffect(() => {
    setDevice(readDeviceChoice());
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("large-text", large);
  }, [large]);
  useEffect(() => () => document.documentElement.classList.remove("large-text"), []);
  useEffect(() => {
    setMenuOpen(false);
  }, [pathname]);

  const signOut = async () => {
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  };

  const navLabel = (text: string, isMobile: boolean) =>
    !isMobile && collapsed ? <span className="sr-only">{text}</span> : <span className="truncate">{text}</span>;

  const groupTitle = (text: string, isMobile: boolean) =>
    !isMobile && collapsed ? (
      <div className="my-2 border-t border-secondary-foreground/12" />
    ) : (
      <p className="mb-1 mt-4 px-2.5 text-[11px] font-bold uppercase tracking-wider text-secondary-foreground/50 first:mt-0">
        {text}
      </p>
    );

  const renderNav = (isMobile: boolean) => (
    <nav
      id={isMobile ? "beheer-menu" : undefined}
      aria-label="Beheerpagina’s"
      onClick={(e) => {
        if (isMobile && (e.target as HTMLElement).closest("a")) setMenuOpen(false);
      }}
      className="flex-1 overflow-y-auto px-2.5 py-3"
    >
      {role === "marketing" ? (
        <div className="space-y-0.5">
          {groupTitle("Marketing", isMobile)}
          {shown("/nieuwsbrieven") && (
            <Link to="/nieuwsbrieven" className={navCls} activeProps={active} title="Nieuwsbrieven">
              <Mail className="h-4 w-4 shrink-0" />
              {navLabel("Nieuwsbrieven", isMobile)}
            </Link>
          )}
          <Link to="/klanten" className={navCls} activeProps={active} title="Klanten">
            <Users className="h-4 w-4 shrink-0" />
            {navLabel("Klanten", isMobile)}
          </Link>
          {shown("/fotos") && (
            <Link to="/fotos" className={navCls} activeProps={active} title="Foto's">
              <Camera className="h-4 w-4 shrink-0" />
              {navLabel("Foto's", isMobile)}
            </Link>
          )}
          {groupTitle("Ondersteuning", isMobile)}
          <Link to="/handleiding" className={navCls} activeProps={active} title="Handleiding">
            <BookOpen className="h-4 w-4 shrink-0" />
            {navLabel("Handleiding", isMobile)}
          </Link>
        </div>
      ) : (
        <div className="space-y-0.5">
          {sections.personal && (
            <>
              {groupTitle("Mijn werk", isMobile)}
              <Link to="/mijn-werk" className={navCls} activeProps={active} title="Mijn werk">
                <Clock className="h-4 w-4 shrink-0" />
                {navLabel("Mijn werk", isMobile)}
              </Link>
              <Link to="/meldingen" className={navCls} activeProps={active} title="Meldingen">
                <BellRing className="h-4 w-4 shrink-0" />
                {navLabel("Meldingen", isMobile)}
              </Link>
              <Link to="/mijn-uren" className={navCls} activeProps={active} title="Mijn uren">
                <Timer className="h-4 w-4 shrink-0" />
                {navLabel("Mijn uren", isMobile)}
              </Link>
              <Link to="/mijn-kalender" className={navCls} activeProps={active} title="Mijn kalender">
                <CalendarDays className="h-4 w-4 shrink-0" />
                {navLabel("Mijn kalender", isMobile)}
              </Link>
              <Link to="/mijn-documenten" className={navCls} activeProps={active} title="Mijn documenten">
                <FolderOpen className="h-4 w-4 shrink-0" />
                {navLabel("Mijn documenten", isMobile)}
              </Link>
              <Link to="/rondbrengen" className={navCls} activeProps={active} title="Rondbrengen">
                <Gift className="h-4 w-4 shrink-0" />
                {navLabel("Rondbrengen", isMobile)}
              </Link>
            </>
          )}
          {(sections.tasks || !sections.personal) && groupTitle(sections.personal ? "Taken" : "Overzicht", isMobile)}
          {role === "admin" && (
            <Link to="/dashboard" className={navCls} activeProps={active} title="Dashboard">
              <BarChart3 className="h-4 w-4 shrink-0" />
              {navLabel("Dashboard", isMobile)}
            </Link>
          )}
          {shown("/kalender") && (role === "admin" || (role === "technician" && sections.tasks)) && (
            <Link to="/kalender" className={navCls} activeProps={active} title={sections.personal ? "Mijn taken" : "Kalender"}>
              <CalendarDays className="h-4 w-4 shrink-0" />
              {navLabel(sections.personal ? "Mijn taken" : "Kalender", isMobile)}
            </Link>
          )}
          {shown("/afgewerkte-werkbonnen") && (role === "admin" || (role === "technician" && sections.tasks && perms?.showSigned)) && (
            <Link to="/afgewerkte-werkbonnen" className={navCls} activeProps={active} title="Afgewerkte werkbonnen">
              <ClipboardCheck className="h-4 w-4 shrink-0" />
              {navLabel("Afgewerkte werkbonnen", isMobile)}
            </Link>
          )}
          {role === "admin" && shown("/interventiekaart") && (
            <Link to="/interventiekaart" className={navCls} activeProps={active} title="Interventiekaart">
              <MapPin className="h-4 w-4 shrink-0" />
              {navLabel("Interventiekaart", isMobile)}
            </Link>
          )}

          {role === "admin" && (
            <>
              {groupTitle("Verkoop & Klanten", isMobile)}
              {shown("/bestelbonnen") && (
                <Link to="/bestelbonnen" className={navCls} activeProps={active} title="Bestelbonnen">
                  <PackageCheck className="h-4 w-4 shrink-0" />{navLabel("Bestelbonnen", isMobile)}
                </Link>
              )}
              {shown("/offertes") && (
                <Link to="/offertes" className={navCls} activeProps={active} title="Offertes">
                  <FileText className="h-4 w-4 shrink-0" />
                  {navLabel("Offertes", isMobile)}
                </Link>
              )}
              {shown("/contracten") && (
                <Link to="/contracten" className={navCls} activeProps={active} title="Contracten">
                  <FileCheck2 className="h-4 w-4 shrink-0" />
                  {navLabel("Contracten", isMobile)}
                </Link>
              )}
              <Link to="/klanten" className={navCls} activeProps={active} title="Klanten">
                <Users className="h-4 w-4 shrink-0" />
                {navLabel("Klanten", isMobile)}
              </Link>
              {role === "admin" && (
                <Link to="/rondbrengen" className={navCls} activeProps={active} title="Rondbrengen">
                  <Gift className="h-4 w-4 shrink-0" />
                  {navLabel("Rondbrengen", isMobile)}
                </Link>
              )}
              {shown("/fotos") && (
                <Link to="/fotos" className={navCls} activeProps={active} title="Foto's">
                  <Camera className="h-4 w-4 shrink-0" />
                  {navLabel("Foto's", isMobile)}
                </Link>
              )}
              {shown("/nieuwsbrieven") && (
                <Link to="/nieuwsbrieven" className={navCls} activeProps={active} title="Nieuwsbrieven">
                  <Mail className="h-4 w-4 shrink-0" />
                  {navLabel("Nieuwsbrieven", isMobile)}
                </Link>
              )}

              {groupTitle("Facturatie & Boekhouding", isMobile)}
              {shown("/facturen") && (
                <Link to="/facturen" className={navCls} activeProps={active} title="Facturen">
                  <Receipt className="h-4 w-4 shrink-0" />
                  {navLabel("Facturen", isMobile)}
                </Link>
              )}
              {shown("/aankoopfacturen") && (
                <Link to="/aankoopfacturen" className={navCls} activeProps={active} title="Aankoopfacturen">
                  <FileSpreadsheet className="h-4 w-4 shrink-0" />
                  {navLabel("Aankoopfacturen", isMobile)}
                </Link>
              )}
              {shown("/loonbetalingen") && (
                <Link to="/loonbetalingen" className={navCls} activeProps={active} title="Loonbetalingen">
                  <Landmark className="h-4 w-4 shrink-0" />
                  {navLabel("Loonbetalingen", isMobile)}
                </Link>
              )}
              {shown("/loonfacturen") && (
                <Link to="/loonfacturen" className={navCls} activeProps={active} title="Loonfacturen boeken">
                  <Landmark className="h-4 w-4 shrink-0" />
                  {navLabel("Loonfacturen boeken", isMobile)}
                </Link>
              )}
              {shown("/bank") && (
                <Link to="/bank" className={navCls} activeProps={active} title="Bank">
                  <Landmark className="h-4 w-4 shrink-0" />
                  {navLabel("Bank", isMobile)}
                </Link>
              )}
              {shown("/boekhouding") && (
                <Link to="/boekhouding" search={{ tab: "rekeningen" }} className={navCls} activeProps={active} title="Boekhouding">
                  <Calculator className="h-4 w-4 shrink-0" />
                  {navLabel("Boekhouding", isMobile)}
                </Link>
              )}
              {shown("/finance") && (
                <Link to="/finance" search={{ tab: "overzicht", id: undefined, maand: undefined }} className={navCls} activeProps={active} title="Finance">
                  <Wallet className="h-4 w-4 shrink-0" />
                  {navLabel("Finance", isMobile)}
                </Link>
              )}
              {shown("/leveranciers") && (
                <Link to="/leveranciers" className={navCls} activeProps={active} title="Leveranciers">
                  <Truck className="h-4 w-4 shrink-0" />
                  {navLabel("Leveranciers", isMobile)}
                </Link>
              )}

              {groupTitle("Beheer", isMobile)}
              {shown("/producten") && (
                <Link to="/producten" className={navCls} activeProps={active} title="Producten">
                  <Package className="h-4 w-4 shrink-0" />
                  {navLabel("Producten", isMobile)}
                </Link>
              )}
              {shown("/ploegproducten") && (
                <Link to="/ploegproducten" className={navCls} activeProps={active} title="Producten per ploeg">
                  <PackageCheck className="h-4 w-4 shrink-0" />
                  {navLabel("Producten per ploeg", isMobile)}
                </Link>
              )}
              {shown("/medewerkers") && (
                <Link to="/medewerkers" className={navCls} activeProps={active} title="Medewerkers">
                  <Users className="h-4 w-4 shrink-0" />
                  {navLabel("Medewerkers", isMobile)}
                </Link>
              )}
              {platformAdmin.data === true && platformMe.data?.company_login !== false && (
                <Link to="/platform" className={navCls} activeProps={active} title="Beheerportaal">
                  <Settings className="h-4 w-4 shrink-0" />
                  {navLabel("Beheerportaal", isMobile)}
                </Link>
              )}
              <Link to="/instellingen" className={navCls} activeProps={active} title="Instellingen">
                <Settings className="h-4 w-4 shrink-0" />
                {navLabel("Instellingen", isMobile)}
              </Link>
            </>
          )}

          {sections.planning && (
            <Link to="/planning" className={navCls} activeProps={active} title="Planning">
              <CalendarClock className="h-4 w-4 shrink-0" />
              {navLabel("Planning", isMobile)}
            </Link>
          )}

          {sections.marketing && (
            <>
              {groupTitle("Marketing", isMobile)}
              {shown("/nieuwsbrieven") && (
                <Link to="/nieuwsbrieven" className={navCls} activeProps={active} title="Nieuwsbrieven">
                  <Mail className="h-4 w-4 shrink-0" />
                  {navLabel("Nieuwsbrieven", isMobile)}
                </Link>
              )}
              <Link to="/klanten" className={navCls} activeProps={active} title="Klanten">
                <Users className="h-4 w-4 shrink-0" />
                {navLabel("Klanten", isMobile)}
              </Link>
              {shown("/fotos") && (
                <Link to="/fotos" className={navCls} activeProps={active} title="Foto's">
                  <Camera className="h-4 w-4 shrink-0" />
                  {navLabel("Foto's", isMobile)}
                </Link>
              )}
            </>
          )}

          {role !== "admin" && groupTitle("Ondersteuning", isMobile)}
          <Link to="/handleiding" className={navCls} activeProps={active} title="Handleiding">
            <BookOpen className="h-4 w-4 shrink-0" />
            {navLabel("Handleiding", isMobile)}
          </Link>
        </div>
      )}
    </nav>
  );

  return (
    <div className={fullScreen ? "flex h-dvh min-h-0 overflow-hidden bg-background" : "flex min-h-screen bg-background"}>
      {role === "admin" && <AdminNotifications />}
      {platformMe.data?.company_login === false && (
        <div className="no-print fixed bottom-3 left-1/2 z-50 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-full border border-primary bg-background py-1.5 pl-4 pr-1.5 text-sm shadow-lg" data-testid="globale-beheerder-balk">
          <span className="min-w-0 truncate">Globale beheerder in <strong>{platformMe.data.tenant_name ?? "dit bedrijf"}</strong></span>
          <Button size="sm" className="shrink-0 rounded-full" onClick={leaveTenant}>Beheerportaal</Button>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside
        className={`no-print hidden shrink-0 flex-col border-r border-secondary-foreground/10 bg-secondary text-secondary-foreground transition-[width] duration-200 lg:sticky lg:top-0 lg:flex lg:h-dvh ${
          collapsed ? "w-16" : "w-60"
        }`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-secondary-foreground/12 px-3">
          <Link
            to={home}
            className="flex min-w-0 items-center gap-2.5"
          >
            {identity.logo && <img src={identity.home ? "/favicon.png" : identity.logo} alt={identity.name} className="h-8 w-8 shrink-0 rounded-md bg-background object-contain p-0.5" />}
            {!collapsed && (
              <span className="truncate text-base font-black uppercase tracking-tight">
                {identity.home ? <>Riory <span className="text-primary">Werkbonnen</span></> : identity.name}
              </span>
            )}
          </Link>
          <button
            type="button"
            aria-label={collapsed ? "Zijbalk uitklappen" : "Zijbalk inklappen"}
            onClick={() => setCollapsed((c) => !c)}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-secondary-foreground/70 transition-colors hover:bg-secondary-foreground/10 hover:text-secondary-foreground"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        {renderNav(false)}

        <div className="shrink-0 border-t border-secondary-foreground/12 p-2.5">
          <button
            type="button"
            onClick={signOut}
            title="Uitloggen"
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-secondary-foreground/80 transition-colors hover:bg-secondary-foreground/10 hover:text-secondary-foreground"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed && <span>Uitloggen</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Slide-Over Drawer */}
      {menuOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-foreground/50 backdrop-blur-[1px]" aria-hidden onClick={() => setMenuOpen(false)} />
          <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col bg-secondary text-secondary-foreground shadow-xl">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-secondary-foreground/12 px-4">
              <Link
                to={home}
                className="flex min-w-0 items-center gap-2.5"
                onClick={() => setMenuOpen(false)}
              >
                {identity.logo && <img src={identity.home ? "/favicon.png" : identity.logo} alt={identity.name} className="h-8 w-8 shrink-0 rounded-md bg-background object-contain p-0.5" />}
                <span className="truncate text-base font-black uppercase tracking-tight">
                  {identity.home ? <>Riory <span className="text-primary">Werkbonnen</span></> : identity.name}
                </span>
              </Link>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9 text-secondary-foreground hover:bg-secondary-foreground/10"
                aria-label="Menu sluiten"
                onClick={() => setMenuOpen(false)}
              >
                <X className="h-5 w-5" />
              </Button>
            </div>
            {renderNav(true)}
            <div className="shrink-0 border-t border-secondary-foreground/12 p-3">
              <Button
                variant="ghost"
                className="w-full justify-start gap-2.5 text-secondary-foreground hover:bg-secondary-foreground/10"
                onClick={signOut}
              >
                <LogOut className="h-4 w-4" />
                Uitloggen
              </Button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className={fullScreen ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" : "flex min-w-0 flex-1 flex-col"}>
        {/* Top Utility Header */}
        <header className="no-print sticky top-0 z-30 shrink-0 border-b border-border/80 bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/85">
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 px-3 py-2 sm:px-6">
            <div className="flex min-w-0 items-center gap-2.5">
              <Button
                variant="outline"
                size="icon"
                className="h-9 w-9 shrink-0 lg:hidden"
                aria-label={menuOpen ? "Menu sluiten" : "Menu openen"}
                aria-expanded={menuOpen}
                aria-controls="beheer-menu"
                onClick={() => setMenuOpen(!menuOpen)}
              >
                {menuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
              </Button>
              <div className="flex min-w-0 items-center gap-1.5 text-sm">
                {currentMeta ? (
                  <>
                    <span className="hidden text-muted-foreground sm:inline">{currentMeta.group}</span>
                    <span className="hidden text-muted-foreground/50 sm:inline">/</span>
                    <span className="truncate font-bold text-foreground">{currentMeta.label}</span>
                  </>
                ) : (
                  <span className="truncate font-bold text-foreground">{identity.name}</span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {!sections.personal && <GlobalSearch />}
              {role === "technician" && (allowedCrews.length > 1 || (!activeCrewId && allowedCrews.length > 0)) && (
                <label className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <span className="hidden sm:inline">Actieve ploeg:</span>
                  <select
                    aria-label="Actieve ploeg kiezen"
                    className="h-9 rounded-md border border-input bg-card px-2.5 text-sm text-foreground"
                    value={activeCrewId ?? ""}
                    disabled={switchingCrew}
                    onChange={async (e) => {
                      const nextId = e.target.value;
                      if (!nextId) return;
                      setSwitchingCrew(true);
                      try {
                        await switchCrew({ data: { technicianId: nextId } });
                        await qc.invalidateQueries();
                        const chosen = allowedCrews.find((c) => c.id === nextId);
                        toast.success(`Overgeschakeld naar ${chosen?.name ?? "ploeg"}`);
                      } catch (err) {
                        toast.error(err instanceof Error ? err.message : "Ploeg wisselen mislukt");
                      } finally {
                        setSwitchingCrew(false);
                      }
                    }}
                  >
                    {!activeCrewId && <option value="">Kies een ploeg…</option>}
                    {allowedCrews.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </label>
              )}
              <Button
                size="sm"
                variant={large ? "default" : "outline"}
                role="switch"
                aria-checked={large}
                aria-describedby="tekstgrootte-uitleg"
                onClick={() => {
                  const next: DeviceChoice = large ? "off" : "on";
                  writeDeviceChoice(next);
                  setDevice(next);
                }}
              >
                <span aria-hidden className="font-mono leading-none">Aa</span>
                <span className="hidden sm:inline">Grote letters:</span> {large ? "AAN" : "UIT"}
              </Button>
              {device !== null && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    writeDeviceChoice(null);
                    setDevice(null);
                  }}
                >
                  Tekstgrootte terugzetten
                </Button>
              )}
              <span id="tekstgrootte-uitleg" className="sr-only sm:not-sr-only sm:text-xs sm:text-muted-foreground">
                {textSizeStatus(adminSet, device)}
              </span>
              {role === "admin" && <ScreenHelpToggle />}
            </div>
          </div>
        </header>

        {role === "admin" && !fullScreen && <ScreenHelpPanel />}

        {meError ? (
          <main className="mx-auto max-w-xl px-4 py-12 text-center">
            <p role="alert" className="font-semibold">Je gegevens konden niet geladen worden.</p>
            <p className="mt-1 text-sm text-muted-foreground">Controleer je internetverbinding en probeer opnieuw.</p>
            <Button className="mt-4" onClick={() => qc.invalidateQueries({ queryKey: ["my_role"] })}>Opnieuw proberen</Button>
          </main>
        ) : role === null ? (
          <main className="mx-auto max-w-xl px-4 py-12 text-center text-sm text-muted-foreground">Laden…</main>
        ) : !personalAllowed ? (
          <main className="mx-auto max-w-xl px-4 py-12 text-center">
            <p role="alert">Deze pagina is niet aan jou toegewezen.</p>
            <Button asChild variant="outline" className="mt-4"><Link to="/mijn-werk">Naar mijn werk</Link></Button>
          </main>
        ) : role === "marketing" && !marketingAllowed ? (
          <main className="mx-auto max-w-xl px-4 py-12 text-center">
            <p className="font-semibold">Deze pagina is niet beschikbaar voor jouw account.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Button asChild><Link to="/nieuwsbrieven">Nieuwsbrieven</Link></Button>
              <Button asChild variant="outline"><Link to="/klanten">Klanten</Link></Button>
              <Button asChild variant="outline"><Link to="/fotos">Foto's</Link></Button>
            </div>
          </main>
        ) : (!modulesReady && moduleForPath(pathname)) || !documents.ready ? (
          <main className="mx-auto max-w-xl px-4 py-12 text-center text-sm text-muted-foreground">Laden…</main>
        ) : !pathEnabled(pathname, disabled) || !documentPathEnabled(pathname, documents.mode) ? (
          <main className="mx-auto max-w-xl px-4 py-12 text-center">
            <p role="alert" className="font-semibold">Dit onderdeel is uitgeschakeld.</p>
            <p className="mt-1 text-sm text-muted-foreground">De gegevens blijven bewaard. Het onderdeel kan weer aangezet worden in het Beheerportaal.</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <Button asChild variant="outline"><Link to={home}>Terug naar start</Link></Button>
            </div>
          </main>
        ) : (
          <main className={fullScreen ? "min-h-0 w-full min-w-0 flex-1 overflow-hidden" : "mx-auto w-full min-w-0 max-w-7xl flex-1 px-3 py-5 sm:px-6 sm:py-6"}>
            <Outlet />
            <NoticeCenter enabled={sections.personal} />
          </main>
        )}
      </div>

      {role === "admin" && <OverdueAfterNoticeAlert />}
      {role === "admin" && shown("/boekhouding") && <SavingsQuarterAlert />}
    </div>
  );
}
