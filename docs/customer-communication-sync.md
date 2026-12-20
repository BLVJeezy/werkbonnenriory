# Automatische klantcommunicatie (tab Communicatie)

Status: gebouwd in een draft, **niets staat aan**. Geen echte mailbox of Telavox-lijn is geraadpleegd; alle tests gebruiken
verzonnen gegevens.

## Wat het doet

In de klanttab **Communicatie** (alleen beheerder) staat een tijdlijn met zakelijke mails en gesprekken van die klant.
Van een mail worden alleen afzender, ontvangers, onderwerp, tijdstip en de link naar Outlook bewaard; nooit inhoud of
bijlagen. Handmatige opnames en hun logboek (`customer_communications`) zijn ongewijzigd.

## Dekking: wat wel en niet gevolgd wordt

- **Mail**: alleen de mappen **Postvak IN** en **Verzonden items** van de toegelaten zakelijke mailboxen van het eigen
  bedrijf (voor Riory info@, afspraak@ en boekhouding@). Niet: submappen, archief, verwijderde items, concepten, privé- of
  persoonlijke mailboxen.
- Een mail die **vóór de controle** uit Postvak IN verdwijnt (regel, archief, of de afspraakmail die na inplannen naar
  "Uitgevoerd" gaat) komt niet in de tijdlijn. De controle loopt elk uur; de afspraakmails worden dagelijks om 05:00
  ingelezen en pas bij inplannen verplaatst, dus in de praktijk is de mail dan al gezien. Dit is geen garantie.
- Een mail die al in de tijdlijn staat en later verplaatst of verwijderd wordt, blijft staan met de vermelding
  "In Outlook verplaatst of verwijderd".
- Dezelfde mail in twee mappen of twee mailboxen van het bedrijf komt één keer in de tijdlijn (vast bericht-id).
- **Telavox**: geblokkeerd, zie hieronder.

## Koppelen: alleen via een bevestigd contactgegeven

Tabel `customer_contact_mappings`: klant, soort (mail/telefoon), genormaliseerde waarde, herkomst, `valid_from`,
`valid_until`. Een mail of gesprek wordt alleen gekoppeld als op dat tijdstip precies één koppeling geldig was.

- **Per klant**: de beheerder bevestigt een adres of nummer dat op de fiche staat, bij geen andere klant en bij geen
  syndicus. Geldig **vanaf het moment van bevestigen**, nooit met terugwerkende kracht.
- **Eenmalig, met aantoonbare herkomst** (knop in "Beleid en bronnen", alleen mailadressen): de klant meldde zich met dat
  adres aan in het klantportaal (geldig vanaf de aanmaak van dat portaalaccount), of een **betaalde** factuur van die
  klant werd naar dat adres verstuurd (geldig vanaf de oudste verzenddatum). Telefoonnummers hebben geen zulke herkomst.
- Wijzigt het gegeven op de fiche, dan sluit de koppeling vanzelf. Een waarde die ooit aan een andere klant gekoppeld
  was, wordt nergens meer automatisch gekoppeld. Een bericht met adressen van twee klanten wordt overgeslagen.
- De database toetst de koppeling opnieuw bij het bewaren; de server kan dus geen gebeurtenis bewaren zonder geldige
  koppeling van precies die klant.
- Ouder ophalen (uitdrukkelijk, per bron, hoogstens 90 dagen mail / 120 dagen gesprekken) koppelt alleen wat binnen de
  geldigheid van een koppeling valt. Zonder enige bevestigde koppeling wordt geen aanbieder geraadpleegd.

## Telavox: geblokkeerd tot de lijn bewezen is

De officiële specificatie (developer.telavox.com/api/spec/capi, v1.1.0, 144 paden, gelezen 20 dec 2026; host
`home.telavox.se/api/capi`) biedt geen bewerking die zegt bij welke gebruiker, toestel of nummer een sleutel hoort:

- `/v1/extensions/users/me/...` biedt alleen gesprekshistoriek, opnames, transcripties, profielen, bellen, ophangen en
  sms. Historiek en opnames geven echte gespreksgegevens terug en geen eigen nummer.
- `/v1/extensions/users` en `/v1/extensions/users/{user}` geven wel `fixedNumber.e164Number`, maar voor elke gebruiker
  die de sleutel kan zien, zonder aan te duiden welke de sleutel zelf is.

Daarom geeft `telavoxIdentity` (in `communication-telavox.server.ts`) altijd "niet bewezen" terug zonder een aanvraag te
doen, en blijft elke Telavox-bron dicht: controleren, synchroniseren én beluisteren. Een werkende sleutel of een ingevuld
nummer verandert daar niets aan.

Wat nodig is om dit te openen (één van beide, door Telavox schriftelijk of in de documentatie bevestigd):

1. Een gedocumenteerde bewerking die voor de sleutel zelf het eigen toestel met zijn E.164-nummer teruggeeft. Die komt
   dan in `telavoxIdentity`; de rest (vergelijken met de toegelaten lijn, vingerafdruk van de sleutel, intrekken bij
   wijziging) is gebouwd en getest.
2. Of een door Telavox geleverde export of webhook van gesprekken die aantoonbaar beperkt is tot één zakelijk nummer.
   Dat vraagt een nieuwe bron; de bestaande koppel- en bewaarregels blijven gelden.

## Opnames

`recording_ref` is voor de browser niet leesbaar en `communication_recording_access` is alleen voor de server. De
serverfunctie controleert zelf (als de aangemelde gebruiker: beheerder, eigen bedrijf, gesprek, bron, bewaartermijn,
beleid) én vraagt de database om een onafhankelijke beslissing; beide moeten toestaan. Elke poging, ook een geweigerde,
staat in `communication_event_audit`, net als wat er daarna bij de aanbieder gebeurde. De audio wordt begrensd ingelezen
(20 MB, afgebroken tijdens het lezen), alleen `audio/mpeg`, zonder cache, en nooit bewaard.

## Geplande controle

Beheerde planning **`communicatie-sync`**, elk uur op minuut 17 (24 keer per dag), naar
`POST /api/public/cron/communicatie`, beveiligd met `authenticateCronRequest` zoals de andere geplande routes. De planning
zit in de draft en start pas op de app nadat de draft is geaccepteerd.

De route is uit zichzelf inert: één lezing van `communication_sync_settings`; heeft geen bedrijf een beleid, dan stopt
ze daar (`inert: true`). Voor een bedrijf wordt pas een aanbieder geraadpleegd als automatisch koppelen aan staat, er
een bewaartermijn is, de bron gecontroleerd en toegelaten is en er minstens één bevestigd contactgegeven bestaat.

## Eenmalig in te stellen (na accepteren en publiceren)

Geen van deze stappen is uitgevoerd. Er is daarna geen terugkerend handwerk.

1. Draft accepteren en publiceren. De opslag en de planning komen mee; gegevens uit de draft niet.
2. Nakijken dat info@, afspraak@ en boekhouding@ elk gekoppeld zijn door een beheerder van het bedrijf.
3. Klant → Communicatie → **Beleid en bronnen**: mailboxen aanvinken, bewaartermijn invullen, **Beleid opslaan**.
4. **Adressen met bewijs bevestigen** (eenmalig); verdere adressen en alle telefoonnummers per klant bevestigen.
5. **Verbindingen controleren** (leest geen mail: alleen wie de mailbox is en of de twee mappen bereikbaar zijn).
6. **Aanzetten**. Optioneel per bron "Eenmalig ouder ophalen vanaf".
7. Telavox: pas na het bewijs hierboven. De sleutel hoort dan als `TELAVOX_CAPI_TOKEN` bij de geheimen van het project,
   nooit in de chat.

## Niet getest

Outlook en Telavox zijn niet echt aangesproken: het echte gedrag van Microsoft Graph (delta, vaste id's, beperkingen)
en van de beheerde planning na accepteren is niet gezien. De gekoppelde mailboxen zelf zijn niet nagekeken.
