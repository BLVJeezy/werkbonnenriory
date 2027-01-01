# Tikklok: gecontroleerde overstap op 1 januari 2027 (Europe/Brussels)

Gevraagd door Yordi op 23/12/2026: "zet alles van de tikklok over op deze app. werknemers mogen vanuit de werkbonnen app in en uittikken. de berekeningen gebeuren vanaf dan hier. neem ingebruikname op 1 jan".

Stand: **gebouwd en getest in een afgeschermde draft met uitsluitend verzonnen gegevens**. Er is niets gepubliceerd, niets geactiveerd, geen echte HR-gegevens gelezen of geschreven en de oude tikklok is niet aangeraakt. `clock_writer` blijft `standalone` tot de beheerder zelf overschakelt.

Stand 24/12/2026 (tweede ronde): de overname aanvaardt als **eindbewijs** alleen nog een gecontroleerde export in het formaat `tikklok-cutover-export/1` van de bron (Time Keeper Pro, draft-commit `8b6f413cf8052b6a97c489cd00fae08dab3629a6`). Een ingetypt stilzettijdstip bestaat niet meer. Private documenten kunnen door de beheerder klaargezet worden. Zie §3b, §3c en §8.

## 0. Stand 1 januari 2027 (gaat voor op de tekst hieronder)

Overgezet vanuit concept #20 (`dae4fe1c`) op hoofdversie `d80aa3af`, met migraties **0267–0270**. Nog steeds alleen getest met verzonnen gegevens; de oude tikklok blijft de klok tot de eigenaar zelf overschakelt.

- **Gebonden eindbewijs.** Een proefrun legt een vingerafdruk vast van alle 22 onderdelen, elk bestand in de eigen private opslag (object, versie, grootte, eTag) en het aantal schrijvende stappen. Elke latere HR-wijziging, overname, aanpassing, terugdraai of bestandswijziging maakt het bewijs ongeldig, ook als de gegevens daarna weer gelijk zijn. Verandert er iets tijdens de proefrun zelf, dan wordt ze niet vastgelegd.
- **Overschakelen** gaat alleen via `tk_cutover_activate` (server): de server rekent elk document opnieuw na; daarna controleert één transactie, met alle onderdelen vergrendeld, stand, laatste bewijs, bestanden, leeftijd van de export (12 uur, op dát moment), proefrun (6 uur), open/overlappend/van een ander bedrijf en klokrechten. `tk_set_clock_writer('integrated')` weigert altijd; terug naar `standalone` kan altijd en vraagt daarna een nieuw bewijs.
- **Eén schrijver.** Zolang de oude tikklok de klok is, weigert de databank hier elke nieuwe, gewijzigde of verwijderde registratie, ook via PIN, handmatige invoer en goedgekeurde correctie. Alleen een openstaande registratie afsluiten en de overname zelf kunnen.
- **Verschillen per veld.** Bestaat een rij op beide plaatsen, dan kiest de beheerder per veld en bevestigt hij de rij. Alleen gekozen velden worden aangepast (`tk_import_reconcile`), met beginstand in het logboek en exacte terugdraai. Nooit: sleutels, login, ploeg, pincode, bestandspad, ondertekende contracttekst, betaalde loonberekening. Een keuze geldt alleen voor exact de inhoud die getoond werd; hetzelfde geldt voor rijen die alleen hier bestaan.
- **71 registraties alleen in de bron** (67 + 3 overlappend + 1 open): alle 71 worden getoond met hun oorspronkelijke UTC-tijden en één keer uitdrukkelijk bevestigd. Overlappende en open registraties zijn hier met geen enkele keuze over te nemen: verbeter ze in de oude tikklok, maak een nieuwe export, en ze komen mee met hetzelfde nummer.
- **Bestanden.** Eerst reserveren, dan opladen zonder overschrijven, en pas na de eigen geslaagde upload vastleggen met het objectnummer dat de opslag teruggaf. Een mislukte, verloren of onduidelijke upload is nooit van ons. **Verwijderen bestaat niet meer**: een pad kan tussen controle en verwijderen van eigenaar wisselen. Klaargezette bestanden blijven privaat staan.

- **Foutieve registratie die alleen hier staat uitsluiten (migratie 0280).** Per rij: aankruisen, reden geven, proefrun, daarna "REGISTRATIES UITSLUITEN" typen. `tk_import_exclude` aanvaardt alleen exact de rijen uit de laatste proefrun met een geldig eindbewijs, op de ongewijzigde stand, met de SHA-256 van de volledige rij; nooit een bronrij, een open registratie, een rij met een gekoppeld correctieverzoek, een ander bedrijf of na de overschakeling. De volledige originele rij, reden, beheerder, bron- en doelvingerafdruk en de al betaalde maanden blijven in het onveranderlijke logboek; terugdraaien zet ze exact terug. Andere rijen die alleen hier staan vragen nog steeds alleen een bevestiging dat ze blijven. Loonberekeningen worden niet aangeraakt. Maximum 20 rijen per keer; uitsluiten gaat vóór elke andere stap.
- **Tijdcorrectie uit de bron.** Vraagt sinds migratie 0281 hetzelfde als uitsluiten, in de server én in de databank: geldig eindbewijs van de stilgezette en bevestigde bron, export hoogstens 12 uur en proefrun hoogstens 6 uur oud op het moment van uitvoeren, en exact de rij (SHA-256 van de volledige huidige rij), waarden, bron en stand uit die proefrun. Een voorlopige export in hetzelfde formaat wordt geweigerd. Begin en einde gaan samen; het logboek bewaart de volledige vorige rij, de gekozen waarden en de gekoppelde verzoeken. Het nummer blijft, dus een gekoppeld verzoek blijft gekoppeld.
- **Aansluitende registratie naast een tijdcorrectie (migratie 0282).** Het plan zoekt overlap op de uren ná de goedgekeurde correcties; verschillen, aantallen en rijvingerafdrukken blijven die van de echte huidige rij. Zo kan één eindbewijs tot op de minuut kloppen vóór er iets gewijzigd is. De volgorde ligt vast in scherm, server én databank, telkens met een nieuwe proefrun ertussen: **1. uitsluiten, 2. uren corrigeren, 3. registraties toevoegen, 4. wat ernaar verwijst** (bv. een goedgekeurd correctieverzoek). Codes: `TKI_FIRST_EXCLUDE`, `TKI_FIRST_CORRECT`, `TKI_FIRST_PARENT`. De gewone overlapcontrole blijft daarnaast bestaan. Een bronrij zonder verklaring in het plan blokkeert voortaan alles.
- **Auteurs.** Leeg, mijn login, of een andere beheerder van dit bedrijf met een bevestigd adres, na de uitdrukkelijke bevestiging dat de oude login hetzelfde e-mailadres heeft. De export bevat geen e-mailadressen, dus die gelijkheid is een verklaring van de beheerder, geen bewijs. Het oude nummer blijft per rij in de proefrun (`authorRows`), waarnaar elke schrijvende stap verwijst (`of_run`).
- **Betaald loon** wordt herkend aan `paid_at`; `status` is het statuut van de medewerker. Niets in de overdracht herrekent loon. Ook "Bereken maand" slaat betaalde lonen over en de databank weigert gewijzigde bedragen (`TK_PAYROLL_PAID`) tot de betaling uitdrukkelijk ongedaan gemaakt is.
- **Ontbrekende registraties aanvullen** (`tk_import_apply`) kan nog steeds met een voorlopige export: dat voegt alleen toe, wijzigt niets, en is terug te draaien. Het is nooit een bewijs om over te schakelen.

Nog te beslissen of na te kijken vóór het echte moment: overlapt een registratie die alleen hier staat met een bronregistratie, dan kan de eigenaar de registratie die alleen hier staat uitsluiten als ze foutief is; een bronregistratie verbetert hij in de bron; de pagina Medewerkers toont nog de oude tikklok in een venster; de export is niet ondertekend.

Bron: Time Keeper Pro `851c4c13edc99d0006993a4af84fb5491cbfcf14` (codepariteit eerder vastgesteld op `59da15ae`; verschil sindsdien: contractafdruk, een preview-aanmeldopslag en AGENTS). Overgenomen: alleen de contractafdruk. **Niet** overgenomen: `previewAuthStorage`.

## 1. Wat er nieuw is

| Onderdeel | Bestanden |
| --- | --- |
| Strenge overnameplanner (zuiver rekenwerk) | `src/lib/tikklok/cutover-plan.ts` (+ test), steunt op `reconcile.ts` |
| Importlogboek, overname per onderdeel, terugdraai, controle vóór overschakeling | migratie `0267_tikklok_cutover_import_audit_and_gate.sql` |
| Eindbewijs uit de gecontroleerde export, alleen-server vastleggen/overnemen, logboek van klaargezette bestanden | migratie `0268_tikklok_cutover_final_proof_and_file_staging.sql` |
| Verplichte velden en vaste standaardwaarden van de tikkloktabellen (alleen structuur) | migratie `0269_tikklok_cutover_target_columns.sql` |
| Gebonden bewijs, overschakelen, één schrijver, aanpassing per veld, bestandsreservatie | migratie `0270_tikklok_cutover_bound_proof_and_review.sql`; `reviewDigests`/`acceptedDecisions` in `cutover-plan.ts`, `activateCutover`/`reconcileCategory` in `cutover.server.ts` |
| Exportcontrole (zuiver rekenwerk) | `verifyCutoverExport`, `parseCutoverExport`, `exportProof` in `cutover-plan.ts` (+ `cutover-export.test.ts`) |
| Private bestanden klaarzetten | `stageDocument` in `cutover.server.ts` (+ `cutover.server.test.ts`) |
| Serverfuncties (beheerder + eerste bedrijf) | `cutover.server.ts`, `cutover.functions.ts` |
| Scherm | Tikklokbeheer → **Overdracht** (`cutover-panel.tsx`) |
| Dagrapport, weekbasis, CSV met registratienummers | `day-report.ts` (+ test), Tikklokbeheer → Rapporten → **Dagrapport** |
| Contract afdrukken zonder pop-up | `contract-print.ts` (+ test), `contracts-panel.tsx` |

**Migraties.** `0267`–`0270` horen samen en moeten in deze volgorde blijven (oorspronkelijk `0242`–`0244` in concept #20; die inhoud is ongewijzigd overgenomen). Ze delen geen object met bank, finance of facturatie. Ze vervangen wél `tk_set_clock_writer` en `tk_set_hr_updated_at`, en zetten een bewaking op `tk_time_entries`.

## 2. Pariteitsmatrix per brontabel

Sleutel = waarop een rij herkend wordt. Niets wordt ongevraagd overschreven: een bestaande rij die afwijkt blijft staan tot de beheerder per veld gekozen heeft (§0).

| Brontabel | Sleutel | Overname | Bijzonder |
| --- | --- | --- | --- |
| employees | id | **nooit toevoegen**; alleen vergelijken op exact hetzelfde nummer | pincode wordt niet gelezen; login en actieve ploeg zijn van Werkbonnen; onbekende medewerker = blokkerend |
| time_entries | id | ontbrekende, gesloten, niet-overlappende | open → tegengehouden; elk lid van een overlappend paar → tegengehouden; nummer en tijdstippen ongewijzigd |
| time_entry_requests | id | ja | verwijst het naar een tegengehouden registratie → blijft mee achter |
| employee_hours_history | id | ja | auteur vraagt een keuze |
| employee_absences | id | ja | |
| leave_requests | id | ja | beoordelaar vraagt een keuze; hangt aan afwezigheid |
| overtime_adjustments | id | ja | bestaande boekingen hier blijven; hangt aan verlofaanvraag |
| overtime_week_notes | medewerker + week | ja | bestaat alleen in de bron vanaf `59da15ae` |
| employee_profiles | medewerker | ja | afwijkend → nakijken |
| payroll_profiles | medewerker | ja | |
| payroll_runs | id | ja | zelfde medewerker + maand bestaat al → tegengehouden (geen dubbele loonrun, geen dubbele betaling) |
| payroll_settings, company_settings, calendar_settings | één rij | alleen vergelijken | bestemming blijft; een verschil vraagt "bestemming behouden". Precies één rij per export: twee rijen (twee bedrijven) blokkeren en worden nooit samengevoegd. Ontbreekt de rij hier, dan blokkeert dat: eerst hier invullen |
| employment_contracts | id | ja | handtekeningen blijven ongewijzigd in de rij; `employee_signed_device` (een toestelkenmerk) zit niet in de export, wordt nooit vergeleken of overgenomen, en blijft hier staan waar het al stond; een export die het wél bevat wordt geweigerd; auteur vraagt een keuze |
| employee_documents | id | alleen met bestand | bestand moet in de private opslag staan én de vingerafdruk (SHA-256) moet kloppen met de export; ontbrekend/afwijkend/zonder vingerafdruk → tegengehouden |
| document- en contractdeling | — | niet in de bron | bestaat alleen in Werkbonnen en blijft |
| employee_messages, message_reads | id / medewerker + bericht | ja | |
| calendar_events, notification_reads | id / samengesteld | ja | herinneringen staan alleen in Werkbonnen |
| employee_incidents, employee_notes | id | ja | |
| approved_devices | — | **nooit** | toestellen opnieuw goedkeuren |
| birthday_email_jobs, monthly_report_jobs | — | **nooit** | zou mails dubbel versturen |
| user_roles, wachtwoorden, pincodes, tokens, uitnodigingen | — | **nooit** | bestaande logins en rollen blijven |

Schrijfvolgorde: zoals `CUTOVER_CATEGORY_ORDER` (ouders eerst). Elk onderdeel is één transactie.

## 3. Hoe de overname werkt

1. **Proefrun** (schrijft alleen het rapport): export inlezen, bestemming lezen binnen het eigen bedrijf, bestanden controleren, plan maken. Het rapport bevat alleen nummers, aantallen en minuten per medewerker; geen namen, teksten, lonen, pincodes of handtekeningen. Bron- en planvingerafdruk (SHA-256) leggen exact vast welke rijen erbij komen.
2. **Overnemen per onderdeel**: de server berekent het plan opnieuw; wijkt de vingerafdruk af van de proefrun, dan gebeurt er niets. `tk_import_apply` controleert opnieuw: beheerder, eerste bedrijf, proefrun zonder blokkering, geen open/overlappende registratie, geen dubbele loonmaand, bestand aanwezig, aantal geschreven = aantal gepland. Opnieuw klikken schrijft niets dubbel.
3. **Terugdraaien**: `tk_import_rollback` met de letterlijke bevestiging, alleen de laatste overname eerst, en alleen als elke overgenomen rij nog exact is zoals ze geschreven werd. Anders gebeurt er niets.
4. **Logboek**: `tk_import_runs` / `tk_import_run_rows`, niet te wijzigen of te wissen, alleen via functies leesbaar door de beheerder.

Aanvangstest (verzonnen kopie van de telling van 23/12): 242 in de bron, 177 hier, 65 alleen in de bron → **61 over te nemen, 3 overlappend (2 paren) en 1 open tegengehouden**. Die vier moeten in de oude tikklok opgelost worden; de app sluit of wijzigt ze nooit.

## 3b. Exportbestand: wat aanvaard wordt

**Formaat `tikklok-cutover-export/1`** (`{ meta, tables, files }`), gecontroleerd in deze volgorde:
1. SHA-256 over de ruwe `{ tables, files }` (zelfde canonieke vorm als de bron: sleutels gesorteerd, `null` voor ontbrekend, lijstvolgorde ongewijzigd) moet gelijk zijn aan `meta.canonical_sha256` — **vóór** er iets genormaliseerd of weggelaten wordt. Wijkt ze af: het hele bestand wordt geweigerd en er wordt niets gelezen of vastgelegd.
2. Exact de 22 onderdelen, elk een lijst; `meta.counts` exact gelijk aan de inhoud, ook voor lege onderdelen; unieke, niet-lege sleutels per onderdeel.
3. Geen velden met een pincode, wachtwoord, token, geheim of toestelkenmerk (`pin`, `*_token`, `employee_signed_device`, …): dan wordt het bestand geweigerd, zonder de waarde te tonen.
4. `files`: alleen `path` + `sha256`, geen dubbels, veilig relatief pad (nooit de map van een ander bedrijf), `file_count` klopt; elk document heeft zijn bestand of staat in `missing_files`; geen bestand zonder document.
5. Geldige tijdstippen; `kind`, `complete`, `blockers` aanwezig.

**Eindbewijs** (voorwaarde voor de overschakeling) is zo'n export alleen als: `kind = final`, `complete = true`, geen `blockers`, geen `missing_files`, een echte versie van 40 hex-tekens (niet `unknown`, niet allemaal nullen), `exported_at` strikt ná `frozen_at`, niet in de toekomst, hoogstens 12 uur oud, precies één bedrijf, uren die tot op de minuut kloppen, én de beheerder vinkt aan dat de oude tikklok op alleen-lezen staat. Het stilzettijdstip komt uitsluitend uit `meta.frozen_at`.

**Twee vingerafdrukken, niet te verwarren:** `source_manifest_hash` = de vingerafdruk van het exportbestand zelf (bron); `source_hash` = die van de omgezette gegevens waaraan het plan gebonden is. De vingerafdruk bewijst dat het bestand volledig en ongewijzigd is. Ze is **geen handtekening**: ze bewijst niet dat het bestand uit de oude tikklok komt. Daarom blijft de uitdrukkelijke bevestiging van de beheerder nodig, en is er geen rechtstreekse, vertrouwde koppeling bron→doel.

**Oud of los formaat** (kale lijst, of `{ meta, tables, files }` zonder `format`): blijft bruikbaar als **oefening** (rapport, overnemen per onderdeel), maar is nooit een eindbewijs; een `frozen_at` daarin wordt genegeerd.

**In de databank** (niet alleen in het scherm): `tk_import_record_dry_run`, `tk_import_apply`, `tk_import_file_staged` en `tk_import_file_removed` zijn alleen uitvoerbaar door de server (`service_role`) en krijgen de handelende beheerder uitdrukkelijk mee; die moet beheerder van het eerste bedrijf zijn. Een aangemelde gebruiker, ook de beheerder, kan ze niet rechtstreeks aanroepen. De databank berekent `proof_final` zelf uit de doorgegeven, door de server gecontroleerde velden; `tk_cutover_preflight` eist dat de **laatste** proefrun `proof_final` heeft én 0/0/0 toont. Een latere oefening vervangt dus het bewijs.

**Beslissingen die uitdrukkelijk moeten:** afwijkende bestaande rij ("bestemming behouden"), rijen die alleen hier bestaan (per onderdeel, gebonden aan het exacte aantal), auteur per bronlogin. Een leeg veld dat hier verplicht is en een vaste standaardwaarde heeft, krijgt die waarde en staat in het rapport; zonder vaste standaardwaarde blijft de rij achter (bv. agenda en vaststellingen vragen een auteur: kies "Mijn login").

## 3c. Private documenten: van bron naar doel (runbook)

Er is geen rechtstreekse vertrouwde verbinding tussen de twee apps. De overdracht gebeurt door de beheerder zelf:
1. **Bron:** in Time Keeper Pro de finale export maken (met `files[].sha256`) en elk origineel downloaden via de bestaande HR-documentdownload van de beheerder. Bewaar ze alleen lokaal; niet in chat, mail, preview of projectbestanden.
2. **Doel:** Tikklokbeheer → Overdracht → proefrun met die export. Onder "Private documenten klaarzetten" staat per document het exacte pad, de grootte en de stand.
3. Kies de originelen (meerdere tegelijk kan). De browser rekent de vingerafdruk uit en koppelt elk bestand aan precies één document; wat niet past wordt niet verstuurd. De server rekent grootte en SHA-256 opnieuw na **vóór** er iets bewaard wordt, controleert dat de medewerker in dit bedrijf bestaat, en bewaart het bestand op exact het bronpad in de private opslag `tikklok-documents` (geen openbare link, geen overschrijven).
4. Staat er al hetzelfde bestand: niets gebeurt. Staat er een ander bestand: geweigerd, het bestaande blijft ongemoeid en het document blijft tegengehouden.
5. Nieuwe proefrun: elk document moet "staat klaar en klopt" tonen; ook documenten die hier al stonden worden nagekeken. Pas dan "Documenten" overnemen. De databank controleert opnieuw dat het bestand er staat met de juiste grootte.
6. **Niets vrijgeven zonder controle:** een ontbrekend of afwijkend bestand blijft een open punt en belet het eindbewijs. Er wordt nooit automatisch iets van echte gegevens naar een preview gekopieerd.

Draai je de overname van documenten terug, dan blijven de klaargezette bestanden privaat staan. De overdracht verwijdert nooit een bestand.

## 4. Eén schrijvende klok

- Medewerkers tikken met hun bestaande login bovenaan **Mijn werk**; de knop verschijnt pas wanneer `clock_writer = integrated` én "Mag in- en uittikken" voor hen aanstaat. Geen aparte login, niets automatisch bij het aanmelden. De PIN-tikklok en het medewerkersportaal zijn ongewijzigd.
- `tk_cutover_activate` weigert tot alles klopt (§0), waaronder:
  proefrun jonger dan 6 uur · geldig eindbewijs uit een gecontroleerde finale export (§3b) · 0 over te nemen, 0 tegengehouden, 0 blokkerend · geen open en geen overlappende registraties hier · voor elke tikker beslist · minstens één medewerker mag tikken.
- Terug naar `standalone` kan altijd (noodrem). Er is geen automatische overschakeling op een datum: is het op 1 januari niet groen, dan blijft de oude tikklok gewoon de klok.
- Na de overschakeling weigeren overname en terugdraai van klokregistraties (`TKI_WRITER`).

## 5. Wat de oude tikklok moet leveren

De bron (Time Keeper Pro) heeft in een eigen afgeschermde draft (`8b6f413c`, niet actief) een stop en een export in het formaat `tikklok-cutover-export/1`. Vanuit deze app is daar niets gewijzigd. Hier vereist als bewijs:
1. De bron staat op alleen-lezen (geen nieuwe registraties via PIN of login, geen handmatige registraties of goedkeuringen; geplande mails uit).
2. Een **finale** export die daarna gemaakt is: `kind: final`, `complete: true`, lege `blockers` en `missing_files`, `frozen_at` < `exported_at`, de echte commit van de bron in `source_commit`.
3. In de bron te testen vóór de dag zelf: na het stilzetten faalt intikken op toestel en met login; het aantal registraties verandert niet meer; de export bevat dat aantal en alle 22 onderdelen; open en overlappende registraties staan als `blockers` in de export.

De aangeleverde verzonnen export van die draft (`src/test/fixtures/timekeeper-cutover-export.json`) is hier letterlijk getest: de vingerafdruk klopt exact, maar hij is bewust **geen** eindbewijs (versie van nullen, twee demobedrijven). De tests leiden er een variant met één bedrijf en een echte versie uit af.

## 6. Checklist voor de overschakeling

Vooraf (kan vanaf nu, op echte gegevens pas ná aanvaarden en publiceren, door de beheerder zelf):
1. Draft bijwerken op de finale hoofdversie, volledige tests opnieuw.
2. Proefrun met een verse export. Blokkerende punten oplossen; afwijkende rijen beoordelen; auteurs kiezen.
3. Private bestanden klaarzetten volgens het runbook in §3c. De proefrun bevestigt aanwezigheid, grootte en vingerafdruk van elk document.
4. Onderdelen in volgorde overnemen; na elk onderdeel een nieuwe proefrun.
5. Open en overlappende registraties in de oude tikklok oplossen (3 + 1 op 23/12).
6. "Mag in- en uittikken" per tikker beslissen (4 huidige rechten blijven; de vijfde is een uitdrukkelijke keuze).

Op het moment zelf:
7. Oude tikklok stilzetten (punt 5). Open registraties daar laten uittikken.
8. Finale export → vakje "oude tikklok staat op alleen-lezen" aanvinken → proefrun → eventuele laatste rijen overnemen → proefrun toont 0 / 0 / 0 en "Geldig eindbewijs". Overschakelen binnen 6 uur na die proefrun (en binnen 12 uur na de export); anders een nieuwe finale export.
9. Dagrapport en weekbasis vergelijken met de oude tikklok voor de laatste weken, tot op de minuut.
10. Overdracht toont alles groen → Instellingen → Ploegen → knop "Tikklok: nog de losse tikklok" → "Werkbonnen wordt de tikklok" met de getypte bevestiging.
11. Eén medewerker laat in- en uittikken op zijn telefoon; Live en Dagrapport tonen het.
12. Oude tikklok blijft alleen-lezen. Achtergrondtaken hier (`TIKKLOK_JOBS_ENABLED`) pas aan na uitdrukkelijke goedkeuring.

Terug: "De losse tikklok is opnieuw de tikklok" (direct), de stop in de oude tikklok opheffen, en zo nodig overnames in omgekeerde volgorde terugdraaien. Registraties die intussen hier getikt zijn blijven staan en moeten dan handmatig beoordeeld worden: daarom eerst punt 11 met één persoon.

## 7. Berekeningen vanaf 1 januari

- Dagrapport: per Belgische kalenderdag, gesplitst op middernacht, exact tot de minuut (de dagstukken tellen altijd op tot de registratie). 31/12 23:55 → 1/1 00:20 = 25 minuten op één nummer: 5 op 31/12, 20 op 1/1; een rapport van alleen januari toont de 20 als "van de vorige dag".
- Loonbasis: ongewijzigde regel van de bron — de hele registratie telt in de week (ma–zo) waarin ze begint; overuren per week, nooit per dag. Terugnemen kan nooit onder nul (`overtime-weeks.ts`).
- Zomer-/wintertijd: 28/03/2027 telt 23 uur, 31/10/2027 telt 25 uur.
- Open registratie: apart, zonder minuten, nooit een verzonnen einde.
- Correctieverzoek: in behandeling telt niet; goedgekeurd telt één keer via de registratie. Afwezigheid en verlof zijn geen gewerkte minuten.
- CSV: per dag en per registratie met het exacte nummer, de loondag en de loonweek.
- Sodiwe: er is geen bevestigd officieel invoerformaat. De CSV is een **interne** controle en mag niet als gevalideerd Sodiwe-bestand gebruikt worden.

## 8. Niet getest of niet gebouwd

- Geen run op echte gegevens (bewust); de echte 242/177/65 moet op de dag zelf opnieuw geteld worden.
- De stop en de export van de bron bestaan alleen in een draft van Time Keeper Pro en zijn daar niet geactiveerd; de samenwerking is hier getest met de aangeleverde verzonnen export, niet met een export van de echte bron.
- Geen cryptografische echtheid: een export is niet ondertekend. Wie het bestand kan aanpassen én de vingerafdruk opnieuw berekent, levert een geldig ogend bestand. De bescherming is: alleen de beheerder van het eerste bedrijf kan het aanbieden, alles wordt vastgelegd, en er wordt nooit iets overschreven.
- Firmagegevens, looninstellingen en agenda-instellingen worden alleen vergeleken, niet overgenomen. Ontbreken ze hier, dan moet de beheerder ze hier invullen.
- Private bestanden: alleen de weg via de beheerder (§3c), getest met verzonnen bestanden tot 2 kB; niet met echte documenten of bestanden van 20 MB. Bestanden groter dan 20 MB kunnen niet klaargezet worden.
- Vergelijking van loonberekeningen en weeksaldi bron ↔ doel op echte cijfers; alleen de rekenregels zijn getest.
- Afdrukken is getest tot en met het openen van het afdrukvenster in Chromium, niet op een echte printer of iPhone.
- `drizzle/pending/timekeeper_weekly_overtime_switch.sql` en `employee_role_grants.sql` blijven niet toegepast.
