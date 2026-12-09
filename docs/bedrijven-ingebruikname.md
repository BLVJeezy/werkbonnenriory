# Bedrijvenomgeving en platformbeheer in gebruik nemen

> **Vervallen op 9 december 2026.** De eigenaar koos voor één app met alle bedrijven; er komt geen apart project. Zie `docs/een-app-ombouw.md`.

Nog niets hiervan is uitgevoerd. Riory blijft bij elke stap ongemoeid: geen enkele stap gebruikt de Riory-database, -logins of -adressen.

## Wat de eigenaar zelf doet

1. Maak in hetzelfde werkgebied een **nieuw, leeg project** aan (bv. "Bedrijvenplatform"). Geen remix van Riory Werkbonnen: een remix
   neemt de Riory-code mee.
2. Kies twee adressen die niet `werkbonnen.riory.be` zijn en van elkaar verschillen:
   - voor de bedrijven, bv. `app.riory.be`;
   - voor het beheer, bv. `beheer.riory.be`.
3. Plak in dat nieuwe project het startbericht hieronder.
4. Geef het e-mailadres door waarmee je platformbeheerder wordt.

## Startbericht voor het nieuwe project

> Zet dit project op als aparte bedrijvenomgeving. Lees uit het project "Riory Werkbonnen" de bestanden
> `docs/bedrijven-ingebruikname.md`, `docs/bedrijven-pilot.md` en `src/lib/bedrijven/AGENTS.md` en volg ze. Schakel de eigen database
> en login in, zet openbare registratie uit en pas daarna in deze volgorde toe: `drizzle/pending/bedrijven_pilot.sql`,
> `docs/pending/bedrijven-newsletter-provider.sql`, `docs/pending/bedrijven-platform-admin.sql`. Neem geen Riory-gegevens, -namen of
> -koppelingen over.

## Wat daarna technisch moet gebeuren (in het nieuwe project)

1. Eigen backend aan; e-mail/wachtwoord aan, **openbare registratie uit**, geen sociale login.
2. De drie databasebestanden toepassen in de volgorde hierboven. Elk bestand weigert zichzelf op de Riory-database.
3. Een login aanmaken voor de eigenaar en die als eerste platformbeheerder toevoegen:
   `insert into public.platform_admins (user_id, display_name) values ('<login-id>', 'Naam');`
   Dit kan alleen rechtstreeks in de database; via de app kan niemand zich beheerder maken.
4. De code van de bedrijvenomgeving overnemen: `src/lib/bedrijven`, `src/components/bedrijven`, `src/bedrijven-app`,
   `src/routes/bedrijven*` en de tests `src/test/bedrijven-*`. Niets uit `src/integrations` of de rest van Riory.
5. Instellingen (alleen de publieke sleutel van de nieuwe backend):
   - `VITE_PILOT_SUPABASE_URL`, `VITE_PILOT_SUPABASE_PUBLISHABLE_KEY`
   - `VITE_PILOT_ORIGINS` = adres van de bedrijven
   - `VITE_PILOT_ADMIN_ORIGINS` = adres van het beheer (mag niet in `VITE_PILOT_ORIGINS` staan)
6. Bouwen en keuren: `bun run bedrijven:build` en `bun run bedrijven:beheer:build`; beide moeten eindigen op "Artefact goedgekeurd".
7. Elk artefact op zijn eigen adres zetten (`dist/bedrijven` en `dist/bedrijven-beheer`).

## Controle na het live zetten

- Beheeradres: aanmelden als beheerder toont "Platformbeheer"; een login van een bedrijf krijgt "Geen toegang".
- Bedrijfsadres: het beheer is daar niet te vinden; een zaakvoerder ziet alleen het eigen bedrijf.
- `werkbonnen.riory.be/bedrijven` blijft "Niet beschikbaar".
- Maak één proefbedrijf aan in het beheer, zet een onderdeel uit en weer aan, en kijk of het bedrijf dat ziet.

## Nog onzeker

- Hoe de twee losse artefacten in een nieuw project op twee adressen gehost worden, is niet uitgeprobeerd; mogelijk is een eigen
  statische host nodig (zie "Geïsoleerde uitrol" in `docs/bedrijven-pilot.md`).
- Logins aanmaken of uitnodigen vanuit het beheer bestaat nog niet; logins worden in de nieuwe backend aangemaakt.
