/**
 * Alleen-lokale demo van het platformbeheer (bun run bedrijven:beheer:demo → /demo.html), geen deel
 * van het artefact: de echte schermen tegen de testdatabase in het geheugen met verzonnen bedrijven.
 * De rechten beslist die database zelf. Herladen wist alles.
 */
import { BZ_PASSWORD, BZ_PLATFORM_ADMIN_EMAIL, createBzDb, createPlatformTestTransport, createTestTransport } from "@/test/bedrijven-db";
import { myMemberships } from "@/lib/bedrijven/api";
import { pagesFor } from "@/lib/bedrijven/rules";
import { mountPlatform } from "./mount";
import "@/styles.css";

void createBzDb().then((db) => {
  const company = createTestTransport(db);
  // Voor de browsertest: wat een bedrijf zelf nog ziet, gelezen met de rechten van die login.
  Object.assign(window, {
    demoCompanyView: async (userId: string) => {
      company.loginAs(userId);
      const memberships = await myMemberships(company);
      company.loginAs(null);
      return memberships.map((m) => ({ name: m.company.name, pages: pagesFor(m.role, m.company) }));
    },
  });
  mountPlatform({ state: "ready", transport: createPlatformTestTransport(db) });
  const note = document.createElement("p");
  note.dataset["testid"] = "demo-uitleg";
  note.className = "border-t border-border bg-muted p-3 text-xs text-muted-foreground";
  note.textContent = `Lokale demo met verzonnen gegevens. Beheerder: ${BZ_PLATFORM_ADMIN_EMAIL} — wachtwoord: ${BZ_PASSWORD}. Herladen wist alle invoer.`;
  document.body.appendChild(note);
});
