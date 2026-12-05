/**
 * Alleen-lokale demo (bun run bedrijven:demo → /demo.html), geen deel van het artefact: de echte
 * schermen tegen de testdatabase in het geheugen met twee verzonnen bedrijven. De rechten beslist die
 * database zelf. Geen echte login, geen backend, geen bestaande gegevens; herladen wist alles.
 */
import { createRoute, Outlet } from "@tanstack/react-router";
import { PilotShell, type PilotRuntime } from "@/components/bedrijven/Shell";
import { BZ_PASSWORD, bzAccounts, createBzDb, createTestTransport } from "@/test/bedrijven-db";
import { intakeShopOrder, saveShopSource, setDocumentMode } from "@/lib/bedrijven/api";
import { createBedrijvenRouter, mountBedrijven } from "./router";
import "@/styles.css";

let runtime: PilotRuntime = { state: "loading" };

function DemoShell() {
  return (
    <>
      <PilotShell runtime={runtime}>
        <Outlet />
      </PilotShell>
      <details className="border-t border-border bg-muted p-3 text-xs text-muted-foreground print:hidden" data-testid="demo-uitleg">
        <summary className="font-semibold">Lokale demo met verzonnen gegevens</summary>
        <p className="mt-2">Wachtwoord voor elk account: <code>{BZ_PASSWORD}</code>. Herladen wist alle invoer.</p>
        <ul className="mt-1 space-y-0.5">
          {Object.keys(bzAccounts).map((email) => <li key={email}><code>{email}</code></li>)}
        </ul>
      </details>
    </>
  );
}

void createBzDb().then(async (db) => {
  const transport = createTestTransport(db);
  await transport.auth.signIn("zaakvoerder@tuinaanleg-voorbeeld.test", BZ_PASSWORD);
  await setDocumentMode(transport, db.companyB, { mode: "leverbonnen", deliveryPrefix: "LV", shopOrders: true });
  const source = await saveShopSource(transport, db.companyB, { name: "Proefwinkel Tuinaanleg", platform: "", active: true });
  const order = {
    version: 1, external_order_id: "DEMO-1001", order_reference: "Proefbestelling 1001", confirmed: true, currency: "EUR",
    ordered_at: "2031-04-01T09:30:00Z",
    customer: { name: "Proefklant", email: "proef@voorbeeld.test", vat_number: "" },
    shipping_address: { street: "Proefstraat", house_number: "12", postal_code: "3500", city: "Voorbeeldstad", country: "BE" },
    lines: [{ sku: "DEMO-1", description: "Plantenschaal", quantity: 2, unit_price: "10.00", tax_rate: 21, net: "20.00", tax: "4.20", total: "24.20" }],
    totals: { net: "20.00", tax: "4.20", total: "24.20" },
  };
  await intakeShopOrder(transport, db.companyB, source, order);
  await intakeShopOrder(transport, db.companyB, source, order);
  await transport.auth.signOut();
  runtime = { state: "ready", transport };
  const router = createBedrijvenRouter((parent) => createRoute({ getParentRoute: parent, path: "/bedrijven", component: DemoShell }));
  // Voor de browsertest: binnen dezelfde pagina navigeren (herladen wist de database in het geheugen).
  Object.assign(window, { demoCompanies: { A: db.companyA, B: db.companyB }, demoGo: (to: string) => router.navigate({ to } as never) });
  mountBedrijven(router);
  void router.navigate({ to: "/bedrijven" });
});
