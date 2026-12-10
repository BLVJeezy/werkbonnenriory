# Zinspiratie — controle proefexport

## Alleen-lezen resultaat

- Aangeleverde ZIP: `zinspiratie-proefexport-2026-12-09.zip`.
- 117 archiefvermeldingen, 333.979 uitgepakte bytes; geen onveilige bestandsnamen en geen beschadigde ZIP-inhoud.
- Alle 116 opgegeven SHA-256-bestandscontroles komen overeen.
- Gegevens: één klant, één product, één leverancier, twee voorraadbewegingen, één bedrijfsprofiel, één instellingenrij en één bedrijfsloginrol; geen werkbonnen, facturen of offertes.
- De export bevat volgens het manifest geen bestaande wachtwoorden of koppelingssleutels; logins worden later opnieuw aangemaakt.

## Besluit van de eigenaar — 10 december 2026

De eerdere keuze voor een aparte app is vervangen door één app met afgescheiden bedrijven. De eigenaar bevestigde deze proefexport als invoer en gaf toestemming om de klaarstaande appwijzigingen te publiceren vóór activering.

## Uitvoering

- Alle 116 SHA-256-controles opnieuw geslaagd; de importlezer controleert ZIP-grootte, bestandspaden, manifest, rijtellingen en bronbedrijf.
- Nieuwe, globale-beheerder-only import maakt in één transactie een gesloten bedrijf met eigen klant, product, leverancier en instellingen; primaire sleutels zijn nieuw.
- Klantnummer `003086`, productprijs `24.95` en bronnummering blijven behouden.
- De volledige bronrijen, inclusief het logo en de twee voorraadmutaties (+77 en −2, saldo 75), blijven bewaard in `tenant_trial_imports` met bedrijfsafscherming; bron-ID's zijn uitsluitend historische verwijzingen, geen actieve koppelingen.
- Een identieke ZIP levert hetzelfde proefbedrijf op. Een fout laat geen gedeeltelijk bedrijf achter.
- Geen bedrijfslogin, mailbox, Peppol, Ponto of nieuwsbriefverbinding wordt overgenomen; er wordt niets verzonden.

## Beperkingen van deze proefimport

Voorraadbediening, oorspronkelijke uitgebreide factuuropmaak/huisstijl en de kleine-ondernemers-btw-vrijstelling uit de bron zijn nog niet aangesloten op deze app. Hun brongegevens blijven volledig behouden, maar facturen/offertes blijven uit om geen foutieve documenten te maken. Dit is een proefimport, geen volledige operationele overstap. Bedrijfslogins moeten later opnieuw worden aangemaakt; de globale beheerder kan na openen de overgezette klant, het product en de leverancier controleren.

## Uitgevoerde controle — 10 december 2026

- Publicatie bevestigd om 06:24 UTC; daarna de oude globale klantindex verwijderd, met behoud van de bedrijfsgebonden unieke klantindex.
- Proefimport via het echte scherm uitgevoerd; dezelfde ZIP een tweede keer levert één bedrijf op.
- Teruggelezen: één klant, één product, één leverancier, twee bronvoorraadmutaties met saldo 75 en het volledige logo (127.422 tekens in de oorspronkelijke gegevens).
- Nieuwe klantnummering in een teruggedraaide proef: `003087`; werkbonteller blijft op nul, volgende nummer is 1.
- Bedrijf geopend na publicatie; globale testbeheerder ziet de eigen klant en het product en keert terug naar het beheerportaal. Facturenmenu afwezig.
- Als gewone bedrijfsbeheerder: één eigen klant zichtbaar, een expliciete aanvraag voor Riory-klanten levert nul rijen op; `/platform` wordt geweigerd. Tijdelijke testtoegang verwijderd.
- 1.813 tests geslaagd, 14 externe tests overgeslagen; basisbeveiligingscontrole zonder bevindingen. Geen mail verstuurd, geen bronbestand of bestaande Riory-gegevens gewijzigd.

## Afwerking — 10 december 2026

- Btw-vrijstelling (kleineondernemersregeling) per bedrijf ingebouwd, voor het eerste bedrijf geblokkeerd. Proef in een teruggedraaide transactie: taak met 21% wordt 0%, offerte met btw geweigerd, offerte zonder btw toegelaten, vrijstelling bij Riory geweigerd.
- Logo uit de export staat in de instellingen van Zinspiratie en komt op facturen, offertes, werkbonnen, herinneringen, contracten en prijslijsten; voorbeeldfactuur opgemaakt en bekeken (logo, één totaal, wettelijke vermelding, betaalcode).
- De twee voorraadtellingen zijn echte voorraadbewegingen geworden: saldo 75 stuks, zichtbaar bij Producten.
- Facturen en Offertes vrijgegeven. In beeld gecontroleerd als globale beheerder: geen btw-keuze in het factuurformulier, geen Riory-mailadres; bij Riory nog steeds btw-keuze, eigen afzender en geen voorraadkolom.
- Niet gedaan: geen factuur of offerte bewaard of verstuurd, geen voorraadbeweging toegevoegd (bewegingen zijn niet te wissen), geen login aangemaakt. Mailen vanuit de app kan voor Zinspiratie nog niet: de factuurafzender is vast de mailbox van Riory.
