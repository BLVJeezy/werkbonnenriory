import type { ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { PAGE_LABEL, pagesFor, ROLE_LABEL, type PilotPage } from "@/lib/bedrijven/rules";
import { CompanyContext, usePilot } from "./context";
import { CenterCard } from "./parts";

const PATHS = {
  planning: "/bedrijven/$companyId",
  "mijn-werk": "/bedrijven/$companyId/mijn-werk",
  leverbonnen: "/bedrijven/$companyId/leverbonnen",
  bestellingen: "/bedrijven/$companyId/bestellingen",
  klanten: "/bedrijven/$companyId/klanten",
  activiteiten: "/bedrijven/$companyId/activiteiten",
  team: "/bedrijven/$companyId/team",
  instellingen: "/bedrijven/$companyId/instellingen",
} as const satisfies Record<PilotPage, string>;

/** Kader van één bedrijf. Het bedrijf uit het adres telt alleen wanneer de database het als eigen lidmaatschap teruggaf. */
export function CompanyLayout({ companyId, children }: { companyId: string; children: ReactNode }) {
  const { memberships, signOut } = usePilot();
  const navigate = useNavigate();
  const membership = memberships.find((m) => m.company.id === companyId);
  if (!membership) {
    return (
      <CenterCard title="Geen toegang">
        <p>Dit bedrijf bestaat niet of u heeft er geen toegang toe.</p>
        <Link to="/bedrijven" className="font-semibold text-primary underline">Naar mijn bedrijven</Link>
      </CenterCard>
    );
  }
  const pages = pagesFor(membership.role).filter((page) => !(membership.role === "technician" && page === "planning"));
  return (
    <CompanyContext.Provider value={membership}>
      <div className="min-h-dvh bg-background text-foreground">
        <header className="border-b border-border bg-card">
          <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="truncate text-xl font-black" data-testid="bedrijfsnaam">{membership.company.name}</p>
              <p className="truncate text-xs text-muted-foreground">{membership.displayName} · {ROLE_LABEL[membership.role]}</p>
            </div>
            <Button variant="outline" size="sm" className="shrink-0" onClick={signOut}>Afmelden</Button>
          </div>
          {memberships.length > 1 ? (
            <div className="mx-auto max-w-5xl px-4 pb-3">
              <label className="flex items-center gap-2 text-sm font-semibold">
                <span className="shrink-0">Bedrijf</span>
                <select
                  className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-base sm:max-w-xs"
                  value={companyId}
                  onChange={(e) => navigate({ to: "/bedrijven/$companyId", params: { companyId: e.target.value } })}
                >
                  {memberships.map((m) => <option key={m.company.id} value={m.company.id}>{m.company.name}</option>)}
                </select>
              </label>
            </div>
          ) : null}
          <nav aria-label="Onderdelen" className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-4 pb-2">
            {pages.map((page) => (
              <Link
                key={page}
                to={membership.role === "technician" && page === "mijn-werk" ? PATHS.planning : PATHS[page]}
                params={{ companyId }}
                activeOptions={{ exact: true }}
                className="shrink-0 rounded-md px-3 py-2 text-sm font-semibold text-muted-foreground"
                activeProps={{ className: "shrink-0 rounded-md px-3 py-2 text-sm font-semibold bg-primary text-primary-foreground" }}
              >
                {PAGE_LABEL[page]}
              </Link>
            ))}
          </nav>
        </header>
        <main className="mx-auto max-w-5xl space-y-4 px-4 py-4">{children}</main>
      </div>
    </CompanyContext.Provider>
  );
}

/** Keuze van het bedrijf; met één lidmaatschap gaat het meteen door. */
export function CompanyChooser() {
  const { memberships, signOut } = usePilot();
  return (
    <CenterCard title="Mijn bedrijven">
      <ul className="space-y-2">
        {memberships.map((m) => (
          <li key={m.company.id}>
            <Link
              to="/bedrijven/$companyId"
              params={{ companyId: m.company.id }}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md border border-border p-3 font-semibold hover:bg-accent"
            >
              <span className="truncate">{m.company.name}</span>
              <span className="text-xs text-muted-foreground">{ROLE_LABEL[m.role]}</span>
            </Link>
          </li>
        ))}
      </ul>
      <Button variant="outline" onClick={signOut}>Afmelden</Button>
    </CenterCard>
  );
}
