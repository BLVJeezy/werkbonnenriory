# B5 — eindcontrole Riory-ombouw

Uitgevoerd op 9 december 2026. Geen publicatie.

## Tests

- Volledige reeks: **1736 geslaagd**, 14 overgeslagen in 3 bestanden.
- De 14 overgeslagen tests zijn externe gelijktijdigheidstests voor bedrijven, medewerkersportaal en loonboekingen; hun externe testomgeving is niet beschikbaar in deze run.
- Eerste run met twee workers: twee opzet-hooks overschreden 10 seconden. De volledige herhaling met één worker en 30 seconden hook-timeout slaagde; geen test of appcode gewijzigd.
- De 18 bedrijfsdocumentreferentietests, 10 schakelaarregels en 4 gegevensscheidingstests slagen. Referentiebestanden zijn niet bijgewerkt.
- Laatste beschikbare preview-buildmelding: build OK. Geen runtimefouten tijdens de schermcontroles.

## Aangemelde schermcontrole

Alle controles gebeurden als tijdelijke testgebruiker, niet als de eigenaar. Alleen deze testgebruiker kreeg achtereenvolgens admin-, marketing- en technician-rechten; bestaande gebruikers bleven ongewijzigd.

### Beheer

- Schermgroottes 843×745 en 1280×1800.
- Instellingen → Bedrijf: huidige terugvalwaarden Natveld 47, 3740 Bilzen, info@riory.be en www.riory.be gecontroleerd.
- Instellingen → Onderdelen: alle twaalf onderdelen ingeschakeld.
- Kalender, Facturen, Offertes, Klanten, Foto's en Nieuwsbrieven geopend zonder runtimefout of horizontale pagina-overloop.
- Geen bedrijfsgegevens aangepast, schakelaars aangeklikt of documenten opgeslagen/verzonden.

### Marketing

- Schermgrootte 1280×1800.
- Nieuwsbrieven, Klanten en Foto's bereikbaar; Facturen, Instellingen en Dashboard niet in het marketingmenu.
- Rechtstreeks openen van Facturen stuurt terug naar Nieuwsbrieven.
- Een rechtstreekse gegevensaanvraag met dezelfde aangemelde marketingrechten levert geen factuurgegevens op.

### Ploeg

- Schermgrootte 390×844.
- Twee fictieve opdrachten voor twee tijdelijke ploegen aangemaakt, zonder klantrecord, nummer, tijdregistratie of afronding.
- Eigen opdracht en volledige taakomschrijving verschijnen in Kalender; andere ploegopdracht niet.
- Eigen taakdetails via de kalenderkaart geopend.
- Met prijs-, contact-, betaal- en afgeronde-werkbonrechten uit: geen Betaal-keuze of telefoonveld; Instellingen toont de beheerderbeperking, zonder Bedrijf-tabblad.
- Rechtstreekse gegevensaanvraag geeft alleen de toegewezen testopdracht terug en geen facturen.
- Geen tijd gestart, betaling geboekt, sms/WhatsApp verstuurd of taak afgetekend.

## Gegevensbehoud en opruiming

- Geen bestaande instellingen, rechten, documenten of referenties gewijzigd.
- De twee aangemaakte testopdrachten en twee testploegen verwijderd; een nieuwe leescontrole bevestigde nul resterende testopdrachten en testploegen.
- De aangemaakte testrechten verwijderd.
- Uitschakelen zonder gegevensverlies is door de bestaande schakelaarregels getest, niet door Riory-onderdelen live uit te zetten. Preview en live delen de instellingen; een live wijziging is bewust vermeden.

## Grenzen en volgende beslissing

Dit is de B5-controle van de ombouw en de belangrijkste rolweergaven, geen controle van elke bestaande bedrijfsstroom of koppeling. Geen echte mail, Peppol-verzending, bankbetaling of tijdklokoverzetting uitgevoerd. Algemene voorwaarden en eerder uitgesloten contractteksten blijven buiten deze ombouw.

Publicatie wacht op uitdrukkelijk akkoord van de eigenaar. De afzonderlijke open tijdklok- en loonoverdrachtstaken in roadmap.md blijven buiten B5.