# Eén app voor alle bedrijven — stand van de ombouw

Keuze van de eigenaar op 9 december 2026: Riory Werkbonnen wordt zelf de app waarin alle bedrijven staan, met
Riory als eerste bedrijf. Bronplan: `docs/riory-integratie.md` in het project *inbox-to-workorder* (stappen B–E).
Dit vervangt de eerdere keuze "nieuwe aparte omgeving" van dezelfde dag.

Vaste regels: alleen toevoegingen aan de database (voorvertoning en live delen dezelfde gegevens), niets wissen of
hernoemen, Riory blijft exact werken zoals nu, niets publiceren zonder akkoord.

## Stap B — fundering (onzichtbaar voor Riory)

- [x] B-a `0187_tenants_foundation`: `tenants` (Riory = enige open bedrijf), `platform_admins` (info@riory.be),
      `current_tenant_id()`, `default_tenant_id()`, `tenant_id` op elke tabel met alle bestaande rijen op Riory,
      invoegtrigger `aa_set_tenant_id`. **Geen** toegangsregel gewijzigd.
- [x] B-b1 `0188_tenant_isolation` (9 dec 2026, 19u): RESTRICTIVE `tenant_isolation` op alle 104 tabellen, bovenop de
      bestaande regels. De migratie telde zelf per login en per tabel de zichtbare rijen vóór en na (identiek, anders
      teruggedraaid). Daarna gecontroleerd met een proeflogin zonder rol (ziet niets), als beheerder, ploeg en marketing;
      een rij naar een ander bedrijf verplaatsen wordt geweigerd.
- [ ] B-b2 FK-bewaker en `assert_same_tenant` (verwijzingen over bedrijven heen weigeren); nodig vóór een tweede
      bedrijf opengaat, niet voor Riory alleen.
- [ ] B-c `tenant_id` verplicht maken zodra B-b een week zonder lege waarden draait.

## Stap C — scheiding per bedrijf in de code

- [x] C-1 (9 dec 2026) `0189_tenant_numbering` + `src/lib/tenant.server.ts` + `src/lib/tenant-settings.ts`:
  - **Instellingen**: één rij per bedrijf (unieke sleutel); code leest via `ownSettings`, nergens meer rij 1 of "de eerste rij".
  - **Nummering**: factuur/creditnota/offerte uit de instellingen van het eigen bedrijf; werkbon- en klantnummers uit
    `tenant_counters`. Riory telt verder vanaf dezelfde stand (zelfcontrole in de migratie; proef: klant 003255, werkbon 269).
  - **Geplande taken**: lopen per open bedrijf met `tenantDb` (filtert lezen/wijzigen/wissen, stempelt nieuwe rijen, geeft het
    bedrijf mee in de `x-tenant-id`-header die `default_tenant_id()` alleen van `service_role` aanvaardt). Per bedrijf:
    afspraakmails, contractfacturen, betalingsherinneringen, offerteherinneringen, Ponto, aankoopmails. Alleen het eerste
    bedrijf (koppeling op serverniveau of Riory-onderdeel): Peppol-ontvangst, Finance, klantportaalmails, Lovable-facturen.
  - **Mailverzending**: de afzendermailbox is die van een beheerder van het eigen bedrijf (`tenantAdmins`), nooit meer
    "de eerste gekoppelde beheerder" over alle bedrijven heen.
  - Gecontroleerd op de echte gegevens (alleen lezen): Riory ziet alles van Riory, een ander bedrijf ziet 0 rijen en krijgt
    geen instellingen; een onbekend bedrijf wordt geweigerd.
- [x] C-2 (9 dec 2026) Serverfuncties van aangemelde gebruikers die met volledige rechten werken, gebruiken
      `adminDbForUser` (17 plaatsen: logins voor ploegen, medewerkers, marketing en beheerders, sms, WhatsApp,
      afspraakmails, contractfacturen, aankoopmail, portaalbeheer): lezen en schrijven binnen het eigen bedrijf, een nieuwe
      rol krijgt het bedrijf van de handelende beheerder. Mailboxkoppelingen krijgen het bedrijf van hun gebruiker,
      verzendverslagen dat van het brondocument. Een test weigert elk nieuw bestand dat volledige rechten rechtstreeks opent.
      Niet aangeraakt (eigen vrijgave, alleen Riory): tijdklok (`tikklok/`), loonverwerking, Lovable-facturen.
- [x] C-3 Openbare ingangen (9 dec 2026). Koppelingen met één sleutel voor de hele app (reviews, attributie, boekhoudfeed,
      klantportaal op www.riory.be) werken via `homeTenantDb` uitsluitend voor het eerste bedrijf; de review- en attributiefunctie
      filteren ook in de database op bedrijf. Links met een geheim token (offerte, afspraak, document, mail-open, filmpje,
      werkbon ondertekenen, ploeg-/medewerkeruitnodiging, uitschrijven) zoeken eerst het bedrijf van hun rij via `tenantDbForRow`.
      Open: een tweede bedrijf heeft eigen sleutels en een eigen portaaladres nodig; `nieuwsbrief-afbeelding` hoort bij de opslagstap.
- [ ] C-4 Unieke sleutels per bedrijf (o.a. `invoices_number_key` is nog globaal naast de nieuwe sleutel per bedrijf;
      `upsert` kan anders een rij van een ander bedrijf raken), SQL-taak `close_subcontractor_work_orders`, en een
      instellingenrij + tellers bij het aanmaken van een bedrijf.
- [ ] Bestandsopslag (7 opslagplaatsen) per bedrijf.
- [ ] Koppelingen per bedrijf: Outlook, Peppyrus, Ponto, sms/WhatsApp, bpost. Riory houdt zijn huidige koppelingen.
- [ ] Alleen bij Riory zichtbaar en ongewijzigd: Simpla-historiek, Boekhouding/Finance, klantportaal-API, tijdklok,
      loonverwerking, WhatsApp-sjabloon, Lovable-facturen.

## Stap D — beheerportaal en bedrijfsfuncties

- [ ] "Alle bedrijven" in deze app voor platformbeheerders (bedrijf aanmaken, openen, logins, onderdelen).
- [ ] Het losse `/bedrijven`-bouwdoel en het losse platformbeheer worden daarna overbodig; pas verwijderen na akkoord.

## Stap E — bestaande bedrijven overzetten

- [ ] Zinspiratie/Bijz Inspiratie importeren onder een eigen bedrijf; logins opnieuw aanmaken.

## Pas hierna mag een tweede bedrijf open

De database weigert een tweede open bedrijf (`tenants_single_open`) tot stap C af is.
