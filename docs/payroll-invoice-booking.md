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

Gebaseerd op geanonimiseerde opmaakgegevens; geen echt document gelezen. Getest met een echt gegenereerde PDF.

- **Pagina 1 — factuur.** Moet precies twee btw-nummers noemen (met `BE`): dat van het sociaal secretariaat en dat van de
  werkgever. Nummer, datum en loonperiode staan als labels naast elkaar (`NUMMER` / `DATUM` / `LOONPERIODE`, ook
  `Factuurnummer`, `Factuurdatum`, `Periode`) met de waarden in dezelfde kolommen op de volgende regel. `GEDOMICILIEERD` wordt
  alleen als aanwijzing getoond.
- **Andere pagina's zonder "Journaalposten"** (voorwaarden): genegeerd, maar ze mogen geen dagboek of afdeling bevatten.
- **Elke pagina "Journaalposten":** `Werkgever: <dossier en naam>` (geen btw-nummer), op één regel
  `Betreft factuurnummer: <nr> van DD/MM/JJJJ` en `Periode: <maand> JJJJ`, dan `Afdeling: <cijfercode> <naam>`, dan
  `Divers dagboek` en `Aankoopdagboek`. Regels: `<6 cijfers> <omschrijving> <bedrag>`. Elk dagboek eindigt op een regel
  `Totaal` met twee kolommen. `Algemeen Totaal`, herhaalde paginakoppen en voetteksten worden overgeslagen.
- **Kolommen.** De kop `Debet` / `Credit` staat doorgaans alleen bij het Divers dagboek. Een bedrag hoort bij een kolom als het
  volledig aan één kant van het midden tussen beide koppen ligt. Het Aankoopdagboek zonder eigen kop gebruikt de kolommen van
  dezelfde pagina, maar alleen voor bedragen die op 2 punten na in dezelfde band (linker- of rechterrand) staan als de
  bedragen van het Divers dagboek; anders is de regel onleesbaar. Een dagboek dat op een volgende pagina verdergaat, moet daar
  zijn kop herhalen.
- **Laatste pagina `Afdeling: Totaal (niet boeken)`.** Wordt nooit geboekt. Elke regel (code + omschrijving) en beide totalen
  moeten gelijk zijn aan de som van de afdelingen.
- **`-000N-` in de voettekst** is een paginavolgnummer, geen documentnummer. Als het er staat, moet het aaneensluiten.
- **Bedragen:** `1.234,56`, `1 234,56` (ook harde spatie), min ervoor of erachter. Negatief of nul → controle.
- **Factuurnummer.** De journaalposten moeten het volledige nummer dragen, gelijk aan het Peppol-document na het weglaten van
  spaties en hoofd-/kleine letters. Alleen op pagina 1 mag een korte vorm staan, en enkel deze: de laatste cijfergroep van het
  volledige nummer zonder voorloopnullen (`2031/000042` ↔ `42`, `000042`). Geen deel- of beginovereenkomst.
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
   btw debet 411 (rooster 59), totaal credit leverancier. Excl., btw en totaal = factuur = Peppol-document; drie factuurlijnen
   en btw-opsplitsing moeten passen. Datum: factuurdatum.
5. **453 en 454 exact gelijk** tussen Divers (credit) en Aankoop (debet). Anders controle.
6. **Wat al in de boeken staat:**
   - al een geboekte loonfactuur voor dezelfde loonperiode (tweede factuur) of dezelfde PDF onder een ander bericht;
   - de factuur al in het aankoopdagboek (op id of factuurnummer);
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

## Samenloop met Aankoopfacturen en Boekhouding

- Boeken hier wijzigt de aankoopfactuur niet (status, betaling, lijnen). Ze blijft dus in Aankoopfacturen staan met haar eigen
  status en moet daar nog goedgekeurd worden vóór ze aan een bankverrichting gekoppeld kan worden. Het scherm toont die status.
- **Opgelost:** na boeking weigert de databank een tweede aankoopdagboekboeking met dezelfde factuur-id uit een andere bron
  (trigger `payroll_booking_no_second_purchase` op `fin_journal_entries`). Dit is de enige wijziging aan een bestaande tabel.
- **Blijft te bewaken:** een handmatige aankoopboeking in Boekhouding die alleen het factuurnummer als referentie draagt
  (zonder factuur-id) wordt ná onze boeking niet tegengehouden; vóór onze boeking wordt ze wel gezien (controle).
- "Lijnen boeken" in Aankoopfacturen (`bookPurchaseInvoice`) zet alleen rekeningen op de factuurlijnen en maakt geen
  dagboekboeking; het botst niet, maar de daar gekozen rekeningen spelen geen rol in deze boeking.

## Grenzen

- Geen echt document gelezen: labels op pagina 1, de plaats van de kolomkoppen en de omschrijvingen per code zijn aannames.
- Het bankvenster is bewust ruim. Wie lonen of voorschotten nu rechtstreeks op 62x boekt in de bank, krijgt elke maand
  "te controleren" tot die werkwijze verandert of die bankboekingen via 455 lopen.
- De functie leest geen losse boekhoudbijlage meer en kent geen handmatige uitweg; een afwijkende aanlevering = controle.
- Loonperiode moet in de factuurmaand of hoogstens drie maanden ervoor liggen.

## Tests (alles verzonnen)

- `rules.test.ts` — echte PDF-generatie en -uitlezing: opmaakvarianten, afwijkingen en knoeigevallen één voor één, koppeling en voorstel.
- `booking.db.test.ts` — PGlite met de echte `fin_post_entry`: eigenaar, herhaling, twee periodes, vervangen bron, tweede
  factuur, bankvoorschot, bankkoppeling, handmatige boeking, alles-of-niets, rechten, ander bedrijf, onbewaakt (uit, startdatum,
  oude/nieuwe facturen, twijfel).
- `booking.concurrency.pg.test.ts` — echte, gescheiden sessies op een lokale wegwerp-PostgreSQL (alleen met
  `PAYROLL_BOOKING_PG_URL` naar 127.0.0.1/localhost; anders overgeslagen).
- `src/test/payroll-booking.test.tsx` — het scherm op de wegwerpdatabase.

Niet gedekt door tests: de twee Supabase-varianten van de opslaglaag (`store.server.ts`) en de route zelf; de tests gebruiken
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

- `src/lib/payroll-booking/` — `annex.ts`, `annex-pdf.server.ts`, `ubl.ts`, `rules.ts`, `process.ts`, `store.server.ts`,
  `unattended.server.ts`, `overview.ts`, `payroll-booking.functions.ts`; tests `rules.test.ts`, `booking.db.test.ts`,
  `booking.concurrency.pg.test.ts`
- `src/routes/api/public/cron/loonfacturen.ts` (niet ingepland), `src/routes/_authenticated/loonfacturen.tsx`
- `src/components/payroll-booking/PayrollBookingPage.tsx`
- `src/test/payroll-booking-fixtures.ts`, `src/test/payroll-booking-db.ts`, `src/test/payroll-booking.test.tsx`
- `drizzle/pending/payroll_invoice_booking.sql` (niet toegepast)
