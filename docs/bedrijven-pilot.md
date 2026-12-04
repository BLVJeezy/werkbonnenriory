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

Bewust **niet** aanwezig, ook niet als lege knop: facturen, personeel/HR, documenten, Ponto, Peppol, Stripe, mail- of sms-automatisering,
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
- `src/test/{bedrijven-db.ts,bedrijven-pilot.test.ts,bedrijven-concurrency.test.ts,bedrijven-browser.fixture.tsx}`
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
- Browser (390×844 en 1280×1800), de echte schermen op een losse testpagina tegen de database in het geheugen, alle externe verzoeken
  geblokkeerd: fout wachtwoord; login zonder bedrijf; zaakvoerder maakt activiteit, klant en werkbon; adres van het andere bedrijf geeft
  "Geen toegang"; uitvoerder ziet alleen eigen werk zonder tarief en werkt af; planner ziet de bon vergrendeld; tweede bedrijf met eigen
  nummering en eigen team; lid van twee bedrijven wisselt.
- De **echte** route in deze omgeving (`http://localhost:8080/bedrijven`): dicht, geen aanmeldscherm, geen enkel backendverzoek.

## Niet getest

- Een echte aparte backend: het databasebestand draaide op PGlite en lokale PostgreSQL 17, niet op een beheerd project. De echte
  verbinding (`client.ts`, ± 40 regels: lezen per tabel en functies aanroepen) en echt aanmelden zijn dus niet uitgevoerd; de testpagina
  vervangt alleen die verbinding, niet de rechten.
- Een aparte uitrol op een eigen adres, twee sessies naast elkaar in één browser op twee adressen.
- Sessieverloop, wachtwoord wijzigen of herstellen (bestaat niet in de pilot).

## Aparte staging — exacte stappen (nog niet uitgevoerd)

1. Maak een **nieuw, leeg** backendproject aan dat niets met het bestaande deelt. Zet in de loginsinstellingen registratie uit en
   e-mailbevestiging aan; geen sociale login.
2. Voer `drizzle/pending/bedrijven_pilot.sql` uit in de databaseconsole van dat project. Op de bestaande database stopt het vanzelf.
3. Maak twee à drie verzonnen logins aan in het loginbeheer van dat project (bv. `zaakvoerder@voorbeeld.test`).
4. Koppel ze in de databaseconsole:
   `select public.platform_create_company('Voorbeeld bv', null, '<login-id zaakvoerder>', 'Naam');`
   `select public.platform_add_member('<bedrijf-id>', '<login-id>', 'planner' | 'technician', 'Naam');`
5. Rol dezelfde broncode uit op een **eigen adres** (niet het adres van de bestaande app) met
   `VITE_PILOT_SUPABASE_URL`, `VITE_PILOT_SUPABASE_PUBLISHABLE_KEY` (alleen de publieke sleutel) en `VITE_PILOT_ORIGINS=https://<dat adres>`.
6. Open `https://<dat adres>/bedrijven`, loop de browserdoorloop van hierboven na met twee bedrijven.

## Nog nodig vóór een proef met echte bedrijven

1. **Eigen uitrol zonder de bestaande app erin.** De gedeelde buitenlaag (`src/routes/__root.tsx`, bewust niet aangeraakt) laadt de
   verbinding van de bestaande app en zet haar titel en pictogram in de broncode van elke pagina. De pilot overschrijft titel en
   pictogram in de browser en doet zelf geen enkel verzoek naar de bestaande backend, maar een buitenstaander kan de bestaande naam nog
   in de paginabron en de andere adressen (`/auth`, …) in dezelfde uitrol vinden. Voor echte bedrijven: een buitenlaag met neutrale
   naam en zonder bestaande verbinding, en de bestaande adressen niet meeleveren.
2. Uitnodigen en wachtwoord kiezen door de zaakvoerder zelf (nu via de platformbeheerder), wachtwoordherstel, tweestapsverificatie.
3. Per bedrijf: gegevens exporteren, verwijderen op verzoek, back-up en herstel, bewaartermijnen, verwerkersovereenkomst, inzage in het logboek.
4. Verwijderen/archiveren van klanten en werkbonnen, heropenen van een afgewerkte bon, foto's en handtekening.
5. Toekomstige koppelingen, elk afzonderlijk en per bedrijf in te schakelen met eigen sleutels: facturatie, Peppol, bankkoppeling,
   online betalen, mail/sms, personeel en documenten. Geen ervan bestaat in de pilot.
6. Abonnement en facturatie van het platform zelf, voorwaarden, ondersteuning.
