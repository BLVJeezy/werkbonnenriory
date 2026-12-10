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
- [x] B-b2 (9 dec 2026, `0191_tenant_hardening`) Op elke tabel een trigger `ab_same_tenant`: een rij wisselt nooit van bedrijf
      (ook niet met volledige rechten) en kan niet verwijzen naar een rij van een ander bedrijf. Een login hoort bij één bedrijf.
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
- [x] C-4 (9 dec 2026) Unieke sleutels per bedrijf: factuurnummer, leverancier, klantsector, syndicus, project, ingelezen
      aankoopdocument, boekingsregel. Databasefuncties met verhoogde rechten zoeken alleen binnen het eigen bedrijf
      (klant bij taak, leverancier bij aankoop, foto-overzicht, prijsindexatie, aankoopinlezing, bankkoppeling, concept wissen).
      **Afgerond 10 dec na publicatie:** de oude sleutel `customers_identity_key_idx` (klant uniek over alle bedrijven) verwijderd;
      de bedrijfsgebonden klantsleutel blijft behouden. Dezelfde naam en hetzelfde adres kunnen nu apart bij twee bedrijven bestaan.
- [x] Bestandsopslag: bestaande paden zijn van het eerste bedrijf; elk ander bedrijf bewaart onder `t/<bedrijf>/` (RESTRICTIVE
      regel op `storage.objects`; client via `storagePathForMe`, server via `storagePrefix`). Nieuwsbriefafbeeldingen en
      leningdocumenten zijn nog niet aangepast en weigeren voor een ander bedrijf.
- [x] Riory-eigen onderdelen: tijdklok-tabellen hebben `home_only`; serverfuncties van tijdklok, loonverwerking, Lovable-facturen,
      Simpla en Peppyrus weigeren andere bedrijven (`requireHomeTenant`); sms, WhatsApp en Peppol-verzending staan voor hen uit.
- [x] Bedrijfsgegevens: `settings.profile_fallback = false` voor nieuwe bedrijven → geen terugval op Riory-adres, geen Riory-logo of
      -voorwaarden in pdf's, eigen naam in mailkop en -voet (`CompanyProfile.ownBrand`).
- [x] Eigen Peppol-koppeling per bedrijf (versturen en ontvangen met de eigen Peppyrus-sleutel, 10 dec 2026).
- [ ] Koppelingen per bedrijf: eigen sms, WhatsApp, bpost. Riory houdt zijn huidige koppelingen.
- [ ] Vaste Riory-teksten: ongeveer 80 vermeldingen van "Riory" in 48 bestanden (mailteksten, klantpagina's, contracttekst,
      app-naam, dashboardsecties met Simpla). Contracten en nieuwsbrieven zijn daarom vergrendeld voor nieuwe bedrijven.

## Stap D — beheerportaal en bedrijfsfuncties

- [x] (9 dec 2026) Pagina **Bedrijven** (`/platform`, alleen platformbeheerder): bedrijf aanmaken met eerste beheerder, openen/sluiten,
      onderdelen vrijgeven of vergrendelen. Geen inzage in gegevens van een bedrijf. Nieuwe bedrijven starten met
      `DEFAULT_LOCKED_MODULES` (loon, boekhouding, medewerkers, interventiekaart, contracten, nieuwsbrieven).
- [ ] Het losse `/bedrijven`-bouwdoel en het losse platformbeheer worden daarna overbodig; pas verwijderen na akkoord.

## Stap E — bestaande bedrijven overzetten

- [x] Zinspiratie-proefexport op 10 dec onder een eigen bedrijf ingevoerd en gecontroleerd; klant, product, leverancier, instellingen en bronnummering zijn bruikbaar. Voorraadgeschiedenis, logo en originele huisstijl zijn bewaard in de afgeschermde bronkopie. Dit is nog geen volledige operationele overstap: facturen/offertes uit tot btw-vrijstelling aangesloten is; geen bedrijfslogin of koppeling overgenomen. Zie `docs/zinspiratie-proefexport-controle.md`.

## Vóór een echt tweede bedrijf

De database laat nu meerdere open bedrijven toe. Getest met een proefbedrijf (daarna verwijderd): het ziet en raakt niets van
Riory, Riory ziet niets van het proefbedrijf, nummering en bestanden zijn gescheiden. Nog te doen, in deze volgorde:

1. **Publiceren — voltooid 10 dec.** De actuele bedrijfsafscherming is gepubliceerd met akkoord van de eigenaar.
2. `customers_identity_key_idx` laten vallen — voltooid na bevestigde publicatie; bedrijfsgebonden klantsleutel blijft behouden.
3. Vaste Riory-teksten en de koppelingen per bedrijf (zie boven).

## Overkoepelend beheerportaal (9 dec 2026)
- `/platform` staat buiten de bedrijfsapp. Alleen portaalbeheerders komen erin.
- Globale beheerder = eigen login zonder bedrijf. "In dit bedrijf werken" geeft tijdelijk de beheerdersrol in dat bedrijf; de balk onderaan brengt hem terug en haalt die rol weg. Bij aanmelden start hij altijd in het portaal.
- Een bedrijfslogin kan nooit globale beheerder worden, en een globale beheerder kan nooit op een andere manier aan een bedrijf hangen.
- Overgang: info@riory.be staat nog als bedrijfslogin met portaaltoegang (kan geen ander bedrijf in). Zodra de eigenaar zijn globale login heeft aangemaakt, trekt hij die toegang in.
- Bekende beperkingen: Boekhouding/Finance van Riory is gebonden aan de eigenaar-login en opent dus niet voor de globale beheerder; mailboxkoppelingen zijn per bedrijfsbeheerder.
