# Lovable-facturen uit yordi@riory.be → Aankoopfacturen (concept)

Status: **alleen broncode**. Niets is ingelezen, niets is gekoppeld, de databasewijziging is niet toegepast, er is geen geplande taak. De meest recente echte factuur is **niet** geïmporteerd.

## Wat het doet
- Leest alleen de mailbox die de koppeling zelf als `yordi@riory.be` meldt (eigen koppelplek `microsoft_outlook_yordi`, los van Info, Boekhouding en afspraak). Een andere account wordt bij het koppelen geweigerd en weer losgekoppeld.
- Mail telt alleen mee als: exact goedgekeurde afzender (door de eigenaar ingevuld, niets staat vooraf ingevuld), onderwerp `Your receipt from Lovable Labs Incorporated #…` (geen Re:/FW:, nieuws, forecast of support), en de afzendercontrole in de mailkop (`Authentication-Results`) aanwezig en geslaagd voor het domein van de afzender. Ontbreekt die kop: geweigerd.
- Alleen de bijlage `Invoice-<nummer>.pdf` (echte PDF, max. 10 MB) wordt gedownload. `Receipt-…pdf`, de mailtekst en links worden nooit geopend.
- De PDF zelf moet kloppen: Lovable Labs Incorporated, de bedrijfsnaam en het btw-nummer uit de instellingen, factuurnummer gelijk aan de bestandsnaam, datum, euro, en netto + btw = totaal. Anders: niet overgenomen, met reden in de lijst. Dollars worden nooit omgerekend.
- Btw exact zoals gedrukt. Bij "reverse charge" blijft de btw 0; er wordt geen 21% bijgeteld en niets geboekt. "Btw verlegd" en "al betaald" verschijnen alleen als aanwijzing bij de controle.
- Het concept komt via de bestaande inname (`ingest_purchase_document`) in Aankoopfacturen met status "te controleren": niet geboekt, niet betaald, niet in een SEPA-bestand. Eén originele PDF in de bestaande private opslag (`aankoopfacturen`), pad = inhoudshash.
- Dubbels: zelfde bijlage, zelfde bestand (SHA-256), zelfde factuurnummer bij een leverancier met "lovable" in de naam in Aankoopfacturen (ook betaald) en in de boekhouding (ook oude Simpla-invoer). Zelfde nummer met ander bestand = "Nakijken", geen tweede concept. Alles achter één slot, dus gelijktijdige kopieën geven één concept.
- De bestaande inlezing uit boekhouding@riory.be en Peppol is niet gewijzigd.

## Nog nodig om het echt te laten werken (in deze volgorde)
1. Database: `drizzle/pending/vendor_invoice_intake.sql` toepassen (nieuwe tabellen en functies; wijzigt geen bestaande). Tot dan toont Aankoopfacturen het paneel niet.
2. Publiceren van deze broncode (zie `docs/release-manifest.md` voor de andere nog niet gepubliceerde blokken).
3. Als beheerder op Aankoopfacturen → "Lovable-facturen uit yordi@riory.be": mailbox koppelen door aan te melden met yordi@riory.be. Gevraagde rechten: `User.Read`, `Mail.Read` (+ aanmelden/`offline_access`). Geen verzenden, geen wijzigen. Niet getest of de koppeling met alleen deze rechten wordt aanvaard.
4. Afzender, bedrijfsnaam en btw-nummer invullen, "Terugkijken vanaf" kiezen (hoogstens 400 dagen, standaard 35), aanzetten en "Nu nakijken". Zo komt ook de meest recente factuur binnen.
5. Pas daarna, als het automatisch moet: een geplande aanroep van `POST /api/public/aankoopfacturen/lovable` (zelfde beveiliging als de bestaande geplande inlezing). Bestaat nu niet.

## Niet geverifieerd
- De echte opmaak van een Lovable-factuur: de lezer is gebouwd op een zelfgemaakte PDF in de gebruikelijke opmaak (Invoice number / Date of issue / Bill to / Subtotal / Total / Amount due). Wijkt de echte af, dan wordt ze geweigerd met een reden, niet fout overgenomen.
- Of Outlook de `Authentication-Results`-kop voor deze mails meelevert; zo niet, dan wordt alles geweigerd (`authentication_missing`).
- Echte mailbox, koppeling, opslag en het scherm in de browser met een beheerder.

## Bestanden
`src/lib/vendor-invoice/{rules.ts,vendor-intake.server.ts,vendor-connection.server.ts,vendor-intake.functions.ts,vendor-invoice.test.ts}`, `src/components/VendorInvoiceIntake.tsx` (+ test), `src/components/MailboxConnect.tsx` (één koppelknop erbij), `src/routes/_authenticated/aankoopfacturen.tsx` (paneel getoond), `src/routes/api/public/aankoopfacturen/lovable.ts`, `src/test/vendor-invoice-fixtures.ts`, `drizzle/pending/vendor_invoice_intake.sql`.
