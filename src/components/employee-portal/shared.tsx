import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { PORTAL_NOT_READY } from "@/lib/employee-portal";

export const portalKeys = {
  work: ["employee-portal", "work"] as const,
  hours: (from: string, to: string) => ["employee-portal", "hours", from, to] as const,
  files: ["employee-portal", "files"] as const,
  hourRequests: ["employee-portal", "hour-requests"] as const,
  openEntries: ["employee-portal", "open-entries"] as const,
  dossier: ["employee-portal", "dossier"] as const,
  balance: ["employee-portal", "balance"] as const,
  contractorMonth: (month: string) => ["employee-portal", "contractor-month", month] as const,
  agenda: (from: string, to: string) => ["employee-portal", "agenda", from, to] as const,
  notices: ["employee-notices"] as const,
  payslips: ["employee-portal", "payslips"] as const,
};

export function PortalShell({ title, intro, back, wide, children }: { title: string; intro?: string | undefined; back?: boolean; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`mx-auto w-full space-y-4 ${wide ? "max-w-4xl" : "max-w-2xl"}`}>
      <header className="space-y-1">
        {back && (
          <Button asChild variant="ghost" size="sm" className="-ml-2 h-9 px-2 text-muted-foreground">
            <Link to="/mijn-werk">← Mijn werk</Link>
          </Button>
        )}
        <h1 className="text-2xl font-black uppercase tracking-tight">{title}</h1>
        {intro && <p className="text-sm text-muted-foreground">{intro}</p>}
      </header>
      {children}
    </div>
  );
}

export function PortalNotice({ kind }: { kind: "none" | "unavailable" | "loading" | "error"; }) {
  const text =
    kind === "loading" ? "Laden…"
    : kind === "unavailable" ? PORTAL_NOT_READY
    : kind === "error" ? "Je gegevens konden niet geladen worden. Controleer je internetverbinding en probeer opnieuw."
    : "Deze pagina is er voor medewerkers met een persoonlijke login. Aan deze login is geen actieve medewerker gekoppeld.";
  return (
    <p role={kind === "loading" ? "status" : "alert"} className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
      {text}
    </p>
  );
}

export const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Brussels" });
export const dateOf = (iso: string) => new Date(iso).toLocaleDateString("nl-BE", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Brussels" });

/** Live duration without touching clock records; timer stops when the page is left. */
export function usePortalNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
