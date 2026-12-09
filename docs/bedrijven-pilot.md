# Bedrijvenpilot — aparte omgeving voor andere bedrijven (`/bedrijven`)

Stand: **alleen broncode, niets gepubliceerd, niets toegepast.** Geen migratie, geen instelling, geen login, geen mail, geen
verbinding en geen enkel bestaand gegeven is aangeraakt. Alle tests draaien op verzonnen bedrijven in een database in het geheugen
of op een lokale wegwerpdatabase.

## Wat er staat

Een afgescheiden deel van dezelfde broncode waarin een ander bedrijf met zijn eigen gegevens werkt:

- aanmelden met een vooraf toegekend account (geen registratie), bedrijf kiezen wanneer iemand bij meerdere bedrijven hoort;
- eigen bedrijfsnaam, ondernemingsnummer en voorvoegsel van de werkbonnummers;
- team met drie rollen: zaakvoerder, planner, uitvoerder;
- eigen klanten, eigen activiteiten met uurtarief;
- planning per week met een daglijst, "nog in te plannen", werkbon aanmaken en toewijzen aan het eigen team;
- "Mijn werk": de toegewezen persoon start, noteert en werkt af;
- een eigen doorlopende werkbonnummering per bedrijf.

Bewust **niet** aanwezig, ook niet als lege knop: definitieve facturen, personeel/HR, documenten, Ponto, Peppol, Stripe, mail- of sms-automatisering,
betaalacties, foto's, handtekening, offertes.

## Waarom een aparte backend

De bestaande tabellen (`work_orders`, `customers`, `activities`, `technicians`, …) kennen geen bedrijf; de financiële tabel `companies`
is geen toegangsregeling. Externe gebruikers mogen daarom nooit in het bestaande loginproject terechtkomen. De pilot:

- gebruikt een **eigen backendproject met eigen login**, ingesteld via `VITE_PILOT_SUPABASE_URL`, `VITE_PILOT_SUPABASE_PUBLISHABLE_KEY`
  en `VITE_PILOT_ORIGINS` (toegelaten adressen, door komma's gescheiden);
- blijft **dicht** ("Deze omgeving is niet beschikbaar") zolang één van die drie ontbreekt — er is geen terugval;
- **weigert** de bestaande backend (zelfde adres, projectnummer of sleutel), een geheime sleutel, een niet-toegelaten adres en elk adres
  van de bestaande app (`werkbonnen.riory.be`, `werkbonnenriory.lovable.app`, de voorvertoning), ook als dat in de lijst staat
  (`src/lib/bedrijven/config.ts`, getest in `config.test.ts`);
- importeert niets uit `src/integrations`, roept geen bestaande serverfunctie, route of uitgaande koppeling aan en heeft geen serverdeel:
  de browser praat alleen met de pilotbackend, met de publieke sleutel en de login van de gebruiker. Er is **geen service-sleutel** nodig;
- bewaart de sessie onder een eigen sleutel (`bedrijven-pilot-…`), dus los van elke andere login in dezelfde browser;
- heeft geen link vanuit het menu van de bestaande app.

## Afscherming in de database (`drizzle/pending/bedrijven_pilot.sql`)

- Het bestand **weigert zichzelf** op de bestaande werkbonnendatabase (herkent `work_orders`, `user_roles`, `technicians`, `tk_employees`,
  `fin_accounts`). Het hoort uitsluitend in het pilotproject. Het staat niet in het migratiejournaal.
- Tabellen: `companies`, `company_counters`, `company_members`, `company_customers`, `company_activities`, `company_work_orders`,
  `company_audit`. Elke rij draagt `company_id`; werkbonnen verwijzen met **samengestelde sleutels** `(company_id, …)` naar klant,
  activiteit, uitvoerder en maker, zodat een verwijzing naar een ander bedrijf onmogelijk is, ook bij een fout in een functie.
- Ingelogde gebruikers hebben alleen **leesrecht**, begrensd door rijbeveiliging op actief lidmaatschap en rol. Bezoekers hebben niets.
- **Schrijven kan alleen via benoemde functies** die de rol van de aanvrager uit de sessie nakijken en de rij van het lid vasthouden tot
  het einde van de bewerking: `company_update_profile`, `company_set_member`, `company_save_customer`, `company_save_activity`,
  `company_create_work_order`, `company_plan_work_order`, `company_job_action`, `company_my_jobs`. Elke functie heeft een leeg zoekpad
  en uitdrukkelijke uitvoerrechten.
- Rollen: zaakvoerder beheert bedrijf, tarieven en bestaande teamleden; planner beheert klanten en planning; uitvoerder ziet en bewerkt
  alleen wat aan hem is toegewezen (`company_job_action`: starten, notitie, afwerken — klant, dag, toewijzing, nummer en omschrijving
  blijven onaangeroerd; na afwerken ligt de bon vast). Er blijft altijd minstens één actieve zaakvoerder.
- Nieuwe bedrijven en **nieuwe** teamleden maakt alleen de platformbeheerder aan (`platform_create_company`, `platform_add_member`),
  niet uitvoerbaar voor ingelogde gebruikers. Een bestaande koppeling wordt nooit stil overschreven.
- Nummering: teller en werkbon ontstaan in dezelfde bewerking; een geweigerde aanmaak verbruikt geen nummer.

## Gewijzigde bestanden (alles nieuw, behalve de twee laatste)

- `drizzle/pending/bedrijven_pilot.sql`
- `src/lib/bedrijven/{config.ts,config.test.ts,transport.ts,client.ts,api.ts,rules.ts,AGENTS.md}`
- `src/components/bedrijven/{context.tsx,parts.tsx,Shell.tsx,CompanyLayout.tsx,Planning.tsx,MyJobs.tsx,Customers.tsx,Activities.tsx,Team.tsx,Settings.tsx}`
- `src/routes/bedrijven.tsx`, `bedrijven.index.tsx`, `bedrijven.$companyId.tsx`, `bedrijven.$companyId.index.tsx`,
  `bedrijven.$companyId.{mijn-werk,klanten,activiteiten,team,instellingen}.tsx`
- `src/test/{bedrijven-db.ts,bedrijven-pilot.test.ts,bedrijven-concurrency.test.ts,bedrijven-standalone.test.ts}`
- los bouwdoel: `src/bedrijven-app/{index.html,main.tsx,router.tsx,vite.config.ts,build.ts,build-rules.ts,csp.ts,no-legacy-hosts.ts,demo.html,demo.tsx,public/_redirects}`,
  `src/lib/bedrijven/legacy-hosts.ts`; gedeeld: drie regels `bedrijven:*` in `package.json`
  (de vroegere testpagina `src/test/bedrijven-browser.fixture.tsx` is vervangen door `demo.tsx`)
- `docs/bedrijven-pilot.md`
- gedeeld: `src/routeTree.gen.ts` (automatisch gegenereerd, alleen de nieuwe adressen), `docs/release-manifest.md` (één rij)

Basis: `fbf3b6c`. De pilot gebruikt geen enkel ander nog niet gepubliceerd blok; alleen de gedeelde bouwstenen `components/ui/button`,
`components/ui/sonner` en `styles.css`. Geen bestaand scherm, menu, route, serverfunctie of bestaande test is gewijzigd.
Er is geen aparte tak gemaakt (dat kan hier alleen via een concept, dat niet op de wijzigingen van deze beurt kan voortbouwen);
voor een afzonderlijke uitgave: neem precies de bestanden hierboven over op een tak vanaf de gepubliceerde basis.

## Getest (verzonnen gegevens)

- `bunx vitest run src/test/bedrijven-pilot.test.ts src/lib/bedrijven/config.test.ts` — 37 tests: weigering op de bestaande database;
  bezoekers krijgen geen tabel en geen functie; login zonder lidmaatschap ziet niets; twee bedrijven lezen alleen zichzelf, ook met het
  nummer van het andere bedrijf in de vraag of in het adres; niemand schrijft rechtstreeks; verwijzingen over bedrijven heen geweigerd
  in de functies én door de sleutels; eigen nummering per bedrijf; rollen niet te vervalsen; platformfuncties onbereikbaar; laatste
  zaakvoerder beschermd; uitvoerder alleen eigen toegewezen werk, geen tarieven, geen klantenbestand; afgewerkte bon vergrendeld;
  uitgeschakeld lid of bedrijf verliest alles; lid van twee bedrijven heeft per bedrijf de eigen rol; configuratie dicht zonder instellingen.
- `BEDRIJVEN_LOCAL_PG_SOCKET=/tmp/bedrijven-pg/socket bunx vitest run src/test/bedrijven-concurrency.test.ts` — 3 tests op een lokale
  PostgreSQL 17 met echte gelijktijdige sessies: acht gelijktijdige aanmaken geven 1–8; twee zaakvoerders die elkaar tegelijk terugzetten:
  precies één lukt; afwerken tegenover opnieuw toewijzen: één wint. Zonder die variabele worden deze drie overgeslagen.
- Browser (390×844 en 1280×1800), de echte schermen op de lokale demopagina tegen de database in het geheugen, alle externe verzoeken
  geblokkeerd: fout wachtwoord; login zonder bedrijf; zaakvoerder maakt activiteit, klant en werkbon; adres van het andere bedrijf geeft
  "Geen toegang"; uitvoerder ziet alleen eigen werk zonder tarief en werkt af; planner ziet de bon vergrendeld; tweede bedrijf met eigen
  nummering en eigen team; lid van twee bedrijven wisselt.
- De **echte** route in deze omgeving (`http://localhost:8080/bedrijven`): dicht, geen aanmeldscherm, geen enkel backendverzoek.

## Niet getest

- Een echte aparte backend: het databasebestand draaide op PGlite en lokale PostgreSQL 17, niet op een beheerd project. De echte
  verbinding (`client.ts`, ± 40 regels: lezen per tabel en functies aanroepen) en echt aanmelden zijn dus niet uitgevoerd; de testpagina
  vervangt alleen die verbinding, niet de rechten.
- Een aparte uitrol op een eigen adres (het artefact is alleen lokaal geserveerd), twee sessies naast elkaar op twee adressen.
- Sessieverloop, wachtwoord wijzigen of herstellen (bestaat niet in de pilot).

## Los bouwdoel (`src/bedrijven-app`) — eigen artefact zonder de bestaande app

`bun run bedrijven:build` maakt in `dist/bedrijven` een statisch artefact (startpagina, één script, één opmaakbestand,
`_redirects`, `404.html`) met **alleen** de schermen van de bedrijvenomgeving. Het gebruikt een kale Vite-instelling, niet die van de
hoofdapp: geen serverdeel, geen routes, buitenlaag, verbinding, pictogrammen of instellingen van de bestaande app.

- **Zelfde schermen:** `router.tsx` hangt de echte routebestanden `src/routes/bedrijven*` in een eigen boom; `/` gaat naar `/bedrijven`,
  elk ander adres toont "Pagina niet gevonden". De hoofdapp is niet gewijzigd; `/bedrijven` blijft daar gesloten.
- **Alleen `VITE_PILOT_*`** komt in het artefact (`envPrefix`), uit de omgeving of uit `src/bedrijven-app/.env.local` (niet in git).
  Instellingen van de bestaande app worden nooit meegebouwd, ook niet als ze in de omgeving staan.
- **Vóór het bouwen** keurt `build.ts` de instellingen met de volledige regels, inclusief backend, sleutel en adressen van de bestaande
  app. Niets ingesteld → een **gesloten** artefact ("Niet beschikbaar"); half of fout ingesteld → de bouw wordt geweigerd.
  Omdat die keuring vooraf gebeurt, bevat het artefact zelf de lijst met bestaande adressen niet (`no-legacy-hosts.ts`); tijdens het
  draaien telt alleen een adres dat letterlijk in `VITE_PILOT_ORIGINS` staat.
- **Na het bouwen** doorzoekt `build.ts` elk bestand (dus ook later geladen delen): geen naam, adres, route, backend of sleutel van de
  bestaande app, niets van de lokale demo, geen onverwacht bestand, geen ontbrekende verwijzing, geen extern adres in opmaak of
  startpagina. Eén vondst = de bouw mislukt.
- **De browser zelf** laat via de ingebouwde beveiligingsregel (CSP) alleen verzoeken toe naar het eigen adres en de pilotbackend;
  zonder instellingen naar niets.
- Lettertypes worden niet van buiten geladen: het artefact gebruikt de systeemletter. De kleuren zijn die van de gedeelde opmaak.

### Lokale demo (niet in het artefact)

`bun run bedrijven:demo` opent `http://localhost:4173/demo.html`: de echte schermen tegen de testdatabase in het geheugen met twee
verzonnen bedrijven (logins en wachtwoord staan onderaan de pagina). Herladen wist alles. `demo.html` is geen invoer van de bouw;
de keuring weigert elk spoor ervan in het artefact.

### Geïsoleerde uitrol — exacte stappen (nog niet uitgevoerd)

1. Maak een **nieuw, leeg** backendproject aan dat niets met het bestaande deelt. Zet registratie uit, e-mailbevestiging aan, geen
   sociale login.
2. Voer `drizzle/pending/bedrijven_pilot.sql` uit in de databaseconsole van dat project. Op de bestaande database stopt het vanzelf.
3. Maak twee à drie verzonnen logins aan in het loginbeheer van dat project en koppel ze in de databaseconsole:
   `select public.platform_create_company('Voorbeeld bv', null, '<login-id zaakvoerder>', 'Naam');`
   `select public.platform_add_member('<bedrijf-id>', '<login-id>', 'planner' | 'technician', 'Naam');`
4. Kies een **eigen adres** op een eigen statische host (niet het project of domein van de bestaande app), bv. `https://app.<eigen-domein>`.
5. Bouw met drie instellingen (alleen de publieke sleutel):
   `VITE_PILOT_SUPABASE_URL=https://<pilotproject> VITE_PILOT_SUPABASE_PUBLISHABLE_KEY=<publieke sleutel> VITE_PILOT_ORIGINS=https://app.<eigen-domein> bun run bedrijven:build`
   De uitvoer moet eindigen op "Artefact goedgekeurd".
6. Zet de inhoud van `dist/bedrijven` op die host. Elk onbekend pad moet `index.html` teruggeven: `_redirects` regelt dat op
   Cloudflare Pages en Netlify, `404.html` op hosts die daarop terugvallen. Lokaal nakijken kan met `bun run bedrijven:preview`
   (poort 4174; zet dan `http://localhost:4174` in `VITE_PILOT_ORIGINS`).

### Echte aanmeldcontrole na de uitrol (nog niet uitgevoerd)

Met de netwerkweergave van de browser open, op het eigen adres:

1. `/` gaat naar `/bedrijven` en toont "Aanmelden"; paginabron en tabblad tonen alleen "Werkbonnen voor bedrijven".
2. Fout wachtwoord → foutmelding; juiste login van de zaakvoerder → eigen bedrijfsnaam.
3. Alle verzoeken gaan naar het eigen adres of het pilotproject, nergens anders.
4. In de opslag van de browser staat alleen een sleutel `bedrijven-pilot-…`.
5. Herladen houdt de sessie; afmelden wist de sleutel en toont weer "Aanmelden".
6. Loop de werkstroom na met twee bedrijven: activiteit, klant, werkbon, uitvoerder werkt af, adres van het andere bedrijf geeft
   "Geen toegang", login zonder bedrijf geeft "Nog geen toegang".
7. `/auth`, `/tikklok` en `/aankoopfacturen` geven "Pagina niet gevonden".

### Getest voor het losse bouwdoel (verzonnen gegevens, alles lokaal)

- `bunx vitest run src/test/bedrijven-standalone.test.ts` — 21 tests: gesloten zonder instellingen, weigering van halve instellingen,
  bestaande backend/sleutel/adressen, geheime sleutel, adres zonder https; verzoekregel; keuring van het artefact (naam, route,
  backend, demo, extern adres, ontbrekend deel, onverwacht bestand); de ingang bereikt in de bron alleen de bedrijvenomgeving,
  `components/ui/{button,sonner}`, `lib/utils` en `styles.css`, de testdatabase alleen via de demo.
- `bun run bedrijven:build` zonder instellingen: goedgekeurd, 5 bestanden, één script (± 614 kB) en één opmaakbestand (± 118 kB),
  **geen later geladen delen**. Met verzonnen instellingen: goedgekeurd. Met de bestaande backend en het bestaande adres: geweigerd.
- Browser tegen het **gebouwde** artefact zonder instellingen (390×844), elk verzoek buiten het eigen adres geblokkeerd en geteld:
  `/`, `/bedrijven` en een bedrijfsadres tonen "Niet beschikbaar" zonder aanmeldscherm; `/auth`, `/aankoopfacturen`, `/tikklok` en
  `/api/public/portal/login` tonen "Pagina niet gevonden"; opslag leeg; 0 externe verzoeken; geen fout van de verzoekregel.
- Browser tegen het gebouwde artefact met verzonnen instellingen en een **nagebootste** pilotbackend (antwoorden in de test zelf):
  sessie onder `bedrijven-pilot-pilot-backend-invalid`, een andere login-sleutel in dezelfde browser blijft onaangeroerd, verzoeken
  alleen naar het eigen adres en de pilotbackend met de pilotsleutel, afmelden wist de eigen sleutel; hetzelfde artefact op een
  niet-toegelaten adres blijft dicht met 0 verzoeken.
- Browser tegen de lokale demo (390×844 en 1280×1800), externe verzoeken geblokkeerd (0): fout wachtwoord; zaakvoerder maakt
  activiteit, klant en werkbon `-0001`; adres van het andere bedrijf geeft "Geen toegang"; uitvoerder ziet alleen eigen werk zonder
  tarief en werkt af; het tweede bedrijf ziet niets van het eerste.
- Hoofdapp: `http://localhost:8080/bedrijven` blijft "Niet beschikbaar".

## Nog nodig vóór een proef met echte bedrijven

1. **Uitrol en echte aanmeldcontrole uitvoeren.** Het losse artefact bestaat en is lokaal gekeurd, maar er is geen pilotbackend
   aangemaakt, geen eigen adres gekozen en niets geüpload; de echte verbinding (`client.ts`) is alleen tegen een nagebootste backend
   gelopen. Sessieverloop en -vernieuwing zijn dus niet gezien. De host moet zelf nog vaste beveiligingskoppen zetten die niet in de
   pagina kunnen (`frame-ancestors`, HSTS).
   **Team = losse personen.** Een werkbon wordt aan één teamlid toegewezen; ploegen, ploegplanning of meerdere uitvoerders per bon
   bestaan in de pilot niet. Dat is bewust niet toegevoegd in dit vervolg en mag niet verward worden met de ploegenplanning van
   de bestaande app.
2. Uitnodigen en wachtwoord kiezen door de zaakvoerder zelf (nu via de platformbeheerder), wachtwoordherstel, tweestapsverificatie.
3. Per bedrijf: gegevens exporteren, verwijderen op verzoek, back-up en herstel, bewaartermijnen, verwerkersovereenkomst, inzage in het logboek.
4. Verwijderen/archiveren van klanten en werkbonnen, heropenen van een afgewerkte bon, foto's en handtekening.
5. Toekomstige koppelingen, elk afzonderlijk en per bedrijf in te schakelen met eigen sleutels: facturatie, Peppol, bankkoppeling,
   online betalen, mail/sms, personeel en documenten. Geen ervan bestaat in de pilot.
6. Abonnement en facturatie van het platform zelf, voorwaarden, ondersteuning.

### Leverbonnen en webshopbestellingen

De zaakvoerder kiest in **Instellingen → Documenten en webshop** voor werkbonnen,
leverbonnen of beide. Werkbonnen blijven de standaard. Leverbonnen hebben een aparte
nummerreeks; drukken kan vanuit de gekozen leverbon, zonder prijs of factuurtotaal.
Een planner kan leverbonnen beheren; bestellingen/conceptfacturen zijn voor zaakvoerders.

Webshopbestellingen zijn standaard uit. In de proef vult een zaakvoerder één
genormaliseerd JSON-object in bij Bestellingen. Zie de fictieve voorbeeldorder
in `src/bedrijven-app/demo.tsx` en volledigere cases in
`src/test/bedrijven-leverbonnen.test.ts`. Schema versie 1 gebruikt de externe
order-ID per winkel, bevestiging, munteenheid, klant en leveradres, orderregels,
eventuele korting/verzending en oorspronkelijke totalen. Een ontbrekende
betaal- of orderbevestiging wordt niet zelf ingevuld. De database voorkomt
dubbele concepten; externe facturatie en niet-sluitende gegevens maken geen
concept aan. Er is geen definitief factuurnummer, Peppol of mail.

Een echte webshopadapter hoort uitsluitend op de afzonderlijke pilotbackend.
Verifieer eerst het platform, ondertekende events, winkel-tot-bedrijf-koppeling,
de gewenste trigger, eventuele bestaande facturatie en de fiscale behandeling.
De backend gebruikt dan de afgeschermde platformintake; de browser krijgt nooit
platformcredentials. Alleen een geverifieerde winkel- en factuurstatus mag bij
toekomstige live activering een echte factuur opleveren. De huidige demo
bundelt uitsluitend fictieve gegevens en hoort niet in het live artefact.

## Nieuwsbriefdienst per bedrijf — voorbereid, niet aangesloten

- Iedere zaakvoerder kiest zelfstandig Geen dienst, Brevo, Mailchimp, MailerLite of Andere dienst bij Instellingen.
- De keuze is geen verbinding en activeert geen verzending; er worden nergens sleutels opgeslagen of uitschrijvingen overgenomen.
- `docs/pending/bedrijven-newsletter-provider.sql` is een aanvullend script ná de basispilot, uitsluitend voor de aparte bedrijvenbackend. Het weigert de Riory-database en is niet live toegepast.
- Schrijven gebeurt via de owner-gecontroleerde `company_set_newsletter_provider`; planner, uitvoerder en zaakvoerder van een ander bedrijf krijgen geen toegang.
- Getest met twee verzonnen bedrijven: elk kiest een eigen dienst en leest die terug nadat het andere bedrijf een andere dienst koos. De lokale demo gebruikte de echte PGlite-bestanden via browsernetwerkvervanging omdat de devserver ze buiten zijn bestandenlijst aantrof; geen bedrijfsantwoorden of functies nagebootst, geen externe verzoeken.
- De Zinspiratie-proefexport is gecontroleerd, niet geïmporteerd; zie `docs/zinspiratie-proefexport-controle.md` voor de vereiste volledige bestemming.

## Platformbeheer (overkoepelend beheerportaal)

Eén beheer boven alle bedrijven, volledig los van Riory en van de schermen van de bedrijven zelf.

- **Eigen artefact, eigen adres**: `bun run bedrijven:beheer:build` → `dist/bedrijven-beheer`. Het opent alleen op de adressen in
  `VITE_PILOT_ADMIN_ORIGINS`; een adres dat ook in `VITE_PILOT_ORIGINS` staat of van de bestaande app is, wordt geweigerd. Zonder die
  instelling wordt een gesloten artefact gebouwd. Het artefact van de bedrijven bevat geen spoor van het beheer (bouwkeuring).
- **Database**: `docs/pending/bedrijven-platform-admin.sql`, toe te passen ná `bedrijven_pilot.sql` en
  `bedrijven-newsletter-provider.sql`, uitsluitend in de aparte backend (het bestand weigert de Riory-database). Nergens toegepast.
- **Wie is beheerder**: een rij in `platform_admins`, alleen toe te voegen in de databaseconsole van de aparte backend:
  `insert into public.platform_admins (user_id, display_name) values ('<login-id>', 'Naam');`. Niemand kan die tabel via de app lezen
  of schrijven; elke beheerfunctie (`platform_admin_*`) kijkt zelf na of de aanvrager een actieve beheerder is.
- **Wat het beheer kan**: bedrijven zien (naam, status, aantal logins, onderdelen), een leeg bedrijf aanmaken voor een bestaande login,
  toegangen toevoegen op e-mailadres, rol/naam wijzigen of toegang intrekken (nooit de laatste actieve zaakvoerder), een bedrijf
  deactiveren/activeren en onderdelen aan/uit zetten. Elke actie komt in een beheerlogboek.
- **Wat het beheer niet kan**: klanten, werkbonnen, leverbonnen, bestellingen of documenten van een bedrijf lezen; logins of
  wachtwoorden aanmaken (de login moet al bestaan in de aparte backend); iets wissen.
- **Onderdelen**: Planning en werkbonnen, Leverbonnen, Webshopbestellingen, Nieuwsbriefdienst. Opgeslagen als lijst van
  uitgeschakelde onderdelen (`companies.modules_off`, standaard leeg = alles aan). Uitschakelen verbergt de schermen en een
  databasetrigger blokkeert elke wijziging via elke weg; bestaande gegevens blijven staan en komen terug bij inschakelen.
- **Lokaal bekijken**: `bun run bedrijven:beheer:demo` (verzonnen bedrijven in het geheugen, niets wordt bewaard).
- **Nog niet**: abonnementen/facturatie van het platform, logins aanmaken of uitnodigen vanuit het beheer, wachtwoordherstel.
