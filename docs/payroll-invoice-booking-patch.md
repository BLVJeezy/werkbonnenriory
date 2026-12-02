# Loonfacturen boeken — patchmanifest (alleen broncode, ontwerp van de uitrol)

Dit document beschrijft **wat** bij het onderdeel hoort en **hoe** het apart uitgebracht kan worden. Er is niets uitgebracht:
geen migratie toegepast, geen instelling gewijzigd, geen planning aangemaakt, niets gepubliceerd. Alle tests gebruiken
verzonnen gegevens; er is geen echte factuur, PDF of Peppol-XML gelezen. De controle van de eigenaar op het eigen voorbeeld
ging over de lezer van de PDF (`annex.ts`, ongewijzigd sinds `816e0e0`); de **factuurlijnen van een echte Peppol-XML zijn
door niemand in deze omgeving gezien**.

`src/test/payroll-booking-release.test.tsx` bewaakt de lijsten hieronder: elk bestand bestaat, alles in de mappen van het
onderdeel staat in de lijst, en de eigen bestanden hangen alleen af van elkaar, van de basisbestanden en van de pakketten.

## 1. Bestanden

### Eigen bestanden (bestaan alleen door dit onderdeel; volledig over te nemen)

<!-- patch-files -->
- `drizzle/pending/payroll_invoice_booking.sql`
- `docs/payroll-invoice-booking.md`
- `docs/payroll-invoice-booking-patch.md`
- `src/lib/payroll-booking/annex.ts`
- `src/lib/payroll-booking/annex-pdf.server.ts`
- `src/lib/payroll-booking/ubl.ts`
- `src/lib/payroll-booking/rules.ts`
- `src/lib/payroll-booking/process.ts`
- `src/lib/payroll-booking/store.server.ts`
- `src/lib/payroll-booking/unattended.server.ts`
- `src/lib/payroll-booking/overview.ts`
- `src/lib/payroll-booking/posted.ts`
- `src/lib/payroll-booking/payroll-booking.functions.ts`
- `src/lib/payroll-booking/rules.test.ts`
- `src/lib/payroll-booking/booking.db.test.ts`
- `src/lib/payroll-booking/booking.concurrency.pg.test.ts`
- `src/components/payroll-booking/PayrollBookingPage.tsx`
- `src/components/payroll-booking/PostedNotice.tsx`
- `src/routes/_authenticated/loonfacturen.tsx`
- `src/routes/api/public/cron/loonfacturen.ts`
- `src/test/payroll-booking-fixtures.ts`
- `src/test/payroll-booking-db.ts`
- `src/test/payroll-booking.test.tsx`
- `src/test/payroll-booking-release.test.tsx`
<!-- /patch-files -->

### Gedeelde bestanden (bestaan al; alleen de genoemde regels horen bij dit onderdeel)

Deze bestanden bevatten in de editor ook wijzigingen van andere, niet gepubliceerde onderdelen. **Niet als geheel kopiëren.**

<!-- shared-files -->
- `src/routes/_authenticated/route.tsx`
- `src/routes/_authenticated/aankoopfacturen_.$id.tsx`
- `src/routes/_authenticated/boekhouding.tsx`
- `src/lib/AGENTS.md`
- `docs/release-manifest.md`
<!-- /shared-files -->

| Bestand | Wat van dit onderdeel is | Andere niet-gepubliceerde wijzigingen in hetzelfde bestand |
| --- | --- | --- |
| `route.tsx` | één regel in de paginatitels (`prefix: "/loonfacturen"`) en één menulink naar `/loonfacturen` (vijf regels) | portaal, Planning-rol, Time Keeper, Loonbetalingen, 'Niet meer nodig'. Het pictogram `Landmark` wordt geïmporteerd door Loonbetalingen; op een basis zonder dat onderdeel moet `Landmark` aan de `lucide-react`-import toegevoegd worden. |
| `aankoopfacturen_.$id.tsx` | import van `PayrollPostedNotice` en één regel `<PayrollPostedNotice purchaseInvoiceId={edit.id} />` boven het raster | afschrijving bij controle, live totalen, `164d176` (bewaarde rekening blijft zichtbaar — apart blok, nuttig bij loonfacturen maar geen voorwaarde) |
| `boekhouding.tsx` | twee imports; `unposted` / `payrollPosted` / `viaPayroll` / `todo` in `Dagboeken`; één regel melding onder de teller | geen |
| `src/lib/AGENTS.md` | de regel die begint met "Payroll-office invoices are booked only through" | regels van alle andere blokken |
| `docs/release-manifest.md` | de rij "Loonfacturen boeken" | rijen van alle andere blokken |

`src/routeTree.gen.ts` wordt gegenereerd: niet kopiëren, laten hergenereren (bevat dan de routes `/loonfacturen` en
`/api/public/cron/loonfacturen` naast wat de basis al heeft).

### Basisbestanden waarvan het onderdeel afhangt (moeten in de gepubliceerde basis staan, ongewijzigd door dit onderdeel)

<!-- base-files -->
- `src/lib/boekhouding.ts`
- `src/integrations/supabase/client.ts`
- `src/integrations/supabase/client.server.ts`
- `src/integrations/supabase/auth-middleware.ts`
- `src/integrations/supabase/cron-auth.ts`
- `src/components/ui/button.tsx`
- `src/components/ui/checkbox.tsx`
- `src/components/ui/input.tsx`
- `src/components/ui/label.tsx`
- `drizzle/migrations/0075_finance_bookkeeping_core.sql`
- `drizzle/migrations/0124_use_company_control_accounts_for_bank_linking.sql`
<!-- /base-files -->

De twee migraties worden alleen door de tests gelezen (de echte `fin_post_entry` en `fin_active_control_account`).
Alle bovenstaande bestanden zijn sinds `8c5d8f2` (de commit vóór het eerste niet-gepubliceerde blok) niet gewijzigd.

### Pakketten (staan al in `package.json` sinds vóór `8c5d8f2`; dit onderdeel voegt er geen toe)

<!-- packages -->
- `react`
- `@tanstack/react-query`
- `@tanstack/react-router`
- `@tanstack/react-start`
- `zod`
- `sonner`
- `unpdf`
- `pdf-lib`
- `@electric-sql/pglite`
- `postgres`
- `vitest`
- `@testing-library/react`
<!-- /packages -->

`unpdf` draait op de server (uitlezen van de ingesloten PDF); `pdf-lib`, `@electric-sql/pglite` en `postgres` alleen in tests.

## 2. Commits

| Commit | Inhoud |
| --- | --- |
| `9c2fd8d` | eerste versie |
| `ab0e839` | verharding: ingesloten PDF, bankcontrole, voorstel koppeling, onbewaakte route (uit) |
| `816e0e0` | lezer op de gemeten posities (door de eigenaar bevestigd op het eigen voorbeeld) |
| commit van deze opdracht (`git log --grep 'factuurlijnen gesplitst'`) | 3 of meer factuurlijnen, zelfde-factuurregel i.p.v. kaal factuurnummer, melding "al geboekt", dit manifest |

Het volledige onderdeel is: de eigen bestanden op de laatste commit + de genoemde regels in de gedeelde bestanden.
`git diff 3cf10ae..HEAD` bevat óók andere blokken (Loonbetalingen, Lovable-facturen, klantportaal-API, typen) en is dus
**niet** de patch.

## 3. Databasevoorwaarden (`drizzle/pending/payroll_invoice_booking.sql`)

Eén bestand, in één transactie toe te passen, als eigen migratie. Het maakt drie tabellen (`payroll_booking_settings`,
`payroll_invoice_bookings`, `payroll_invoice_booking_events`), functies met de prefix `payroll_booking_` en één uitgestelde
trigger op `fin_journal_entries`. Het wijzigt geen bestaande tabel, kolom, functie of policy, voegt geen rij toe, maakt geen
planning en zet niets aan.

Het bestand verwijst naar wat hieronder staat; dat moet in de doeldatabase bestaan. In de broncode is dit nagekeken tegen de
gegenereerde typen (`src/integrations/supabase/types.ts`), niet tegen de databank zelf.

| Soort | Naam | Gebruikte kolommen / vorm |
| --- | --- | --- |
| tabel | `companies` | `id`, `user_id`, `name` (één rij "Riory BV") |
| tabel | `purchase_invoices` | `id`, `supplier_name`, `supplier_vat`, `invoice_number`, `invoice_date`, `net`, `vat`, `total`, `source`, `kind`, `peppyrus_message_id`, `original_ubl_path`, `created_at` |
| tabel | `fin_accounts` | `company_id`, `number`, `name`, `active` |
| tabel | `fin_journal_entries` | `id`, `user_id`, `company_id`, `journal`, `entry_date`, `description`, `reference`, `source`, `source_ref`; unieke index op (`company_id`, `source`, `source_ref`) |
| tabel | `fin_journal_lines` | `user_id`, `company_id`, `entry_id`, `account`, `debit`, `credit`, `vat_grid`, `description` |
| tabel | `fin_audit` | `user_id`, `company_id`, `entity`, `entity_id`, `action`, `detail` |
| tabel | `fin_months` | `company_id`, `month`, `costs_complete` |
| tabel | `fin_bank_allocations` | `purchase_invoice_id`, `entry_id` |
| tabel | `fin_bank_tx` | `matched_purchase_invoice_id`, `entry_id` |
| tabel | `fin_invoices` | `id`, `company_id`, `counterparty`, `source`, `source_ref` |
| functie | `owns_company(uuid)`, `has_role(uuid, app_role)`, `fin_post_entry(uuid, text, date, text, text, text, text, jsonb)`, `fin_active_control_account(uuid, text)` | bestaand |
| rollen | `authenticated`, `service_role`; `auth.uid()` | bestaand |

Alleen-lezen voorcontrole (door wie de migratie toepast; elke regel moet een waarde geven, geen `NULL`):

```sql
SELECT to_regclass('public.fin_invoices'), to_regclass('public.fin_bank_allocations'), to_regclass('public.fin_bank_tx'),
       to_regprocedure('public.fin_post_entry(uuid,text,date,text,text,text,text,jsonb)'),
       to_regprocedure('public.fin_active_control_account(uuid,text)'), to_regprocedure('public.owns_company(uuid)'),
       to_regclass('public.payroll_invoice_bookings') IS NULL AS nog_niet_toegepast;
```

Na toepassen, alleen lezen: `SELECT count(*) FROM payroll_booking_settings` = 0 (dus uit), en
`SELECT tgname, tgdeferrable, tginitdeferred FROM pg_trigger WHERE tgname = 'payroll_booking_no_second_purchase'` geeft één rij.

**Effect van toepassen zonder verder iets te doen:** geen. De trigger weigert alleen wanneer er een rij met status
`geboekt` in `payroll_invoice_bookings` staat; die ontstaat pas nadat de eigenaar het onderdeel inschakelt en boekt. De
databank is één exemplaar voor voorvertoning en gepubliceerde app: toepassen is dus meteen "live", ook al staat alles uit.

Terugdraaien (zolang er niets geboekt is): `DROP TRIGGER payroll_booking_no_second_purchase ON public.fin_journal_entries;`
daarna de functies `payroll_booking_*` en de drie tabellen verwijderen. Is er al geboekt, dan blijven de boekingen in
`fin_journal_entries` (bron `loonfactuur`) staan en is terugdraaien een boekhoudkundige beslissing, geen technische.

## 4. Routes en toegang

| Route | Wie | Bewaakt door | Test |
| --- | --- | --- | --- |
| `/loonfacturen` (pagina) | aangemelde beheerder; schrijven alleen de eigenaar van Riory BV | `_authenticated`-layout; elke serverfunctie `requireSupabaseAuth` + `has_role(admin)`; de databank `payroll_booking_guard` | `payroll-booking-release.test.tsx` (serverfuncties), `booking.db.test.ts` (rechten, ander bedrijf) |
| `/api/public/cron/loonfacturen` (POST) | alleen de planning met `LOVABLE_CRON_SECRET` | `authenticateCronRequest` vóór alles; leest het verzoek niet; schrijft alleen via `payroll_booking_service_*` (alleen `service_role`) | `payroll-booking-release.test.tsx`: zonder/verkeerde sleutel 401, zonder ingestelde sleutel 500, juiste sleutel → alleen de serververbinding wordt doorgegeven, fout lekt niets |

De route hangt af van `src/integrations/supabase/cron-auth.ts` en het geheim `LOVABLE_CRON_SECRET` (bestaan al voor de andere
geplande routes). Er is geen planning naar deze route; zonder planning wordt ze nooit aangeroepen.

De gewone schermen lezen `payroll_invoice_bookings` rechtstreeks (alleen lezen, RLS: eigenaar). Bestaat de tabel nog niet,
dan is het antwoord een fout die als "niets geboekt" behandeld wordt: geen melding, geen foutscherm — wel één mislukt
verzoek in het netwerklogboek per paginabezoek van Aankoopfactuur en Boekhouding ▸ Dagboeken tot de migratie toegepast is.

## 5. Alleen dit onderdeel uitbrengen op een geverifieerde gepubliceerde basis (ontwerp, niet uitgevoerd)

Publiceren neemt altijd de volledige hoofdversie van het project mee; een deel publiceren of een concept (draft)
rechtstreeks publiceren kan niet. "Alleen dit onderdeel" betekent dus: de hoofdversie moet op het moment van publiceren
gelijk zijn aan *gepubliceerde basis + deze patch*. Dat is een beslissing van de eigenaar over de andere blokken en is hier
niet uitgevoerd.

1. **Basis vaststellen.** Welke commit is gepubliceerd, is hier niet geverifieerd. Kandidaat is `8c5d8f2` (vóór het eerste
   niet-gepubliceerde blok) plus wat sindsdien wél gepubliceerd is. Vast te stellen door de eigenaar in het publicatiescherm
   / de versiegeschiedenis, en na te kijken met `git log <basis>..HEAD --oneline` tegen `docs/release-manifest.md`.
2. **Patch samenstellen in een afgezonderde kopie** (lokale werkmap of aparte Git-tak van de gekoppelde repository; geen
   tak die met de editor synchroniseert):
   ```sh
   git worktree add ../loonfacturen <basis>
   cd ../loonfacturen
   git checkout <commit van deze opdracht> -- $(sed -n '/<!-- patch-files -->/,/<!-- \/patch-files -->/p' docs/payroll-invoice-booking-patch.md | sed -n 's/^- `\(.*\)`$/\1/p')
   ```
   (het manifest zelf eerst uit de commit halen). Daarna met de hand de regels uit de tabel "Gedeelde bestanden" toevoegen
   en `src/routeTree.gen.ts` laten hergenereren door de ontwikkelserver of een build.
3. **Nakijken in die kopie:** `git diff <basis> --stat` toont uitsluitend de eigen bestanden, de vijf gedeelde bestanden en
   `routeTree.gen.ts`. Dan:
   ```sh
   bunx vitest run src/lib/payroll-booking src/test/payroll-booking.test.tsx src/test/payroll-booking-release.test.tsx
   PAYROLL_BOOKING_PG_URL=postgres://postgres@127.0.0.1:54329/postgres bunx vitest run src/lib/payroll-booking/booking.concurrency.pg.test.ts   # lokale wegwerpserver
   bunx vitest run            # de rest van de basis blijft groen
   ```
   plus typecontrole en build.
4. **Databank:** voorcontrole uit §3, dan `drizzle/pending/payroll_invoice_booking.sql` ongewijzigd als eigen migratie
   (volgend vrij nummer in `drizzle/migrations`), typen laten vernieuwen, nacontrole uit §3. Los van de migraties van
   andere blokken; die zijn geen voorwaarde.
5. **In de hoofdversie brengen en publiceren:** pas wanneer de hoofdversie alleen nog basis + patch bevat (of de eigenaar
   de andere blokken uitdrukkelijk mee wil uitbrengen). Na publicatie staat het onderdeel nog steeds uit.
6. **Ingebruikname** volgt daarna de stappen in `docs/payroll-invoice-booking.md` ▸ "Voorwaarden voor ingebruikname":
   meekijken zonder boeken, dan inschakelen, en pas als aparte beslissing onbewaakt + planning.

Volgorde code ↔ databank: de code verdraagt een databank zonder de tabellen (scherm toont "nog niet beschikbaar", gewone
schermen tonen niets). De databank verdraagt oude code (niets roept de nieuwe functies aan). Beide volgordes zijn veilig.

## 6. Wat dit niet is

- Geen bewijs dat een echte inkomende factuur gevalideerd is: de vorm met vijf lijnen is gebouwd op verzonnen namen
  ("RSZ werknemersbijdragen", "RSZ werkgeversbijdragen", "Fonds voor bestaanszekerheid", "Bedrijfsvoorheffing",
  "Beheerskost"). Wijken de echte namen af, dan gaat de factuur naar controle (`factuurlijn_onbekend`) en moet de lijst met
  bekende namen in `invoiceLineRole` uitgebreid worden na inzage door de eigenaar.
- Geen volledige dubbelcontrole voor handmatige boekingen: een aankoopboeking zonder het factuurnummer als referentie, of
  met het nummer maar zonder leverancier, factuurtotaal of 453/454, wordt niet als dezelfde factuur herkend.
- Geen backfill, geen betaling, geen bankwijziging, geen rechtenwijziging, geen instelling of geheim.
