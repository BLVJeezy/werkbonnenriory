# Time Keeper Pro re-integration — source-only

Done in source (see docs/time-keeper-integration.md): parity audit and port, per-employee clock access, agenda reminders with inbox, dry-run reconciliation, tests, release manifest.

Open, waiting on the owner (nothing here may be done without explicit approval):
- [ ] Apply the pending SQL files in the documented order — waits on release approval.
- [ ] Exports of both systems + reviewed crosswalk for the dry run — waits on the owner's exports.
- [ ] Build and review the real (writing) import after a clean dry run — waits on the dry-run result.
- [ ] Decide per existing employee whether weekly overtime replaces daily — waits on the owner's balance check.
- [ ] Staging check with test logins, then cutover of the old clock — waits on a staging environment.

# Loonbetalingen — source-only

Done in source (docs/payroll-intake.md): admin page, order-list reader, versions/duplicates, pain.001.001.09 per list, own payslips, mail intake rules (off).

Open, waiting on the owner:
- [ ] Staging: apply payroll_intake.sql and create the private bucket — waits on release approval.
- [ ] First real order lists and payslips reviewed by hand — waits on the owner's files.
- [ ] Worker-number links and the confirmed paying account — waits on the owner.
- [ ] Read-only connection of info@riory.be, then switching the intake on and adding a scheduler — waits on the connection and approval.
- [ ] Confirm with a real BNP statement how the transfers are shown — waits on the first real upload by the owner.

# B4 — klantmailvoetteksten
- [x] Nieuwe klantmails aangesloten op het bedrijfsprofiel; afzenders, logo, naam, btw en oude documenten behouden.
- [x] Alle bestaande referenties exact vergeleken; contactgegevens, bijlagen en het factuurmailadres getest (1736 tests geslaagd).
- [x] Aangemeld mailvoorbeeld gecontroleerd met een tijdelijke testbeheerder (niet het account van de eigenaar): adres, contactgegevens en Riory-logo correct geladen, geen runtimefouten. Geen concept opgeslagen, geen mail verstuurd, geen oude documenten gewijzigd; tijdelijke beheerrechten verwijderd.
