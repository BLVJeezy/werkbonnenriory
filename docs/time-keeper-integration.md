# Time Keeper Pro → Werkbonnen: pariteit, kloktoegang, agenda en overdracht

Bron: Time Keeper Pro, commit `59da15ae2fb9a1340fdfefa8de1db3db843a34a2` (bijlage, 78 bestanden; alleen broncode, geen gegevens of sleutels). De bijlage is uitgepakt en bestand per bestand vergeleken met `src/lib/tikklok`, `src/components/tikklok` en `src/routes/tikklok.tsx`.

Alles hieronder is **alleen broncode**. Er is niets toegepast op de database, niets gepubliceerd, niemand een recht gegeven, niets verstuurd en geen enkel echt gegeven gelezen.

## 1. Pariteitsmatrix

Status: **gelijk** = bestond al en komt overeen met de bron · **overgenomen** = in deze opdracht uit de bron gehaald · **nieuw** = bestaat niet in de bron, hier gevraagd · **wacht op database** = code staat klaar maar werkt pas na het klaargezette SQL-bestand.

| Bronfunctie | Bron | Bestemming | Status |
| --- | --- | --- | --- |
| Tikklok op toestel, toestelgoedkeuring | `device-*.ts`, `routes/tikklok.tsx` | `src/lib/tikklok/device-*.ts`, `src/routes/tikklok.tsx` | gelijk |
| In/uit met PIN, één open registratie | `clock.functions.ts` | `src/lib/tikklok/clock.functions.ts`, `clock.server.ts` (één opslag: `tk_time_entries`) | gelijk; loopt nu eerst langs de rechtencontrole (wacht op database, valt anders terug op het bestaande gedrag) |
| Aanwezigheid en urenoverzicht beheerder | `admin.functions.ts` | `src/lib/tikklok/admin.functions.ts`, `components/tikklok/admin-screen.tsx` | gelijk |
| Urencorrecties, aanvragen en historiek | `admin.functions.ts`, `hours-history.ts` | zelfde namen onder `src/lib/tikklok/` | gelijk |
| Personeelsdossier, documenten | `hr.functions.ts`, `my-hr-file.tsx` | `src/lib/tikklok/hr.functions.ts`, `components/tikklok/my-hr-file.tsx` | gelijk |
| Document downloaden op de tikklok (verse link per klik) | `staff-document-download.tsx`, `file-download.ts` | `components/tikklok/staff-document-download.tsx`, `src/lib/tikklok/file-download.ts`, `getMyDocumentDownload` | overgenomen; hier strenger: alleen uitdrukkelijk gedeelde documenten, link 60 s |
| Contracten en handtekeningen | `contracts.functions.ts`, `contract-*.ts` | zelfde namen onder `src/lib/tikklok/` | gelijk |
| Berichten aan medewerkers | `hr.functions.ts` | `src/lib/tikklok/hr.functions.ts` | gelijk |
| Verlof en afwezigheden | `hr.functions.ts` | `src/lib/tikklok/hr.functions.ts` | gelijk |
| Ziekte, te laat, niet opgedaagd (incidenten) | `incidents.functions.ts`, `incident-rules.ts` | zelfde namen onder `src/lib/tikklok/` | gelijk; niet opgedaagd verwacht nu 0 uur op een betaalde feestdag (overgenomen) |
| Zelf ziek melden op de tikklok | `report-sickness.tsx` | `components/tikklok/report-sickness.tsx`, `reportMySickness` | overgenomen |
| Overuren per week i.p.v. per dag | `hr.functions.ts` | `src/lib/tikklok/hr.functions.ts` (volgt de instelling per fiche) | gelijk in code; bestaande fiches omzetten is een aparte, niet uitgevoerde stap (§5) |
| Tekort in een afgesloten week: uitleg of uitdrukkelijk van het saldo | `overtime-admin-panel.tsx`, migratie 0014 | `components/tikklok/overtime-admin-panel.tsx`, `src/lib/tikklok/overtime-weeks.ts`, `admin.functions.ts` | overgenomen; wacht op database (`tk_overtime_week_notes`) |
| Verwerkte weken: historiek en heropenen | idem | idem | overgenomen; wacht op database |
| Terugnemen en uitbetalen van overuren, gescheiden, omkeerbaar met historiek | idem | idem (`tk_overtime_adjustments`) | overgenomen |
| Overdracht van saldo, nooit negatief | `hr.functions.ts` | `overtime-weeks.ts` (oudste weken eerst, begrensd op het saldo) | overgenomen |
| Betaalde ziekte en feestdagen verlagen de verwachte weekuren | `hr.functions.ts`, `paid-holidays.ts` | `src/lib/tikklok/hr.functions.ts`, `paid-holidays.ts` | overgenomen |
| Loonberekening en simulatie | `payroll-engine.server.ts`, `payroll-simulation.ts` | `src/lib/tikklok/payroll-engine.ts`, `payroll-simulation.ts` | gelijk |
| Betaalde feestdagen in het loon (uurloners) | `paid-holidays.ts`, `payroll-holidays.tsx`, migratie 0013 | `src/lib/tikklok/paid-holidays.ts`, `components/tikklok/payroll-holidays.tsx`, `payroll.functions.ts` | overgenomen; eigen parameters wachten op database |
| Voorschotten | `salary-advances.ts` | `src/lib/tikklok/salary-advances.ts` | gelijk |
| Agenda, herhaling, melding op de dag | `calendar-rules.ts`, `calendar.functions.ts` | zelfde namen onder `src/lib/tikklok/` | gelijk |
| Verjaardagen (wie ziet wat) | `calendar-rules.ts` | idem | gelijk |
| Herinneringen vooraf, uur, per persoon gelezen, inbox | — | `src/lib/tikklok/notice-rules.ts`, `notices.server.ts`, `notices.functions.ts`, `components/employee-portal/Notices.tsx`, `routes/_authenticated/meldingen.tsx` | nieuw; vooraf/uur/annuleren wachten op database |
| Achtergrondtaken (verjaardagsmail, maandrapport) | `birthday-emails.server.ts`, `monthly-reports.server.ts` | zelfde namen, achter `TIKKLOK_JOBS_ENABLED` | gelijk en ongewijzigd: staat uit tot de overschakeling, dus nooit twee verzenders |
| 'Mag in- en uittikken' per persoon | — | `src/lib/clock-access*.ts`, `components/employee-portal/ClockAccess.tsx` | nieuw; wacht op database |

Niet overgenomen, bewust: de bron heeft een eigen login en eigen beheerscherm; Werkbonnen houdt één login en het bestaande beheer.

## 2. 'Mag in- en uittikken'

- Per medewerker, door de beheerder, onder **Instellingen → Medewerkers uit tikklok**. Los van ploeg, Planning en Marketing: geen van die rechten geeft tikrecht en omgekeerd.
- Standaard **uit**. Zonder beslissing mag niemand met de eigen login tikken.
- Inloggen tikt nooit. Alleen de knoppen Tik in / Tik uit doen dat.
- De database beslist bij elke tik opnieuw (`tk_clock_employee_checked`, `tk_my_clock`): actieve medewerker, eigen identiteit uit de sessie, recht nu geldig (einddag inbegrepen, Belgische tijd). Een ingetrokken of verlopen recht geldt dus ook in een sessie die nog open staat.
- **Open registratie bij intrekken of verlopen**: opnieuw intikken wordt geweigerd, maar die ene open registratie mag de medewerker nog uittikken, zodat er geen uren vast blijven zitten. De beheerder kan bij het intrekken ook kiezen: laten staan, of afsluiten op een tijdstip met verplichte reden. Alles komt in de historiek.
- **Overschakeling in twee aparte stappen**, beide standaard uit:
  1. *Waar wordt er getikt?* Zolang dit op "losse tikklok" staat, weigert de eigen login elke tik. Zo zijn er nooit twee plekken die tegelijk tikken. Omzetten vraagt de getypte bevestiging `OUDE TIKKLOK GESTOPT`.
  2. *Controleert de PIN-tikklok het recht?* Uit = de PIN-tikklok werkt exact zoals vandaag. Aanzetten kan pas wanneer voor elke bestaande tikker (registratie in de laatste 90 dagen) uitdrukkelijk ja of nee is vastgelegd. Die mensen worden als **voorstel** getoond; er wordt niets vanzelf toegekend.
- Omschakelen sluit geen registraties af en trekt niets in.

## 3. Agendameldingen

- Alleen in de app. Geen mail, sms of pushbericht, en geen nieuwe geplande taak.
- Per agenda-item instelbaar: melding op de dag (bestond), herinnering 1/2/7/14 dagen vooraf, optioneel een beginuur met herinnering 15/30/60/120 minuten vooraf.
- Voor wie: één medewerker (standaard alleen voor die persoon) of iedereen. De bestaande regels voor verjaardagen zijn ongewijzigd.
- **Items zonder uur**: zichtbaar vanaf 00:00 Belgische tijd van de betrokken dag, dus bij het eerste openen van de app die dag. **Items met uur**: omgerekend met zomer- en winteruur; een uur dat niet bestaat (02:30 in maart) schuift naar 03:30, een dubbel uur (oktober) telt de tweede keer.
- Gelezen wordt één keer bewaard per medewerker, per datum van het item en per herinnering. Bevestigen op één toestel haalt de melding ook op het andere weg (bij terugkeren naar de app en elke minuut). Twee keer tegelijk bevestigen geeft één regel.
- "Later" sluit de pop-up zonder te bevestigen; de melding blijft in **Meldingen** staan en de pop-up komt niet in een lus terug.
- Meldingen laden apart van het tikken; een fout daar blokkeert nooit Tik in / Tik uit.
- Wijzigen: een nieuwe datum of herinnering geldt als nieuwe melding; wat al gelezen is blijft in de historiek. Annuleren kan voor één dag van een herhaling of voor het hele item; openstaande meldingen verdwijnen dan.
- **Gedeelde tikklok vóór de PIN**: toont alleen meldingen van vandaag die voor iedereen bedoeld zijn. Persoonlijke items en herinneringen vooraf komen daar nooit, alleen na de eigen PIN of eigen login.

## 4. Overdracht van gegevens (alleen proefrun)

De tellingen die je doorgaf (bron 5 medewerkers / 210 registraties waarvan 2 open / 10 correcties / 1 document; Werkbonnen 5 / 177 / 0 open / 7 / 0) zijn niet nagekeken en zijn geen belofte dat er 33 regels bijkomen: dat zegt alleen de proefrun.

`scripts/tikklok-reconcile.ts` (regels in `src/lib/tikklok/reconcile.ts`) vergelijkt twee **lokale exportbestanden** en schrijft een rapport. Het heeft geen databaseverbinding, geen schrijfmodus, leest geen omgevingsvariabelen en weigert bestanden binnen het project of een bestaand rapport.

```text
bun scripts/tikklok-reconcile.ts --source bron.json --target werkbonnen.json \
    --crosswalk koppeling.json --files paden.json --out rapport.json
```

Regels:
- Rijen worden herkend op hun vaste id (of natuurlijke sleutel), nooit op inhoud.
- Een medewerker wordt gekoppeld bij hetzelfde id of door een uitdrukkelijke keuze in `koppeling.json`. Dezelfde naam is alleen een **voorstel om na te kijken**. Twee bronmedewerkers op één fiche wordt geweigerd.
- Een rij die al bestaat met andere inhoud wordt gemeld en **nooit overschreven**.
- Tijdstippen worden letterlijk overgenomen, niet verschoven.
- Overlappende registraties en een tweede open registratie blokkeren. Voor elke open registratie is een keuze nodig (overnemen als open, of overslaan); best eerst uittikken in de oude tikklok.
- Logins van de oude tikklok worden niet overgenomen. Verwijzingen naar zo'n login (wie corrigeerde, wie keurde goed) krijgen een gekozen login van Werkbonnen of blijven leeg, en staan in het rapport.
- Een document komt alleen in het plan als het bestand al in de private opslag van Werkbonnen staat (`paden.json`). De tool kopieert geen bestanden.
- Toesteltokens en mailwachtrijen komen nooit over (anders dubbele mails).
- Een tweede run over het resultaat vindt niets nieuws.
- Het rapport bevat alleen id's, aantallen en minuten per medewerker: geen namen, lonen, teksten of pincodes.

Bewaar exports, koppeling en rapport buiten het project, en hou een eigen back-up van beide exports vóór elke latere echte overname.

## 5. Klaargezette databasebestanden (geen enkele toegepast, geen journal)

In deze volgorde, na `employee_portal.sql` en `employee_role_grants.sql`:

1. `drizzle/pending/timekeeper_parity.sql` — weeknotities bij overuren, parameters voor feestdagloon. Zet alleen de standaard voor **nieuwe** fiches op wekelijks.
2. `drizzle/pending/employee_clock_access.sql` — tikrecht per medewerker, historiek, de twee schakelaars, bewaakte tikfuncties.
3. `drizzle/pending/employee_agenda_reminders.sql` — herinneringen per agenda-item.
4. `drizzle/pending/timekeeper_weekly_overtime_switch.sql` — **apart en pas na controle**: zet bestaande fiches op wekelijks, zoals de bron deed. Dit verandert bestaande saldi; het bewaart eerst de oude waarde.

Zolang 1–3 niet zijn toegepast: PIN-tikklok, bestaande agenda en loon werken zoals voorheen; de nieuwe onderdelen melden "nog niet geactiveerd" en veranderen niets.

## 6. Voorwaarden vóór een echte overschakeling (niet uitgevoerd)

1. Een aparte release maken met alleen de gewenste wijzigingen (zie `docs/release-manifest.md`).
2. De SQL-bestanden toepassen via de gewone migratieweg, types vernieuwen, en de geïsoleerde tests opnieuw draaien.
3. Op een testomgeving: inloggen als twee testmedewerkers, toekennen/intrekken terwijl ze ingelogd zijn, PIN-tikklok, meldingen op twee toestellen.
4. Export van beide systemen, proefrun, koppeling nakijken tot het rapport geen open punten heeft. De oude tikklok blijft al die tijd gewoon werken.
5. Per bestaande tikker ja of nee vastleggen.
6. Op een rustig moment: open registraties in de oude tikklok afsluiten, oude tikklok stoppen, laatste export + proefrun, gegevens overnemen (aparte, nog te bouwen en te keuren stap), dan pas "Werkbonnen wordt de tikklok", daarna PIN-controle aanzetten en als laatste `TIKKLOK_JOBS_ENABLED` aanzetten zodat er één verzender is.
7. Wekelijkse overuren voor bestaande fiches: apart beslissen na vergelijking van de saldi.

## 7. Niet gebouwd of niet nagekeken

- De echte overname (schrijven) van gegevens: bewust niet gebouwd; alleen de proefrun.
- Geen test met een echte login, echte database, echte bestanden of het gepubliceerde platform.
- De schermtests bootsen de servertransport na; de databasetests draaien op een wegwerpdatabase in het geheugen met verzonnen personen.
- Gelijktijdigheid is getest binnen één verbinding en met dubbele aanvragen, niet met meerdere echte verbindingen voor het tikrecht.
- De formules voor overuren en feestdagloon zijn tegen de meegeleverde brontests gezet; ze zijn niet vergeleken met echte loonstroken.

## 8. Wat er gedraaid is (1 december 2026, alleen verzonnen personen)

- Volledige testreeks: 183 bestanden geslaagd, 1 opt-in reeks overgeslagen; 1290 tests geslaagd, 3 overgeslagen. Na de laatste aanpassing aan de proefopstelling zijn de betrokken 25 bestanden (246 tests) opnieuw geslaagd.
- `src/lib/clock-access.db.test.ts` (19, wegwerpdatabase met alle klaargezette bestanden): standaard geweigerd, alleen beheerder, per persoon, open registratie bij intrekken/verlopen, inactief, overschakeling, PIN-compatibiliteit, herinneringen en dubbele leesbevestiging.
- `src/lib/tikklok/overtime-weeks.test.ts`, `paid-holidays.test.ts`, `payroll-simulation.test.ts`, `document-download.test.ts`: de brontests, aangepast aan de `tk_`-namen.
- `src/lib/tikklok/notice-rules.test.ts` (17): doelgroep, herhaling, zomer/winteruur, annuleren, gedeelde tikklok.
- `src/lib/tikklok/reconcile.test.ts` (14) en de opdrachtregel met twee verzonnen bestanden.
- `src/test/clock-and-notices.test.tsx` (13) en `src/test/employee-portal.test.tsx`: schermen op gsm-breedte.
- Browser, afgeschermde proefopstelling op 390×844 en 1280×1800 met het echte inlogscherm en de echte schermen tegen de wegwerpdatabase, alle externe aanvragen geblokkeerd: inloggen tikt niet in → pop-up met 2 meldingen → Later → inbox → beheerder staat toe → overschakelen met getypte bevestiging → Tik in → intrekken met open registratie → alleen nog Tik uit → tweede medewerker ziet geen tikknop en geen persoonlijk item van de eerste.

Niet gedraaid: de PIN-tikklok en het agendaformulier in de browser (alleen door de opbouwcontrole en de databasetests gedekt), twee toestellen tegelijk in de browser (wel in de databasetest), en de productielader van de meldingen (`notices.server.ts`): de proefopstelling leest dezelfde tabellen met eigen SQL en gebruikt de echte regels.
