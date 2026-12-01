# Time Keeper Pro re-integration — source-only

Done in source (see docs/time-keeper-integration.md): parity audit and port, per-employee clock access, agenda reminders with inbox, dry-run reconciliation, tests, release manifest.

Open, waiting on the owner (nothing here may be done without explicit approval):
- [ ] Apply the pending SQL files in the documented order — waits on release approval.
- [ ] Exports of both systems + reviewed crosswalk for the dry run — waits on the owner's exports.
- [ ] Build and review the real (writing) import after a clean dry run — waits on the dry-run result.
- [ ] Decide per existing employee whether weekly overtime replaces daily — waits on the owner's balance check.
- [ ] Staging check with test logins, then cutover of the old clock — waits on a staging environment.
