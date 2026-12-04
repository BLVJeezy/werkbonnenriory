# Releasemanifest — wat in de editor staat en niet gepubliceerd is

Publiceren vanuit de editor neemt **alles** hieronder mee. Voor een afzonderlijke release moet er een aparte tak komen met alleen de gewenste blokken. Niets hiervan is in deze opdrachten gepubliceerd.

| Blok | Commits | Database | Los uit te brengen? |
| --- | --- | --- | --- |
| Reden bij 'Niet meer nodig' | `05a7f5c`, `9badb1f` | migratie 0182 is al toegepast | ja; de gepubliceerde versie wacht hierop |
| SEPA: aparte boeking per overschrijving | `e457439` | geen | ja |
| Afschrijving bij aankoopcontrole (3 categorieën) | `b545c01`, `fda14b5` | geen | ja |
| Totalen aankoopfactuur herrekenen | `ddc5067` | geen | ja |
| Medewerkersportaal 'Mijn werk' | `9274f78`, `ff98ea5` | `drizzle/pending/employee_portal.sql` (niet toegepast) | ja, basis voor de twee volgende |
| Tijdelijke Planning-rol | `044d8ed`, `3cf10ae` | `drizzle/pending/employee_role_grants.sql` (niet toegepast) | alleen samen met het portaal |
| Time Keeper Pro: pariteit, tikrecht, agendameldingen, proefrun | `1c3d0e1`, `55e6bae` en de afsluitende commit van deze opdracht | `timekeeper_parity.sql`, `employee_clock_access.sql`, `employee_agenda_reminders.sql`, `timekeeper_weekly_overtime_switch.sql` (geen toegepast) | alleen samen met portaal en Planning-rol |
| Loonbetalingen: opdrachtenlijsten, SEPA per lijst, eigen loonbrieven | `47cd789` en de afsluitende commit van die opdracht (`git diff 10221be..HEAD`) | `drizzle/pending/payroll_intake.sql` + private bucket `payroll-private` (geen van beide toegepast) | alleen samen met het portaal; zie `docs/payroll-intake.md` |
| Lovable-facturen uit yordi@riory.be als concept | commit van deze opdracht (`git log --grep 'Lovable-facturen'`) | `drizzle/pending/vendor_invoice_intake.sql` (niet toegepast) | ja, los van de andere blokken; zie `docs/vendor-invoice-intake.md` |
| Loonfacturen boeken (sociaal secretariaat, Peppol) | `9c2fd8d` + verharding + lezer op gemeten posities (door de eigenaar bevestigd op het eigen voorbeeld) + factuurlijnen gesplitst, zelfde-factuurregel, melding "al geboekt" (`git log --grep 'Loonfacturen'`; echte Peppol-XML niet gezien); route `/api/public/cron/loonfacturen` niet ingepland | `drizzle/pending/payroll_invoice_booking.sql` (niet toegepast) | ja, los van de andere blokken; staat uit; exacte bestanden, regels in gedeelde bestanden en uitrolontwerp: `docs/payroll-invoice-booking-patch.md` |
| Bedrijvenpilot `/bedrijven` (andere bedrijven, eigen backend en login) | `git log --grep 'Bedrijvenpilot'` | `drizzle/pending/bedrijven_pilot.sql` — hoort in een **apart** pilotproject, nooit op de bestaande database (weigert zichzelf daar) | ja, volledig los; staat dicht zonder pilotinstellingen; los artefact via `bun run bedrijven:build` (`src/bedrijven-app`, zonder de bestaande app erin); bestanden en stappen: `docs/bedrijven-pilot.md` |

Het laatste blok is `git diff 3cf10ae..HEAD`. Details, volgorde en voorwaarden: `docs/time-keeper-integration.md` en `docs/employee-portal-release.md`.
