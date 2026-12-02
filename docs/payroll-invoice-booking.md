# Loonfacturen boeken (sociaal secretariaat) — alleen broncode, staat uit

Automatische boeking van gewone loonfacturen van Sodiwe VZW (`BE0413278990`) die via Peppol binnenkomen.
Los van `src/lib/payroll` (opdrachtenlijsten, SEPA, loonbrieven): er wordt niets betaald, klaargezet of aan de bank gekoppeld.

**Stand:** niets is live. `drizzle/pending/payroll_invoice_booking.sql` is niet toegepast, er is geen geplande taak, er is geen
document ingelezen, geen instelling gezet. Alle tests gebruiken verzonnen facturen, bedragen, bedrijven en rekeningen; er is
geen echte PDF, factuur of loongegeven gelezen.

## De enige bron: de originele PDF in het Peppol-document

Gelezen wordt uitsluitend de PDF die **ingesloten** zit in het bewaarde originele Peppol-document (`original_ubl_path`).
Nooit: de door Peppyrus gerenderde PDF (`pdf_path`), een upload, een mailbijlage, een bestandsnaam of een PDF uit een ander
kanaal. De vroegere knop "Bijlage toevoegen" is verwijderd. Het Peppol-document moet precies één ingesloten bestand bevatten,
een PDF, en geen verwijzing naar een bestand elders; anders gaat de factuur naar controle.

Er wordt niets gekopieerd of bewaard: bij elke controle wordt het bewaarde Peppol-document opnieuw gelezen. Wat vastligt is
de inhoudshash (SHA-256) van het Peppol-document en van de PDF erin, het Peppol-berichtnummer, het factuurnummer, de
loonperiode en het aantal pagina's. Verschilt een hash later, dan volgt controle (`bron_gewijzigd`).

## Opmaak die gelezen wordt (`annex.ts`)

De eerste lezer (`ab0e839`) ging uit van aannames. Een proef van de eigenaar op een eigen voorbeeld (zes pagina's, niet
gedeeld) herkende pagina's en afdelingen maar geen enkele regel. De lezer is daarna aangepast aan de **gemeten posities**
hieronder. In deze omgeving is nog steeds geen echt document gelezen: de fixture bootst alleen de posities na, met verzonnen
waarden. **Of de lezer het echte document nu leest, staat pas vast na een nieuwe proef van de eigenaar.**

De lezer heeft per tekstitem de positie én de **breedte** uit PDF.js nodig (`transform[4]`, `transform[5]`, `width`), zoals
`annex-pdf.server.ts` ze aflevert. Zonder breedte kan de uitlijning niet gecontroleerd worden: melding `width_missing`.

- **Pagina 1 — factuur.**
  - *Nummer, datum, loonperiode.* De labels `NUMMER` / `DATUM` / `LOONPERIODE` (ook `Factuurnummer`, `Factuurdatum`,
    `Periode`) staan elk één keer op één regel, in die volgorde (gemeten: x337 / x401 / x479). Andere tekst op dezelfde regel
    (blok links, tekst uiterst rechts) telt niet. De waarden zijn de **ene** regel 8 tot 21 punten onder de labels (gemeten:
    14) waar in elk van de drie kolommen — begin van het item hoogstens 12 punten links of rechts van het begin van zijn
    label (gemeten: x341 / x395 / x480) — precies één item staat dat leest als nummer, `DD/MM/JJJJ` en `maand JJJJ`.
    Regels die zo'n drietal niet vormen worden overgeslagen; de dossierregel 28 punten lager valt buiten de band. Twee
    drietallen, geen drietal of labels die niet elk één keer voorkomen → controle.
  - *Btw-nummers.* Alleen een nummer met landcode in de vorm `(BE)-0XXX.XXX.XXX` (ook `BE 0XXX.XXX.XXX`) dat achter een
    btw-label staat (`BTW`, `BTW-nr.`, `BTW-nummer`, `TVA`, `VAT`, `Ondernemingsnummer`), of recht onder zo'n label dat zelf
    geen nummer naast zich heeft. Precies twee: dat van het sociaal secretariaat en dat van de werkgever, beide exact gelijk
    aan het Peppol-document en het bevestigde eigen nummer. Een nummer in die vorm zonder label dat geen gelabeld nummer
    herhaalt → controle (`vat_unlabelled`).
  - `GEDOMICILIEERD` wordt alleen als aanwijzing getoond.
- **Andere pagina's zonder "Journaalposten"** (voorwaarden): genegeerd, maar ze mogen geen dagboek of afdeling bevatten.
- **Elke pagina "Journaalposten":** `Werkgever: <dossier en naam>` (geen btw-nummer), op één regel
  `Betreft factuurnummer: <nr> van DD/MM/JJJJ` en `Periode: <maand> JJJJ`, dan `Afdeling: <cijfercode> <naam>`, dan
  `Divers dagboek` en `Aankoopdagboek`. Regels: `<6 cijfers> <omschrijving>` (doorgaans één tekstitem, gemeten x66) met het
  bedrag als apart item. Elk dagboek eindigt op een regel `Totaal` met twee kolommen. `Algemeen Totaal`, herhaalde
  paginakoppen en voetteksten worden overgeslagen.
- **Titel en kolomkoppen.** `Divers dagboek` (x56) staat op **dezelfde regel** als de losse items `Debet` (x401) en `Credit`
  (x497). De titel wordt herkend als de regel, buiten die twee kolomkoppen, exact de titel is; staat er iets anders naast →
  controle (`section_title_unreadable`). De koppen worden van diezelfde regel genomen. `Aankoopdagboek` heeft geen koppen.
  Koppen op een eigen regel (eventueel met `Rekening` / `Omschrijving`) worden ook gelezen.
- **Kolommen.** Bedragen zijn rechts uitgelijnd (gemeten: 428,5 en 526; linkerrand wisselt). Een bedrag hoort bij een kolom
  als het onder die kop ligt en hoogstens 4 punten vóór of 16 punten na het einde van de kop eindigt; past het bij beide of bij
  geen, dan wordt het niet gelezen. Daarbovenop eindigen alle bedragen van een kolom op één pagina op dezelfde rechterrand
  (2,5 punten), totalen inbegrepen. Die rand wordt genomen onder een dagboek mét koppen; het Aankoopdagboek zonder koppen kan
  alleen een rand hergebruiken die op dezelfde pagina al gelezen is. Een dagboek dat op een volgende pagina verdergaat, moet
  daar zijn koppen herhalen.
- **Laatste pagina `Afdeling: Totaal (niet boeken)`.** Wordt nooit geboekt. Elke regel (code + omschrijving) en beide totalen
  moeten gelijk zijn aan de som van de afdelingen.
- **`-000N-` in de voettekst** is een paginavolgnummer, geen documentnummer. Als het er staat, moet het aaneensluiten.
- **Bedragen:** `1.234,56`, `1 234,56` (ook harde spatie), min ervoor of erachter. Negatief of nul → controle.
- **Factuurnummer.** De journaalposten moeten het volledige nummer dragen, gelijk aan het Peppol-document na het weglaten van
  spaties en hoofd-/kleine letters. Alleen op pagina 1 mag een korte vorm staan, en alleen als journaalposten én
  Peppol-document hetzelfde volledige nummer dragen en de datum op pagina 1 de factuurdatum is:
  - volledig nummer van **tien cijfers = jaar van de factuurdatum + zes cijfers** (`2031005147`): pagina 1 mag exact die zes
    cijfers dragen, met voorloopnullen (`005147`). Omkeerbaar: jaar van de factuurdatum + gedrukt nummer = volledig nummer.
    Niet `5147`, geen ander jaar, geen langer of korter nummer, geen ander achtervoegsel;
  - volledig nummer met scheidingsteken (`2031/000042`): de laatste cijfergroep zonder voorloopnullen (`42`, `000042`).
  Geen deel- of beginovereenkomst.
- Woorden als correctie, regularisatie, rechtzetting, creditnota op pagina 1 of bij de journaalposten → controle.

Wijkt de echte opmaak af, dan boekt de functie niets: alles gaat naar controle tot de lezer is aangepast en getest.

## Controles vóór boeking (`rules.ts`, opnieuw in de databank)

1. **Document:** exact btw-nummer afzender (factuur én Peppol-document), één gewone factuur type 380, EUR, binnenlands,
   gericht aan het eigen btw-nummer, bedragen gelijk aan het Peppol-document, te betalen = totaal, alleen 0% en 21%.
2. **PDF ↔ factuur:** btw-nummers pagina 1, factuurnummer (zie hoger), datum, loonperiode op pagina 1 = journaalposten,
   naam van de bestemmeling uit het Peppol-document in de regel `Werkgever:`.
3. **Divers dagboek** per afdeling, in evenwicht en gelijk aan zijn `Totaal`. Kosten (618/620/621/623) debet, 453/454/455
   credit. Datum: laatste dag van de loonperiode.
4. **Aankoopdagboek** per afdeling in evenwicht en gelijk aan zijn `Totaal`; geboekt als één boeking met één lijn per
   rekening (afdelingen opgeteld): sociale bijdragen debet 454, bedrijfsvoorheffing debet 453, beheerskost debet (rooster 82),
   btw debet 411 (rooster 59), totaal credit leverancier. Excl., btw en totaal = factuur = Peppol-document; de factuurlijnen
   (zie "Factuurlijnen" hieronder) en de btw-opsplitsing moeten passen. Datum: factuurdatum.
5. **453 en 454 exact gelijk** tussen Divers (credit) en Aankoop (debet). Anders controle.
6. **Wat al in de boeken staat:**
   - al een geboekte loonfactuur voor dezelfde loonperiode (tweede factuur) of dezelfde PDF onder een ander bericht;
   - dezelfde factuur al in het aankoopdagboek (zie "Samenloop": op factuur-id, of op nummer samen met leverancier of bedragen);
   - loonboekingen uit een andere bron in de loonmaand (credit 453/454/455 of debet 618/62x buiten bank/aankoop/verkoop);
   - **bankdagboek:** een debet op 618/620/621/623 van de eerste dag van de loonmaand tot en met de factuurdatum (of het
     einde van de loonmaand als dat later valt) = loon of voorschot al als kost geboekt → controle;
   - **bankkoppeling aan deze factuur** (`fin_bank_allocations`, `fin_bank_tx.matched_purchase_invoice_id`) die iets anders
     debiteert dan de leveranciersrekening → controle;
   - afgesloten jaar (`jaarafsluiting`) of afgesloten kostenmaand.

   De bank wordt alleen gelezen. Er wordt niets afgeletterd, gewijzigd of verwijderd.

Slaagt alles, dan boekt de databank beide dagboeken in één transactie (bron `loonfactuur`; aankoop `source_ref` = factuur-id,
divers `<factuur-id>:divers`), of geen van beide. Anders: **te controleren** met de redenen, geen boeking, geen terugvaloptie.
Dezelfde factuur opnieuw aanbieden geeft de bestaande boeking terug.

## Rekeningkoppeling

Per regel van het sociaal secretariaat (code + omschrijving zoals gedrukt) → soort → eigen rekening. Dezelfde code mag met
meerdere omschrijvingen voorkomen (bv. drie 454-regels), maar altijd naar dezelfde rekening en soort. Bij bewaren legt de
databank de naam van elke rekening vast; wijzigt die naam, wordt de rekening inactief of verdwijnt ze, dan gaat alles naar
controle. Er wordt nooit een rekening aangemaakt of gewijzigd.

Een soort aanvaardt alleen haar eigen familie, in de app én in de databank: kost 618/620/621/623, bedrijfsvoorheffing 453,
sociale zekerheid 454, netto 455, beheerskost 613, btw 411, leverancier = de centralisatierekening
(`fin_active_control_account`: 440000 als die actief bestaat, anders de laagste actieve 440-rekening, hier 440110).

**Voorstel (wordt nooit vanzelf bewaard).** Na "Controleren" toont het scherm voor nog niet gekoppelde regels een voorstel dat
de eigenaar regel per regel kan overnemen en dan zelf bevestigt:

| Sodiwe | Eigen rekening | | Sodiwe | Eigen rekening |
| --- | --- | --- | --- | --- |
| 618000 | 618001 | | 613500 | 613310 Sociaal secretariaat |
| 620020 | 620200 | | 453000 | 453110 |
| 620030 | 620300 | | 454000 | 454000 |
| 621200 | 621210 (niet de eigen 621200) | | 455000 | 455000 |
| 621300 | 621310 | | 411000 | 411000 |
| 623030 / 623220 / 623230 / 623270 | zelfde nummer | | 440000 | centralisatierekening (440110) |

Bestaat de voorgestelde rekening niet actief in het rekeningschema, dan blijft de regel open; er is geen uitwijkrekening.

## Onbewaakte verwerking (gebouwd, staat uit, niet ingepland)

- **Instelling van de eigenaar:** "Ook zonder mij boeken" + startdatum. Kan alleen samen met inschakelen; de startdatum moet in
  de toekomst liggen (een bestaande datum mag blijven staan). Uitzetten kan altijd.
- **Bereik:** alleen facturen die op of na de startdatum gedateerd én ontvangen zijn, en pas vanaf die dag. Oudere facturen
  blijven voor de eigenaar. Elke factuur krijgt één onbewaakte poging; wat naar controle gaat, wacht op de eigenaar.
- **Databank:** `payroll_booking_service_post` en `payroll_booking_service_review` zijn alleen uitvoerbaar door `service_role`.
  Ze nemen geen bedrijf als parameter: het is het ene bedrijf (Riory BV) dat onbewaakt boeken aanzette. Ze controleren zelf
  opnieuw de instelling, de startdatum en alles uit de lijst hierboven. Er wordt geen gebruiker nagebootst: de boeking staat
  op naam van de eigenaar van het bedrijf (zodat hij ze in zijn boekhouding ziet), met `posted_mode = automaat`,
  `posted_by` leeg en een eigen spoor (`actor_kind = automaat`, `fin_audit.detail.onbewaakt`). De schrijf-bouwsteen
  `payroll_booking_write_entry` (zelfde controles als `fin_post_entry`) is voor geen enkele rol uitvoerbaar.
- **Route:** `POST /api/public/cron/loonfacturen`, beveiligd zoals de andere geplande routes (`authenticateCronRequest`). De
  aanvraag wordt niet gelezen: er kan geen bedrijf, factuur of bedrag worden meegegeven. Antwoord en log bevatten alleen
  aantallen. **Er is geen planning aangemaakt.**
- De eigenaarsfuncties blijven zoals ze waren (eigenaar-beheerder van Riory BV, via `fin_post_entry`).

## Factuurlijnen van het Peppol-document (`invoiceLineProblems` in `rules.ts`)

Twee vormen worden aanvaard; beide geven exact dezelfde boeking, want geboekt wordt uit de journaalposten, niet uit de lijnen.

- **Compact (3 lijnen), ongewijzigd:** twee lijnen 0% waarvan de bedragen exact de sociale bijdragen en de bedrijfsvoorheffing
  van het Aankoopdagboek zijn, en één lijn 21% = beheerskost. Namen zijn niet verplicht, maar een naam die het bedrag
  tegenspreekt (bv. "Bedrijfsvoorheffing" op het RSZ-bedrag) wordt niet genegeerd.
- **Gedetailleerd (sociale bijdragen gesplitst):** precies één lijn bedrijfsvoorheffing (= journaalposten), precies één lijn
  21% (= beheerskost) en twee of meer lijnen sociale bijdragen die samen exact het 454-bedrag van het Aankoopdagboek zijn.
  Elke 0%-lijn moet zeggen wat ze is:
  - door een bekende, eenduidige naam (`invoiceLineRole`: bedrijfsvoorheffing; RSZ/sociale bijdragen van werknemer of van
    werkgever; FBZ / fonds voor bestaanszekerheid; RSZ zonder meer), elke soort hoogstens één keer; of
  - door exact de omschrijving van een 454-regel uit het Aankoopdagboek (door de eigenaar bevestigd in de koppeling); ze
    moet dan ook exact het bedrag van die regel (alle afdelingen samen) dragen.
  Een lijn die zowel een journaalomschrijving als een bekende naam draagt, moet aan beide voldoen.

Altijd naar controle, in beide vormen: een lijn met nul, negatief of onleesbaar bedrag; een korting of toeslag op een lijn of
op het document, een kortings-/toeslagtotaal, voorschot of afronding in de totalen (ook als ze elkaar opheffen of onleesbaar
zijn); som van de lijnen ≠ vermelde som ≠ excl.; een ander tarief dan 0%/21% of een verlegde/intracommunautaire categorie op
een lijn; meer dan één lijn 21%; een 0%-lijn met onbekende naam, zonder naam of met een dubbele naam; twee lijnen van
dezelfde soort; een 0%-lijn die zich beheerskost noemt of een 21%-lijn die zich RSZ/bedrijfsvoorheffing noemt.
Een lijn is dus nooit loon omdat ze 0% is.

De namen in de vijflijnsvorm zijn **verzonnen**; de echte Peppol-XML is niet gedeeld en niet gelezen. Wijken de echte namen
af, dan volgt controle met reden `factuurlijn_onbekend` en wordt er niets geboekt.

## Samenloop met Aankoopfacturen en Boekhouding

- Boeken hier wijzigt de aankoopfactuur niet (status, betaling, lijnen). Ze blijft dus in Aankoopfacturen staan met haar eigen
  status en moet daar nog goedgekeurd worden vóór ze aan een bankverrichting gekoppeld kan worden. Het scherm toont die status.
- **Wanneer is een boeking in het aankoopdagboek "dezelfde factuur"?** Eén regel, in de app (`sameInvoiceEntry`) en in de
  databank (`payroll_booking_same_invoice`). De identiteit van een loonfactuur is bedrijf + btw-nummer van de leverancier +
  factuurnummer (zonder spaties, hoofdletters). Een kaal factuurnummer is geen identiteit.
  1. De bron van de boeking is deze aankoopfactuur (`source_ref` = factuur-id) → ja.
  2. Anders moet de referentie exact dit nummer zijn (nooit een deel), en één van:
     - de bron is een **andere aankoopfactuur met een gekend btw-nummer** → alleen ja bij dezelfde leverancier (die
       uitdrukkelijke koppeling beslist, ook tegen naam of bedrag in);
     - de **naam van de leverancier** staat in de omschrijving van de boeking of in de tegenpartij van het Finance-document
       waaruit ze komt (hele woorden; rechtsvormen en woorden korter dan drie letters tellen niet);
     - de boeking **crediteert de leveranciersrekening (440) voor exact het factuurtotaal**, of **debiteert 453/454**.
  Een factuur van een andere leverancier met toevallig hetzelfde nummer wordt dus niet meer tegengehouden.
- **Na onze boeking** (uitgestelde trigger `payroll_booking_no_second_purchase` op `fin_journal_entries`, de enige wijziging
  aan een bestaande tabel): een aankoopboeking uit een andere bron die volgens de regel hierboven dezelfde factuur is, wordt
  geweigerd. De controle loopt aan het einde van de transactie van die boeking (de lijnen zijn dan geschreven) en in
  dezelfde transactie: bij weigering is er niets geboekt. Geldt bij toevoegen en bij het wijzigen van dagboek, bron of
  referentie van een bestaande boeking.
- **Vóór onze boeking** past de databank dezelfde regel toe en boekt niet (reden "al in het aankoopdagboek"); de bestaande
  boeking blijft ongewijzigd. Geen terugwerkende kracht: bestaande boekingen worden nooit gewijzigd of teruggedraaid.
- **Tegelijk.** Wie de loonfactuur boekt en wie een aankoopboeking met dezelfde factuur-id of hetzelfde nummer vastlegt,
  wachten op elkaar (sleutel per bedrijf en id/nummer) en zien elkaars resultaat: nooit allebei. Getest met gescheiden
  sessies op een lokale PostgreSQL.
- **Blijft te bewaken (geen volledige dubbelcontrole):** een handmatige aankoopboeking zonder het factuurnummer als
  referentie wordt nooit herkend; met het nummer maar zonder leveranciersnaam, zonder het exacte factuurtotaal op 440 en
  zonder 453/454 evenmin. Lijnen die later in een aparte transactie aan een bestaande boeking worden toegevoegd, worden niet
  opnieuw bekeken.
- **Gewone schermen.** Een aankoopfactuur die hier geboekt is, toont in Aankoopfacturen bovenaan "Al geboekt via Loonfacturen
  boeken (lonen <maand>)". In Boekhouding ▸ Dagboeken wordt een goedgekeurde ingevoerde factuur met hetzelfde nummer én
  dezelfde leverancier of hetzelfde totaal niet meer aangeboden bij "Goedgekeurde facturen boeken" en apart vermeld. Die
  schermen zijn alleen een aanwijzing: de trigger beslist. Zolang het databasebestand niet toegepast is, tonen ze niets.
- **Status in Aankoopfacturen.** Boeken hier laat de status staan. Een geboekte loonfactuur die daar nog op "te controleren"
  staat, krijgt op het scherm Loonfacturen een zichtbare waarschuwing: daar goedkeuren, niet opnieuw boeken.
- **Latere algemene boekroute.** Vandaag maakt goedkeuren in Aankoopfacturen geen dagboekboeking. Komt er later een route die
  bij goedkeuren boekt, dan moet ze een factuur met een geboekte rij in `payroll_invoice_bookings` als reeds geboekt
  overslaan. Doet ze dat niet, dan weigert de trigger de boeking en mislukt het goedkeuren met een duidelijke melding — veilig,
  maar hinderlijk. Dit is niet gebouwd; het is een voorwaarde voor wie die route maakt.
- "Lijnen boeken" in Aankoopfacturen (`bookPurchaseInvoice`) zet alleen rekeningen op de factuurlijnen en maakt geen
  dagboekboeking; het botst niet, maar de daar gekozen rekeningen spelen geen rol in deze boeking.

## Grenzen

- Geen echt document gelezen in deze omgeving. De posities komen uit een meting van de eigenaar; de btw-labeltekst, de
  omschrijvingen per code en de breedtes die PDF.js voor het echte lettertype geeft, zijn niet geverifieerd. De aanpassing
  geldt pas als geslaagd na een nieuwe proef van de eigenaar op het eigen voorbeeld.
- Het bankvenster is bewust ruim. Wie lonen of voorschotten nu rechtstreeks op 62x boekt in de bank, krijgt elke maand
  "te controleren" tot die werkwijze verandert of die bankboekingen via 455 lopen.
- De functie leest geen losse boekhoudbijlage meer en kent geen handmatige uitweg; een afwijkende aanlevering = controle.
- Loonperiode moet in de factuurmaand of hoogstens drie maanden ervoor liggen.

## Tests (alles verzonnen)

- `rules.test.ts` — echte PDF-generatie en -uitlezing op de gemeten posities: titel en koppen op één regel, rechts
  uitgelijnde kolommen, kop van pagina 1 met storende tekst en dossierregel, btw-labels, zescijferig nummer; verschoven
  koppen, verplaatste kolom, opmaakvarianten, afwijkingen en knoeigevallen één voor één, koppeling en voorstel.
- `booking.db.test.ts` — PGlite met de echte `fin_post_entry`: eigenaar, herhaling, twee periodes, vervangen bron, tweede
  factuur, bankvoorschot, bankkoppeling, handmatige boeking, alles-of-niets, rechten, ander bedrijf, onbewaakt (uit, startdatum,
  oude/nieuwe facturen, twijfel).
- `rules.test.ts` ▸ factuurlijnen — drie, vier en vijf lijnen geven dezelfde boeking; de vijandige of gewijzigde varianten
  gaan elk naar controle; de zelfde-factuurregel en de naamherkenning los getest.
- `booking.db.test.ts` ▸ van begin tot eind met drie én vijf lijnen (gegenereerde PDF in gegenereerde UBL → twee
  boekingen), en de vier gevallen rond hetzelfde factuurnummer (andere leverancier mag, dezelfde factuur niet, vóór en na).
- `src/test/payroll-booking-release.test.tsx` — sleutel van de geplande route, aanmelding van de serverfuncties, het
  patchmanifest (bestanden en afhankelijkheden) en de melding "al geboekt".
- `booking.concurrency.pg.test.ts` — echte, gescheiden sessies op een lokale wegwerp-PostgreSQL (alleen met
  `PAYROLL_BOOKING_PG_URL` naar 127.0.0.1/localhost; anders overgeslagen).
- `src/test/payroll-booking.test.tsx` — het scherm op de wegwerpdatabase.

Niet gedekt door tests: de twee Supabase-varianten van de opslaglaag (`store.server.ts`, waaronder het verzamelen van de
kandidaat-boekingen voor de zelfde-factuurregel) en de aanroep van de schermen in Aankoopfacturen en Boekhouding; de tests gebruiken
een gelijkwaardige laag op de wegwerpdatabase.

## Voorwaarden voor ingebruikname (in deze volgorde)

1. Eén echt Peppol-document met ingesloten PDF naast de opmaak hierboven leggen (door de eigenaar, niet in deze omgeving):
   labels pagina 1, kolomkoppen, omschrijvingen, korte/volledige nummer, aantal ingesloten bestanden.
2. Nagaan dat `original_ubl_path` voor deze afzender altijd gevuld is en dat de bewaarde UBL niet wordt herschreven.
3. `drizzle/pending/payroll_invoice_booking.sql` ongewijzigd toepassen als eigen migratie, los van andere nog niet
   gepubliceerde onderdelen; types laten vernieuwen. Nagaan dat `fin_bank_allocations.entry_id` en
   `fin_bank_tx.matched_purchase_invoice_id` bestaan zoals verwacht.
4. Rekeningkoppeling bevestigen op het scherm (voorstel nakijken; 613310, 621210, 621310 en de 623-rekeningen moeten bestaan).
5. Minstens één maand uitgeschakeld meedraaien: alleen "Controleren", en de voorvertoning naast de boeking van de boekhouder.
6. Inschakelen voor de eigenaar (knop per factuur). Uitschakelen kan altijd; geboekte stukken blijven staan.
7. Pas daarna, als aparte beslissing: onbewaakt aanzetten met een startdatum in de toekomst, en een planning aanmaken naar
   `/api/public/cron/loonfacturen`. Zonder die planning draait er niets.

## Bestanden

Volledige lijst met afhankelijkheden, databasevoorwaarden en het uitrolontwerp: `docs/payroll-invoice-booking-patch.md`.

- `src/lib/payroll-booking/` — `annex.ts`, `annex-pdf.server.ts`, `ubl.ts`, `rules.ts`, `process.ts`, `store.server.ts`, `posted.ts`,
  `unattended.server.ts`, `overview.ts`, `payroll-booking.functions.ts`; tests `rules.test.ts`, `booking.db.test.ts`,
  `booking.concurrency.pg.test.ts`
- `src/routes/api/public/cron/loonfacturen.ts` (niet ingepland), `src/routes/_authenticated/loonfacturen.tsx`
- `src/components/payroll-booking/PayrollBookingPage.tsx`
- `src/test/payroll-booking-fixtures.ts`, `src/test/payroll-booking-db.ts`, `src/test/payroll-booking.test.tsx`
- `drizzle/pending/payroll_invoice_booking.sql` (niet toegepast)
