/**
 * Alleen-lokale demo (bun run bedrijven:demo → /demo.html), geen deel van het artefact: de echte
 * schermen tegen de testdatabase in het geheugen met twee verzonnen bedrijven. De rechten beslist die
 * database zelf. Geen echte login, geen backend, geen bestaande gegevens; herladen wist alles.
 */
import { createRoute, Outlet } from "@tanstack/react-router";
import { PilotShell, type PilotRuntime } from "@/components/bedrijven/Shell";
import { BZ_PASSWORD, bzAccounts, createBzDb, createTestTransport } from "@/test/bedrijven-db";
import { createBedrijvenRouter, mountBedrijven } from "./router";
import "@/styles.css";

let runtime: PilotRuntime = { state: "loading" };

function DemoShell() {
  return (
    <>
      <PilotShell runtime={runtime}>
        <Outlet />
      </PilotShell>
      <details className="border-t border-border bg-muted p-3 text-xs text-muted-foreground" data-testid="demo-uitleg">
        <summary className="font-semibold">Lokale demo met verzonnen gegevens</summary>
        <p className="mt-2">Wachtwoord voor elk account: <code>{BZ_PASSWORD}</code>. Herladen wist alle invoer.</p>
        <ul className="mt-1 space-y-0.5">
          {Object.keys(bzAccounts).map((email) => <li key={email}><code>{email}</code></li>)}
        </ul>
      </details>
    </>
  );
}

void createBzDb().then((db) => {
  runtime = { state: "ready", transport: createTestTransport(db) };
  const router = createBedrijvenRouter((parent) => createRoute({ getParentRoute: parent, path: "/bedrijven", component: DemoShell }));
  // Voor de browsertest: binnen dezelfde pagina navigeren (herladen wist de database in het geheugen).
  Object.assign(window, { demoCompanies: { A: db.companyA, B: db.companyB }, demoGo: (to: string) => router.navigate({ to } as never) });
  mountBedrijven(router);
  void router.navigate({ to: "/bedrijven" });
});
