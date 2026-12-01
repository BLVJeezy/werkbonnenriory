# Loonfacturen boeken (sociaal secretariaat) — alleen broncode, staat uit

Automatische boeking van gewone loonfacturen van Sodiwe VZW (`BE0413278990`) die via Peppol binnenkomen.
Los van `src/lib/payroll` (opdrachtenlijsten, SEPA, loonbrieven): er wordt niets betaald, klaargezet of aan de bank gekoppeld.

**Stand:** niets is live. Het databasebestand `drizzle/pending/payroll_invoice_booking.sql` is niet toegepast, er is geen
geplande taak, er is geen document ingelezen. Alle tests gebruiken verzonnen facturen, bedragen en rekeningen.

## Wat het doet

Scherm **Loonfacturen boeken** (`/loonfacturen`, beheerder). Per factuur van de vertrouwde afzender:

1. **Document** — exact btw-nummer van de afzender (in de factuur én in het bewaarde originele Peppol-document), ontvangen
   via Peppol met bewaard origineel, één gewone factuur (type 380, geen creditnota), volledig in EUR, binnenlands,
   gericht aan het eigen btw-nummer, bedragen gelijk aan het Peppol-document, te betalen = totaal, alleen 0% en 21%.
2. **Bijlage** — de originele boekhoudbijlage, gevonden als ingesloten PDF in het Peppol-document of door de beheerder
   toegevoegd. Bewaard onder haar inhoudshash (`aankoopfacturen/loonbijlage/<sha256>.pdf`, nooit overschreven) met
   documentnummer en loonperiode. Bij elke controle opnieuw gelezen en de hash opnieuw vergeleken.
   Zonder bijlage wordt uit de factuur alleen **niets** afgeleid.
3. **Divers dagboek** — per afdeling uitgesplitst; elke afdeling moet in evenwicht zijn en kloppen met haar eigen totaal.
   `Totaal (niet boeken)` wordt alleen vergeleken met de som van de afdelingen en nooit meegeboekt.
   Kosten (618/620/621/623) debet, 453/454/455 credit. Datum: laatste dag van de loonperiode.
4. **Aankoopdagboek** — sociale bijdragen (werknemer, werkgever, FBZ) debet 454, bedrijfsvoorheffing debet 453,
   beheerskost debet op de bevestigde kostenrekening (rooster 82), btw debet 411 (rooster 59), totaal credit leverancier.
   Excl., btw en totaal moeten gelijk zijn aan de factuur en het Peppol-document; de drie factuurlijnen en de
   btw-opsplitsing moeten passen. Datum: factuurdatum.
5. **Wat al in de boeken staat** — al een geboekte loonfactuur voor dezelfde loonperiode (tweede factuur), dezelfde
   bijlage al gebruikt, de factuur al in het aankoopdagboek (op id of factuurnummer), loonboekingen uit een andere bron
   in de loonmaand (credit 453/454/455 of debet 618/62x buiten bank-, aankoop- en verkoopdagboek), afgesloten jaar
   (`jaarafsluiting`) of afgesloten kostenmaand.

Slaagt alles, dan boekt `payroll_booking_post` beide dagboeken in één transactie via de bestaande `fin_post_entry`
(bron `loonfactuur`; aankoop `source_ref` = factuur-id, divers `<factuur-id>:divers`). Anders: status **te controleren**
met de redenen, geen boeking, geen terugvaloptie. Herhalen of gelijktijdig proberen geeft dezelfde boeking terug
(rijvergrendeling, vergrendeling per bedrijf+leverancier+periode, unieke indexen).

De databasefunctie controleert zelf opnieuw: ingeschakeld, eigenaar-beheerder van Riory BV, Peppol-factuur, vastgelegde
bijlage, alleen bevestigde rekeningen met ongewijzigde naam, bedragen tegen de factuur, afgesloten periodes en bestaande
boekingen. De aankoopfactuur zelf (status, betaling, lijnen) en de banktabellen worden niet gewijzigd.

## Rekeningkoppeling

Eigen aan dit bedrijf en door de eigenaar te bevestigen: code + omschrijving zoals op de bijlage → soort → eigen rekening.
De codes van het secretariaat zijn niet de eigen rekeningnummers. Bij bewaren legt de databank de naam van elke rekening
vast; wijzigt die naam, wordt de rekening inactief of verdwijnt ze, dan gaat alles naar controle tot de koppeling opnieuw
bevestigd is. Er wordt nooit een rekening aangemaakt of gewijzigd. Een code met een andere omschrijving dan bevestigd
gaat naar controle (bv. een bestaande `621200 Aanvullende sociale bijdragen` wordt niet stilzwijgend gebruikt voor de
werkgeversregel). De leveranciersrekening moet de bestaande centralisatierekening zijn (`fin_active_control_account`:
440000 als die actief bestaat, anders de laagste actieve 440-rekening, bv. 440110).

Te bevestigen bij ingebruikname (voorstel van de eigenaar, niet in code vastgelegd): 453110 bedrijfsvoorheffing,
454000 sociale zekerheid, 455000 nettolonen, 618001 bestuurder, 620200 bedienden, 620300 arbeiders, 621xxx
werkgeverslasten, 623xxx kledij/verplaatsing, 613500 beheerskost (als het rekeningschema dat bevestigt), 411000 btw.

## Aangenomen opmaak van de bijlage (te bevestigen met een echte bijlage)

Er is geen echte bijlage gelezen. `annex.ts` verwacht gepositioneerde PDF-tekst met:

- kopregels `Sociaal secretariaat: … <btw-nr>`, `Werkgever: … <btw-nr>`, `Documentnummer: …`, `Loonperiode: MM/JJJJ`,
  `Factuurnummer: …`, `Factuurdatum: DD/MM/JJJJ`, optioneel `Betaalwijze: Domiciliëring`;
- secties `DIVERS DAGBOEK` en `AANKOOPDAGBOEK`, elk met een kolomkop `Debet` / `Credit`;
- in Divers: `Afdeling <code> <naam>`, regels `<6 cijfers> <omschrijving> <bedrag>`, `Totaal afdeling <code>`;
- `Totaal (niet boeken)` per dagboek.

Elke andere regel, een negatief bedrag, een dubbel gegeven of het woord correctie/regularisatie/rechtzetting → controle.
Wijkt de echte opmaak af, dan boekt de functie niets (alles gaat naar controle) tot de lezer is aangepast en getest.

## Grenzen

- **Niet onbewaakt.** `fin_post_entry` boekt alleen in de sessie van de eigenaar-beheerder. "Automatisch" betekent hier:
  één knop (of per factuur) verwerkt alle nieuwe facturen zonder invoer. Er is geen geplande taak gebouwd; een
  onbewaakte run vraagt een aparte, beoordeelde beslissing over wie dan boekt.
- Domiciliëring wordt alleen getoond als bijlage én Peppol-document (betaalcode 49/59) het zeggen; er wordt niets betaald.
- Geen gelijkheidscontrole tussen 454 credit (Divers) en 454 debet (Aankoop): niet bevestigd dat die altijd gelijk zijn.
- Voorschotten worden alleen herkend via de algemene controle op bestaande loonboekingen in de loonmaand.
- Loonperiode moet in de factuurmaand of hoogstens drie maanden ervoor liggen.

## Voorwaarden voor ingebruikname

1. Echte bijlage en echt Peppol-document van één maand nakijken tegen de aangenomen opmaak; bron van de bijlage bevestigen
   (ingesloten in Peppol of apart aangeleverd).
2. Rekeningkoppeling bevestigen met de echte codes en omschrijvingen; 613500 en 621xxx in het rekeningschema nakijken.
3. `drizzle/pending/payroll_invoice_booking.sql` ongewijzigd toepassen; types laten vernieuwen.
4. Opslag: bevestigen dat de beheerder in bucket `aankoopfacturen` onder `loonbijlage/` mag schrijven en lezen.
5. Eén maand uitgeschakeld meedraaien (alleen "Controleren") en de voorvertoning naast de boeking van de boekhouder leggen.
6. Pas dan inschakelen. Uitschakelen kan altijd; geboekte stukken blijven staan.

## Bestanden

- `src/lib/payroll-booking/` — `annex.ts`, `ubl.ts`, `rules.ts`, `process.ts`, `store.server.ts`, `overview.ts`,
  `payroll-booking.functions.ts`, tests `rules.test.ts`, `booking.db.test.ts`
- `src/components/payroll-booking/PayrollBookingPage.tsx`, `src/routes/_authenticated/loonfacturen.tsx`
- `src/routes/_authenticated/route.tsx` (één menuregel), `src/routeTree.gen.ts` (gegenereerd)
- `src/test/payroll-booking-fixtures.ts`, `src/test/payroll-booking-db.ts`, `src/test/payroll-booking.test.tsx`
- `drizzle/pending/payroll_invoice_booking.sql`
