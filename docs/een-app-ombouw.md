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

- [ ] 64 serverbestanden die met volledige rechten werken (`supabaseAdmin`) per bedrijf afbakenen.
- [ ] Geplande taken per bedrijf; 13 openbare adressen (`api/public/*`) bepalen het bedrijf uit hun token.
- [ ] Nummering (facturen, offertes, werkbonnen, klanten), instellingen (nu één rij) en 166 unieke sleutels per bedrijf.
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
