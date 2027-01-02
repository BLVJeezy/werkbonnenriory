# Maandrooster onderaannemers (gevraagd 2 jan 2027)

- [x] In de draft: maandkalender met effectief gewerkte uren (uren en minuten + decimaal), dag/avond-nacht/weekend/feestdag, in beheer, afdruk, PDF, maandmail en eigen login; getest met verzonnen gegevens en gelijk aan de bestaande telling van alle echte maanden.
- [x] In de draft: uren aanpassen en toevoegen in de maandkalender (reden, gevolgen vooraf, logboek), vergeten te tikken aanvragen en goedkeuren, tien feestdagen en ingevulde vervangingsdagen in de kalenders; getest met verzonnen gegevens, alle echte maandtotalen gelijk gebleven.
- [x] In de draft: weekdaguren van 0u tot 6u zijn bij onderaannemers nachturen aan het bestaande tarief, voor werk vanaf 2 januari 2027; oudere uren en werknemers ongewijzigd.
- [x] In de draft: gewerkte uren op een wettelijke feestdag tellen bij onderaannemers aan het bestaande hogere tarief, één keer en apart zichtbaar, voor werk vanaf 2 januari 2027; een vrije feestdag is 0 uur.
- [x] In de draft: aanvraagdatum bij elke taak in de kalender, op de taak zelf en in het planningsbord voor medewerkers (dat bord is nog niet geactiveerd).
- [ ] Nakijken, aanvaarden en publiceren — wacht op de eigenaar.

# Medewerkers — integrated Tikklok source-only fix (1 Jan 2027)

- [x] Replace the legacy iframe with the existing protected TikklokAdmin; retain the /tikklok-beheer entry point and native management tabs.
- [x] Keep the read-only legacy link only in an explicitly archival admin migration context; preserve export/audit code.
- [x] Desktop (1280×1800) and mobile (390×844): both routes and the Medewerkers menu open native tabs; archive link remains collapsed in Overdracht. Crew, marketing and employee fixtures cannot mount Tikklok administration. No iframe, legacy request, second sign-in or runtime/network errors.
- [x] 15 targeted tests passed; platform build/typecheck log reports build OK. Fixture-only: no accounts or database rows created.
- No database, policy, account, payroll, main-project, acceptance or publishing changes.

# Tikklok-overstap 1 januari 2027 (gevraagd 23 dec 2026) — docs/tikklok-cutover-2027.md

- [x] In de draft: gecontroleerde overname met proefrun, logboek en terugdraai; één-klok-controle; dagrapport met CSV; contractafdruk zonder pop-up; getest met verzonnen gegevens.
- [x] In de draft (24 dec): alleen een gecontroleerde finale export (`tikklok-cutover-export/1`) telt als bewijs; geen ingetypt stilzettijdstip meer; vastleggen en overnemen alleen via de server; private documenten klaarzetten door de beheerder met controle van grootte en vingerafdruk.
- [ ] Stop "alleen lezen" en finale export in de oude tikklok (Time Keeper Pro, draft 8b6f413c) activeren — wacht op de eigenaar.
- [ ] Originele documenten downloaden uit de oude tikklok en hier klaarzetten (docs §3c) — door de beheerder, met de echte export.
- [x] Overgezet op de hoofdversie van 1 jan 2027 (migraties 0267–0270); eindbewijs gebonden aan de exacte stand, bestandsreservatie zonder verwijderen, keuze per veld, één schrijver; getest met verzonnen gegevens op het echte scherm (beheerder en medewerker).
- [ ] Nakijken, aanvaarden en publiceren — wacht op de eigenaar. Let op: daarna weigert Werkbonnen nieuwe registraties tot er overgeschakeld is.
- [x] In de draft (1 jan): foutieve registratie per rij uitsluiten met reden en archief, tijdcorrectie met volledige vorige rij, auteur koppelen aan bevestigde beheerder (migratie 0280); getest met verzonnen gegevens, twee bedrijven.
- [ ] De twee goedgekeurde foutieve lange registraties hier uitsluiten — wacht op aanvaarden, publiceren en een geldige finale export van de bron (wordt daar apart hersteld).
- [ ] Verse export, proefrun, 3 overlappende + 1 open registratie oplossen in de oude tikklok, overnemen, overschakelen — door de beheerder op de dag zelf.

# Mijn werk: alles van de oude tikklok zonder code (gevraagd 1 jan 2027)

- [x] In de draft: gebouwd op de huidige app (50af79b8) en getest met verzonnen gegevens.
- [x] In de draft: ziek melden zonder briefje, vergeten uren aanvragen, berichten bevestigen, dossier en documenten, contract tekenen en loonberekeningen in de eigen login.
- [x] In de draft: menukeuze Medewerkers van de hoofdversie (4765f1fc) overgenomen; attest dat na de loonbetaling binnenkomt is apart zichtbaar bij Loon.
- [ ] Verzonnen testgegevens in de draft opruimen, alleen op exacte kenmerken en per instelling teruggezet — wacht op goedkeuring; de draftdata gaat nooit mee naar de app.
- [ ] Nakijken, aanvaarden en publiceren — wacht op de eigenaar.

# Tikklok volledig uitrollen (gevraagd 15 dec 2026) — docs/time-keeper-integration.md

- [x] Database: weeknotities, feestdagloon, 'Mag in- en uittikken', overschakeling per bedrijf en agendaherinneringen toegepast als 0206, per bedrijf afgeschermd; Riory-scherm en afscherming voor een ander bedrijf nagekeken met een testlogin.
- [ ] Nieuwe export van de oude tikklok (ZIP met tabellen, documenten, handtekeningen) — wacht op de eigenaar; de bestaande gegevens hier lopen tot 6 nov 2026.
- [ ] Gegevens overnemen (proefrun met reconcile.ts, dan schrijven; bron wint voor tikklokvelden, logins/ploegkoppelingen van hier blijven) — wacht op de export.
- [ ] Daarna: Medewerkers toont de ingebouwde tikklok i.p.v. het venster naar de oude, 'Werkbonnen wordt de tikklok', per tikker ja/nee, achtergrondtaken (TIKKLOK_JOBS_ENABLED) aan — wacht op de import.
- [ ] Documenten: alleen gedeelde of alles van zichzelf — vraag staat open (in gebruik: alleen gedeelde).
- [ ] Eigen tikklok voor andere bedrijven — vraag staat open (in gebruik: alleen Riory).
- [ ] Bestaande fiches op wekelijkse overuren (timekeeper_weekly_overtime_switch.sql) en tijdelijke Planning-rol (employee_role_grants.sql): niet toegepast.

# Loonbetalingen — source-only

Done in source (docs/payroll-intake.md): admin page, order-list reader, versions/duplicates, pain.001.001.09 per list, own payslips, mail intake rules (off).

Open, waiting on the owner:
- [ ] Staging: apply payroll_intake.sql and create the private bucket — waits on release approval.
- [ ] First real order lists and payslips reviewed by hand — waits on the owner's files.
- [ ] Worker-number links and the confirmed paying account — waits on the owner.
- [ ] Read-only connection of info@riory.be, then switching the intake on and adding a scheduler — waits on the connection and approval.
- [ ] Confirm with a real BNP statement how the transfers are shown — waits on the first real upload by the owner.

# B4 — klantmailvoetteksten
- [x] Nieuwe klantmails aangesloten op het bedrijfsprofiel; afzenders, logo, naam, btw en oude documenten behouden.
- [x] Alle bestaande referenties exact vergeleken; contactgegevens, bijlagen en het factuurmailadres getest (1736 tests geslaagd).
- [x] Aangemeld mailvoorbeeld gecontroleerd met een tijdelijke testbeheerder (niet het account van de eigenaar): adres, contactgegevens en Riory-logo correct geladen, geen runtimefouten. Geen concept opgeslagen, geen mail verstuurd, geen oude documenten gewijzigd; tijdelijke beheerrechten verwijderd.

# B5 — eindcontrole Riory-ombouw
- [x] Volledige testreeks uitgevoerd: 1736 geslaagd, 14 externe gelijktijdigheidstests overgeslagen; documentreferenties en scheidingscontrole geslaagd.
- [x] Beheer op 843×745 en 1280×1800, ploeg op 390×844, marketing op 1280×1800 gecontroleerd; eigen ploegopdracht zichtbaar, andere opdracht en factuurgegevens afgeschermd, beheerinstellingen voor ploeg geblokkeerd.
- [x] Controleverslag in docs/b5-eindcontrole.md opgeslagen; tijdelijke opdrachten, ploegen en testrechten verwijderd. Geen bestaande instellingen, documenten of rechten gewijzigd.
- [ ] Publicatie — wacht op uitdrukkelijk akkoord van de eigenaar na de controle.

# Bank-pagina — keuze 8
- [x] Bank in het beheermenu met bestaande Ponto- en bankverwerking; dezelfde boekhoudschakelaar en beheer-/eigenaarscontrole.
- [x] Ponto/CODA-keuze en CODA-upload via bestaande import, zonder wijziging van koppelingen of betaalregels.
- [x] 112 gerichte tests geslaagd. Aangemeld als tijdelijke testbeheerder: Ponto zichtbaar, fictieve CODA-upload zichtbaar in de lijst, twee uploads leveren één verrichting op; 390 en 1280 pixels zonder horizontale overloop of runtimefouten. Testboekhouding, verrichting en rechten verwijderd; niets gepubliceerd.

# Andere bedrijven — vraag naar overstap
- [x] Voorwaarden nagekeken en toegelicht: aparte omgeving aansluiten, ontbrekende bedrijfsfuncties en proefimport controleren; nog geen betrouwbare overstapdatum.

# Afgesproken ombouw — resterende uitvoering
- [x] Klanten en Syndici samengebracht met behoud van kaarten, rechten, schakelaars en het oude /syndici-adres; Marketing krijgt geen syndicusbeheer.
- [x] Productexport beperkt tot de gefilterde zichtbare productrijen; Riory heeft voorlopig geen voorraad, dus geen beginvoorraad of automatische voorraadwijziging geactiveerd.
- [x] Facturen: nieuwe klant in het formulier, afzonderlijke verzendkosten en bevestigbare logo-/voettekstopmaak met PDF-voorbeeld en gevalideerde, onopgeslagen AI-voorstellen; oude verzonden documenten behouden.
- [x] Bedrijf: huidige huisstijl/voorwaarden samengebracht en bestaand beheerdersoverzicht onder Logins; ploeglogins en rechten behouden.
- [ ] Nieuwe instelbare mailafzenders nog niet aangesloten — blokkade: afzendercontrole met de bestaande eigenaarsmailbox is niet uitvoerbaar met de tijdelijke testlogin; huidige adressen en koppelingen blijven behouden.
- [x] Dashboard: keuze uit zes bestaande productgroepen; alleen zichtbaarheid verandert, niet periode- of rekenregels.
- [x] Nieuwsbriefdienst per apart bedrijf voorbereid; eigenaar kiest via afgeschermde functie, twee fictieve bedrijven lezen eigen keuzes terug. Aanvullend script docs/pending/bedrijven-newsletter-provider.sql hoort alleen in de aparte backend, is nergens live toegepast. Geen koppeling of verzending; Peppyrus en historische Simpla-uitlezing behouden.
- [ ] Echte bedrijvenomgeving en verhuis — blokkade: geen ingestelde aparte backend/eigen adres; de huidige proefversie heeft geen volledige bestemming voor Zinspiratie-product, leverancier, voorraad en bedrijfsprofiel. Geen gedeeltelijke import of nieuwe tenant in Riory.
- [x] Zinspiratie-export alleen-lezen gecontroleerd: 117 vermeldingen en alle 116 SHA-256-controles correct; 1 klant, 1 product, 1 leverancier, 2 voorraadbewegingen; bron ongewijzigd. Verslag: docs/zinspiratie-proefexport-controle.md.
- [x] Schermcontrole met tijdelijke beheerder en Marketing; fictieve klant en testrechten verwijderd, niets verstuurd, geen factuur of instellingen opgeslagen. Alle 20 documentreferenties gelijk. Lokale bedrijvendemo gestopt.
- [ ] Publicatie — wacht op uitdrukkelijk publicatieakkoord en beoordeling van de reeds eerder klaargezette, afzonderlijke tijdklok-/loonblokken.

# Platformbeheer — overkoepelend beheerportaal
- [x] Eigen artefact op een eigen adres (`bedrijven:beheer:build`), dicht zonder instellingen; het artefact van de bedrijven bevat niets van het beheer.
- [x] Bedrijven, toegangen en onderdelen beheren via afgeschermde databasefuncties; geen inzage in klanten, werkbonnen of documenten; uitschakelen wist niets.
- [x] 22 rechtentests en schermcontrole in de lokale demo (843, 390 en 1280 px) geslaagd; beide artefacten gebouwd en gekeurd.
- [ ] Live zetten — wacht op de aparte backend, een eigen beheeradres en de eerste platformbeheerder (toe te voegen in de databaseconsole van die backend).
- [ ] Logins aanmaken/uitnodigen en abonnementen vanuit het beheer — niet gebouwd; vraagt een serverdeel in de aparte backend.

## Eén app voor alle bedrijven (keuze 9 dec 2026) — details in docs/een-app-ombouw.md
- [x] Fundering: bedrijvenlijst, platformbeheerder, kenmerk per bedrijf op alle gegevens (toegang ongewijzigd)
- [x] Afscherming per bedrijf in de database (9 dec, met ingebouwde voor/na-controle per login)
- [x] Verwijzingen over bedrijven heen geweigerd; rijen wisselen nooit van bedrijf (9 dec)
- [x] Geplande taken, mailverzending, nummering en instellingen per bedrijf (9 dec; Riory telt en werkt ongewijzigd verder)
- [x] Serverfuncties van aangemelde gebruikers (o.a. logins aanmaken) per bedrijf (9 dec)
- [x] Openbare ingangen (koppelingen met gedeelde sleutel, klantportaal, links met token) per bedrijf
- [x] Unieke sleutels, bestandsopslag en databasefuncties per bedrijf; tijdklok, loon, Simpla, Peppol, sms alleen Riory (9 dec)
- [x] Pagina Bedrijven voor de platformbeheerder: aanmaken, openen/sluiten, onderdelen (9 dec; proefbedrijf getest en verwijderd)
- [x] Bedrijfsafscherming gepubliceerd op 10 dec na akkoord; oude globale klantsleutel vervangen door de bestaande bedrijfsgebonden sleutel, zonder klantgegevens te wijzigen.
- [ ] Vaste Riory-teksten (±80 in 48 bestanden) en eigen koppelingen per bedrijf (sms, Peppol, WhatsApp)
- [x] Zinspiratie-proefexport overgezet op 10 dec: eigen klant, product, leverancier, bedrijfsgegevens en bronnummering; volledige bronkopie inclusief logo en twee voorraadmutaties (saldo 75) bewaard. Bedrijf open voor globaal beheer, zonder bedrijfslogins of koppelingen; facturen/offertes uit wegens nog niet aangesloten btw-vrijstelling. Herhaalde import, eigen schermen en weigering van Riory-inzage/globaal portaal voor bedrijfslogin gecontroleerd; testtoegang verwijderd.

- [ ] Globale beheerlogin: eigenaar maakt hem aan in het beheerportaal en trekt daarna de portaaltoegang van info@riory.be in.

## Zinspiratie afwerken (10 dec 2026)
- [x] Kleineondernemersregeling per bedrijf (nooit Riory): knop bij Factuurinstellingen, taken 0%, document met btw geweigerd, wettelijke vermelding op factuur/offerte/elektronische factuur. Voor Zinspiratie aangezet in afwachting van het antwoord van de eigenaar.
- [x] Eigen logo op alle documenten; logo van Zinspiratie uit de export in gebruik; upload bij Instellingen → Bedrijf.
- [x] Voorraad per product (tellingen, aankoop, verkoop, correctie); 75 kalenders van Zinspiratie overgenomen; voor Riory uit.
- [x] Facturen en Offertes vrijgegeven voor Zinspiratie; logins van een bedrijf bekijken en beheerder toevoegen in het Beheerportaal.
- [ ] Beheerder voor Zinspiratie aanmaken — eigenaar doet dit zelf in het Beheerportaal (eigen wachtwoord).
- [ ] Facturen/offertes mailen vanuit de app voor Zinspiratie — wacht op het antwoord welke mailbox Zinspiratie gebruikt; nu pdf downloaden.
- [ ] Voorraad automatisch bij verkoop/aankoop, kleuren en uitgebreide factuuropmaak uit de bron, en de naam "Riory Werkbonnen" in menu en vaste teksten bij andere bedrijven — niet gebouwd.

## Eigen mailbox Zinspiratie (10 dec 2026)
- [x] Facturen, creditnota's en offertes van een ander bedrijf vertrekken uit de eigen Microsoft 365-mailbox (bedrijfsmailadres), gecontroleerd per bedrijf. Koppelen doet een beheerder van dat bedrijf zelf; echte verzending niet getest (vraagt de mailbox van Zinspiratie).

## Medewerkersportaal activeren (10 dec 2026)
- [x] Medewerkersportaal geactiveerd (basisblok, aangepast aan de afscherming per bedrijf): Mijn werk, Mijn uren, Mijn documenten; een medewerker met één goedgekeurde ploeg staat er meteen in. Getest met een tijdelijke proefmedewerker via de API (verwijderd, werkbonteller teruggezet); niet in beeld en niet met een echte medewerkerlogin.
- [ ] Nog niet toegepast: tikken met eigen login ('Mag in- en uittikken'), tijdelijke Planning-rol, agendameldingen, loonblokken — wachten op uitdrukkelijke vraag van de eigenaar.

## Peppol-test per bedrijf en Onderdelen naar het Beheerportaal (10 dec 2026)
- [x] Eigen Peppol-testkoppeling per bedrijf (eigen Peppyrus-testsleutel, alleen testomgeving, veilige testontvangst zonder aankopen/boekhouding); echte testverzending niet uitgevoerd (vraagt de testsleutel van het bedrijf).
- [x] Koppeling aanvaardt ook de sleutel van de echte Peppyrus-omgeving (omgeving wordt bij het koppelen herkend en bewaard); proeffactuur naar het eigen adres in die omgeving.
- [x] Gewone facturen en creditnota’s van een ander bedrijf vertrekken via zijn eigen Peppol-koppeling (echte omgeving); aankoopfacturen komen elke vijf minuten en via de knop binnen bij de eigen aankopen. Niet met een echte sleutel getest.
- [x] Melding eigenaar "Peppyrus zou toch in orde moeten zijn": koppeling van Riory nagekeken (live, antwoordt, vandaag nog ontvangen); niets gewijzigd.
- [x] Onderdelen aan/uit alleen nog in het Beheerportaal; tab uit Instellingen verwijderd, eerdere eigen keuze van Zinspiratie (Syndici uit) overgenomen in het portaal.

## Eigen algemene voorwaarden per bedrijf (10 dec 2026)
- [x] Uploadvak (PDF) bij Instellingen → Bedrijf en Factuurinstellingen voor andere bedrijven dan Riory; pagina's komen achteraan op hun documenten. Riory houdt zijn vaste voorwaarden.

## Eigen mailbox en identiteit (10 dec 2026)
- [x] Mailboxknoppen tonen uitsluitend het verwachte eigen adres, zonder Riory-terugval bij laden of fouten.
- [x] Menu, instellingen en handleiding gebruiken de eigen bedrijfsnaam, het eigen logo en de eigen contactgegevens.
- [x] Afspraak- en werkbonkoppeling controleren de eigen mailbox; Riory houdt zijn huidige adressen.
- [x] Gerichte tests en aangemelde schermcontrole.
- [x] Instellingen: één tabblad Mailboxen met koppelingen voor facturatie, afspraken en algemene klantmail; Riory-only extra mailbox uitsluitend bij Riory.

Controle: 52 gerichte tests geslaagd; Instellingen → Mailboxen en handleiding aangemeld bekeken met tijdelijke testbeheerder bij Zinspiratie (843×745, 390×844) en Riory (1280×1800). Eigen adressen en logo zichtbaar, geen horizontale overloop of schermfouten. Testrollen verwijderd; geen mailbox gekoppeld, geen mail verstuurd, niets gepubliceerd. De volledige app bevat nog oudere vaste Riory-teksten buiten de aangepaste schermen (eerder open werkpunt).

## Huisstijl per bedrijf (10 dec 2026)
- [x] Factuur en creditnota van Zinspiratie volgens de aangeleverde layout; offerte, werkbon, contract, prijslijst, herinnering en klantmails in dezelfde stijl. Riory ongewijzigd.
- [ ] Wacht op de eigenaar: bevoegde ondernemingsrechtbank (RPR-regel) en of de leveringsdatum op de factuur moet.
- [ ] Niet gedaan: klantpagina's op het web (offerte/werkbon ondertekenen, document openen) en een scherm om de huisstijl zelf aan te passen.

## Mailadressen per bedrijf invullen (10 dec 2026)
- [x] Instellingen → Mailboxen: elk ander bedrijf dan Riory vult per onderdeel (facturatie, afspraken, algemeen) zijn eigen adres in en koppelt daarna; leeg = bedrijfsmailadres. Riory houdt zijn vaste adressen. In het scherm nagekeken met een tijdelijke testbeheerder (vakken, weigering Riory-adres); een echt adres bewaren en koppelen niet uitgevoerd.
- [ ] info@bijzinspiratie.be koppelen bij Zinspiratie — wacht op de eigenaar: de app herkent Zinspiratie en het adres correct, maar de Microsoft-appregistratie is beperkt tot de Riory-tenant. Zet in Microsoft Entra 'Accounts in any organizational directory' aan en wijzig bij de Microsoft Outlook App User Connector de Directory (tenant) ID van de Riory-GUID naar `common`; geen appaanpassing of bestaande mailboxwijziging nodig.

## Versturen naar boekhouder zonder Boekhouding
- [x] Documentpakket losgemaakt van boekhoudcontrole en Excel; eigen mailbox voor alle verzendwegen.
- [x] Gerichte verzendtests en schermcontrole: knop beschikbaar zonder Boekhouding (nagebootst antwoord); geen echte mail verstuurd.

## Rondbrenglijst naar ander bedrijf
- [x] Kopieerknop met bedrijf- en medewerkerkeuze, alleen globale beheerder.
- [x] Tests voor toegang, adreskopie en terugzetten van afleverstatus; schermcontrole met nagebootste bedrijven, geen echte kopie gemaakt.

## Rondbrenglijst aan bedrijfsbeheerder
- [x] Beheerder kiesbaar bij maken, hertoewijzen en kopiëren; geen loonmedewerker aanmaken.
- [x] 21 tests geslaagd; echte Zinspiratie-beheerder gekozen in het formulier, niets gekopieerd of hertoegewezen.

## Ploeglogin herstellen (18 dec 2026)
- [x] M&M agro: account bevestigd, niet geblokkeerd en loginnaam correct; eigenaar bevestigt melding ‘Verkeerd wachtwoord’. Nieuwe wachtwoordbediening beschikbaar; geen echt wachtwoord gewijzigd.
- [x] Instellingen → Ploegen: bestaande login tonen en nieuw wachtwoord instellen, met bedrijfs- en rolcontrole; bestaande taken en rechten blijven behouden.
- [x] 20 gerichte tests en aangemelde schermcontrole met tijdelijke testbeheerder; geen echt ploegwachtwoord gewijzigd. Gedeelde cache van ploegkeuzes gecorrigeerd zodat bestaande logins niet als ontbrekend verschijnen.

## Personen en ploegen per mail uitnodigen
- [x] Mailuitnodigingen voor medewerkers en interne ploegen vanuit de eigen bedrijfsmailbox, met bestaande persoonlijke wachtwoordlink.
- [x] 43 gerichte tests groen, inclusief formulieren, bedrijfsmailboxcontrole en rollen; beide accountuitnodigingspagina’s in de browser gecontroleerd. Geen echte mail verstuurd; aflevering in een inbox niet getest.
- [x] Ook beheerders en losse marketinggebruikers kunnen per mail uitgenodigd worden; beheerderlink uitsluitend naar het geregistreerde adres, marketing behoudt beperkte rechten.

## Documentkeuze en bestelbonnen per bedrijf
- [x] Beheerportaal: alleen bestelbonnen, alleen werkbonnen of beide; bestaande bedrijven blijven op werkbonnen.
- [x] Aparte bestelbon met klant, producten, status, PDF en eigen nummering, zonder interventie.
- [x] 17 tests voor berekeningen, nummering, PDF en bedrijfsafscherming; aangemelde schermcontrole op desktop en mobiel. Geen echte bestelbon opgeslagen of bedrijfskeuze veranderd. De PDF-download is niet in de browser uitgevoerd.
- [x] Knop Factuur maken zet een bestelbon om naar één onbetaalde conceptfactuur; klant, prijzen, btw en opmerking blijven. 23 gerichte tests en aangemelde schermcontrole met fictieve gegevens op desktop/mobiel geslaagd; geen echte factuur aangemaakt.

# Automatische klantcommunicatie — in draft, staat uit (docs/customer-communication-sync.md)
- [x] Tijdlijn per pagina, vertrouwde contactkoppelingen met geldigheid, opnameverwijzing alleen via de server, ontdubbelen, geplande controle `communicatie-sync` (inert), rechten uitdrukkelijk afgesloten.
- [ ] Telavox: geblokkeerd tot Telavox een gedocumenteerde manier biedt om te bewijzen bij welke lijn de sleutel hoort — wacht op Telavox/de eigenaar.
- [ ] Ingebruikname (mailboxen nakijken, beleid, adressen bevestigen, controleren, aanzetten) — wacht op accepteren, publiceren en de eigenaar.
- [ ] Echte Outlook-controle is nooit uitgevoerd — kan pas na ingebruikname.

## Dashboardproducten per bedrijf
- [x] Eigen productlijst gebruiken voor omzetkaarten en topproducten; alleen Riory leest historische Simpla-omzet. Verouderde Riory-keuzes verbergen geen bedrijfsproducten meer.
- [x] 36 gerichte tests geslaagd; omzetkaarten en topproducten in de browser gecontroleerd voor twee fictieve bedrijven met eigen producten en expliciete bedrijfsfilters. Geen echte facturen of instellingen gewijzigd.

## Factuurreferentie apart
- [x] Referentie in een afzonderlijk blok op standaardfacturen en facturen met eigen huisstijl.
- [x] Beide PDF-stijlen met een lange referentie visueel gecontroleerd: leesbaar, geen overlap; 29 gerichte controles geslaagd. Bestaande verzonden exemplaren niet gewijzigd.

## Aangemeld blijven na telefoongesprek
- [x] Herhaalde aanmeldmelding voor hetzelfde account niet als nieuwe login behandelen; tijdelijke controlefouten vervangen de rol of ploeg niet.
- [x] Mislukte kalendervernieuwing behoudt bestaande taken en toont een herhaalbare melding in plaats van een lege lijst.
- [x] Zeven gerichte tests en mobiele browsercontrole met fictieve beheerder-, ploeg- en medewerkerlogin geslaagd: rol/taken blijven behouden tijdens leesfout, Opnieuw proberen herstelt. Echt iPhone-gesprek niet vanuit de sandbox te controleren.

## Traag Dashboard (23 dec 2026)
- [x] Productomzet één keer per gegevenswijziging berekenen (was per productkaart, tot 45 s vastlopen op telefoon).
- [ ] Na publicatie op werkbonnen.riory.be nameten of het Dashboard vlot opent (wacht op publiceren door eigenaar).

## Ponto-betalingen aansluiten op Boekhouding
- [x] Negen exact herkende aankoopbetalingen zonder boekhoudkoppeling hersteld (€6.084,11); elke verrichting heeft één gebalanceerde bankboeking en één bestaande betaling.
- [x] Automatisch aansluiten bij bankimport of na opslaan van de aankoopbetaling; bedrijf, eigenaar, bedragen, bestaande boekingen en verdelingen bewaakt. Handmatige koppelingen krijgen geen tussentijdse tweede boeking.
- [x] 34 gerichte tests en live balans-/dubbeltelling geslaagd; nul resterende exact herkende aankopen zonder boekhoudkoppeling. Verkoop, SEPA, beide Ponto-paden, Bank/Boekhouding, handmatig koppelen, verdelen en ongedaan maken gelezen.
- [ ] Herstelde betalingen in het bankscherm van de eigenaar bekijken — blokkade: beschikbare globale aanmelding heeft geen toegankelijke eigen boekhouding; geen rechten gewijzigd.

## Incassofacturen (23 dec 2026)
- [x] Reeds voldaan bedrag uit de Peppol-factuur lezen; bij goedkeuren automatisch afletteren voor leveranciers met vinkje Incassobureau; alleen het restbedrag (bv. btw) blijft open voor SEPA en bankherkenning. Klaar Incasso /202612/3174 bijgewerkt.
- [x] Incassokosten automatisch tegenboeken na bevestigd boeken; ingehouden btw op de wachtrekening, nooit een verkoopfactuur raden.
- [x] EuroCollect: bevestigde netto-kostenregel actief; alleen €76,57 btw open op factuur 26700734.
- [x] Incassokosten automatisch tegenboeken na goedkeuring/boeken; oorspronkelijke aankoop, btw en dubbele boekingen bewaakt; EuroCollect alleen btw open.
- [ ] Ingehouden btw aan de juiste verkoopfactuur koppelen — wacht op een expliciete afrekening met die referentie; nooit een verkoopfactuur raden.

## Historische herfacturatie
- [x] Creditnota: oorspronkelijke factuur expliciet koppelen; neutrale PDF/UBL/mail in beide stijlen.
- [x] Beveiligde herallocatie van één bestaande ontvangst, geen nieuwe bankpost, pre-send saldi en Finance-synchronisatie.
- [x] Adminscherm met gerichte gepagineerde zoekacties en volledige bevestiging.
- [x] Geboekte ontvangst zonder factuurkoppeling (oude factuur open): zelfde weg met uitdrukkelijke bevestiging en vastgelegd bewijs; oude factuur gesloten door de creditnota, geen nieuwe bankpost.
- [x] Hernummerd na main 0234/0235 (incasso): historische migraties zijn nu 0236–0241; incassowijzigingen van main ongewijzigd behouden.
- [x] 107 gerichte tests groen: synthetische integratiecasus 279,82 / 338,59 / 296,61 / 647,02, herhaling en veiligheidscontroles; PDF/UBL/reminders. Nieuw scherm op 1280/390 px met synthetische transportfixture gecontroleerd; geen echte aflettering/verzending, geen volledige aangemelde Banknavigatie of gelijktijdigheid op PostgreSQL getest.

## Prestatiedatum en jaargrens (31 dec 2026)
- [x] Prestatiedatum per werkbon los van de factuurdatum, in formulier, PDF, UBL en jaargrensoverzicht met CSV.
- [x] Jaargrens per werkelijke dag, eerste klantuitreiking met bewijs en jaarreeks alleen na eigen keuze.
- [x] Status verzonden met alleen boekhoudkopie nakijkbaar; contractcron en bedrijfswissel gecontroleerd.
- [ ] Yordi: jaarreeks 2027 aanzetten of laten doorlopen; akkoord voor overname en publicatie.
- [ ] Eindcontrole en uitdrukkelijke goedkeuring door de eigenaar vóór overname en publicatie.

# Bancontact/CCV veilig afletteren (voorstel, niet gepubliceerd)
- [x] Hard bewijs boven bedrag, kaart via terminaldag en werkbon, bestaand verschil hergebruiken, betwist bedrag ongeboekt houden, gekozen Ponto-ontvangsten klaarzetten.
- [x] Uurlijkse Ponto-controle: verwijzing over alle facturen van het eigen bedrijf, volledig gelezen, en nooit een klaargezette, betwiste of losgekoppelde ontvangst.
- [ ] Yordi: beslissen over het betwiste deel van €233,20 bij Bart; tot dan niets boeken.
- [ ] Na publicatie door de eigenaar zelf te bevestigen op Bank: de open kaartontvangsten; er is geen echte boeking aangepast.
