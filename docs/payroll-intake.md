# Loonbetalingen: order lists, SEPA file per list, own payslips — source only

Baseline: `10221be` (employee portal + Planning role + Time Keeper integration). This block is `git diff 10221be..HEAD`. Nothing was applied to the database, published, connected, sent or uploaded to a bank. No real mail, payroll PDF, IBAN, personal record or password was read; every test uses fictional documents drawn in the test code.

## What exists in source

### 1. Page "Loonbetalingen" (admin only, under Facturatie & Boekhouding)
- Upload of `Opdrachtenlijst_….pdf` and `Loonbrief_….pdf` (other names, Loonstaat, ZIP, HTML are refused).
- History of every list: period and kind (chosen at review), run number, version, received date, exact count and total in cents next to the list's own footer, status, blockers, original (one-minute link, logged), created files.
- Review dialog: each payment with masked IBAN, the remittance as printed and as it will be written, a kind per row (Loon / Bestuurdersvergoeding / Andere — nothing is assumed to be salary), reader remarks, and approval where the owner retypes period, count and total.
- "SEPA-bestand aanmaken" per list, enabled only for the current, approved version. The dialog asks the execution date, the last four characters of the approved Riory account and an explicit confirmation.
- Older versions stay visible and get no new file.
- Payslip section: held documents with the reason, worker numbers to link, shared payslips with revoke.
- Settings: employer number, paying account (confirmed explicitly, shown masked), intake status.

### 2. Reading an order list
`src/lib/payroll/order-list.ts` — a state machine over positioned PDF text (`pdf-pages.server.ts`), with column positions taken from each page's own header. It reads title, Opdrachtgever, Nr.uitbetaling, payer IBAN/BIC, the three-line payments (wrapped names included) and the footer total and count. The print stamp is never used as a date. Anything that does not fit becomes a remark; nothing is dropped. A list with a missing total or count, a mismatch, an invalid IBAN, an unreadable line or no text stays in review and cannot get a file. Only identical rows and "replaces an earlier version" can be accepted by the owner.

### 3. Versions and duplicates (`payroll_ingest_order_list`)
- Same file (content hash) → nothing new.
- Other file, same instructions (business fingerprint over run, payer and every row) → no second list; recorded as a duplicate copy.
- Same run, changed instructions → new version in review; the previous one becomes "Vervangen" and ineligible.
- Serialised per run with a transaction lock, so two simultaneous imports give one list.

### 4. SEPA file (`src/lib/payroll/pain001-09.ts`)
- pain.001.001.09, Febelfin standard credit transfer v1.3 (https://files.febelfin.be/XML/Febelfin-Standard-credit-transfer-pain.001.001.09-XML-2025-v1.3-EN.pdf).
- `<BtchBookg>false</BtchBookg>` in every `PmtInf`, before `NbOfTxs`; `SvcLvl` SEPA; `ChrgBr` SLEV; `<ReqdExctnDt><Dt>`; `BICFI`; `CtgyPurp` SALA only on the group whose rows were all confirmed as salary — other confirmed rows get their own group without it and keep the list's text.
- Integer cents throughout; real calendar date; IBAN mod 97 and country length; names and remittance are never truncated (too long = refused).
- Remittance: `/A/ Betaling loon` is treated as the Sodiwe wrapper, not as a Belgian structured communication; generic salary text becomes `Loon <maand> <jaar>`; a genuine `+++…+++` reference is kept exactly as a structured reference.
- References: `LOON-<list key>-V<version>-R<row>`; no worker number, name or amount.
- One file per list and per reviewed execution (date + account), stored in the database row. A repeat, also a simultaneous one, returns the first file byte for byte, with a warning and an audit line. After "noted as submitted" no new file without an explicit reasoned exception; a corrected version cannot get a file while an earlier version is noted as submitted.
- No bank call, no payable, no posting, no paid status anywhere. "Submitted" is a manual note.
- The supplier SEPA export (`src/lib/pain001.ts`) is untouched.

### 5. Payslips
- `src/lib/payroll/payslip.ts` decides per page: employer number + worker number on the same line and one period. A director fee ("VERGOEDING BESTUURDERS") inside a Loonbrief file, a Loonstaat, a page without identity, two identities or periods on one page, interleaved people, an impossible period or no text → the whole document is held and shared with nobody.
- A batch is cut into one fresh PDF per person (no title, author or attachments of the batch).
- Sharing needs the owner's confirmed link "worker number → employee" for Riory's employer number. Never by name or e-mail. A number cannot silently move to another person. Payslips of another employer number or from a mail without sender proof stay held.
- Employee side: Mijn documenten → Loonbrieven, per year, current and superseded versions shown as such, Bekijken and Downloaden. The database derives the employee from the session; a foreign ID returns nothing; the storage policy checks the same rule again when the one-minute link is signed. Responses are `no-store`.
- Not on the shared kiosk, not for crew logins, not through Planning, Marketing or the general document sharing.
- No national number, wage or pay figure is stored; audit details hold no names, accounts or amounts.

### 6. Mail intake (off, not connected)
- `intake-rules.ts`: exact approved sender, subject family + customer reference, the mailbox the connection itself reports, no forwarded or reply copies, sender authentication (a failed or foreign result is refused; missing proof is accepted for review only, never auto-shared), the two PDF families only, real PDF bytes, size limit.
- `payroll-mail.server.ts`: read-only run with a bounded backfill (45 days), 48 h overlap, immutable message and attachment IDs, content hash, checkpoint that only moves after a message is fully recorded, and a status that is a code plus counters.
- A Microsoft Graph source is written but **used nowhere**: the existing Info connection can also send mail, and a dedicated read-only connection of info@riory.be does not exist. There is no button, route or scheduler that runs the intake. Manual upload is the working path.

## Formal delivery is unchanged
The app copy is an extra. The social secretariat keeps delivering and archiving the official payslips. Switching an employee off closes the portal for that person (including these copies); it does not touch the formal archive, through which a former employee keeps access. Background on valid electronic employment documents: https://werk.belgie.be/nl/themas/arbeidsovereenkomsten/sluiten-van-de-arbeidsovereenkomst/hoe-een-geldige-2 . Former employees get no access to the rest of the portal.

## Evidence (1 December 2026, fictional data only)
- `src/lib/payroll/payroll-rules.test.ts` (32): IBAN, cents, remittance, the reader on real generated PDFs (shifted columns, wrapped names, accents, several pages, missing/mismatching footer, duplicates, unplaceable line, no text), payslip decisions incl. every negative case, page cutting without batch metadata, mail rules.
- `src/lib/payroll/pain001-09.test.ts` (19): version 09, counts and control sums, BtchBookg in every block, SALA scope, element order, byte-identical output, refusals.
- `src/lib/payroll/payroll.db.test.ts` (29, throwaway in-memory database with the pending SQL): deny by default for every account type, no direct writes, versions and duplicates incl. simultaneous import, review gates, one file per configuration incl. simultaneous requests, freeze, submitted/exception, payslip visibility, ID swap, storage rule, crosswalk conflicts, revocation, inactive employee.
- `src/lib/payroll/payroll-flow.db.test.ts` (17): generated PDF → reader → database → SEPA file → own payslip, and the mail run with a fake mailbox (off by default, wrong mailbox, look-alikes, only two families, no duplicates, unproven sender held).
- `src/test/payroll.test.tsx` (10): admin page and Loonbrieven at phone width.
- Official ISO schema `pain.001.001.09.xsd` (iso20022.org, sha256 `de038b37…fda24`): four generated files validate with xmllint, including the two downloaded in the browser run.
- Browser, sealed fixture at 390×844 and 1280×1800 with the real login page and real screens against the in-memory database, external requests blocked: account confirmed → four files uploaded → wrong control total refused → approved → file downloaded → repeat byte-identical with warning → worker numbers linked → employee A downloads a 2-page file with only A's number, B a 1-page file with only B's → B's ID used by A refused → admin page closed to an employee → employee without payslips sees none.
- Full suite: see chat.

## Not verified
- No real order list or payslip was read: the reader is built from the described layout and tested on generated look-alikes. The first real files must go through review before the reader is trusted.
- No real mailbox, Graph call, storage service, signed link, login or published Worker. PDF reading on the published runtime is unverified.
- How BNP shows the transfers on statements, and whether the bank accepts the file, can only be confirmed with a real upload and statement. The file asks for separate booking; the bank, the contract and user rights decide.
- Bank payee verification happens at the bank; a valid checksum proves nothing about who owns an account.
- The Febelfin PDF itself could not be parsed here; the structure follows the ISO schema and the Febelfin element rules named above.

## Prerequisites before any use (none done)
1. A separate release branch with only the wanted blocks (`docs/release-manifest.md`).
2. On staging first: apply `employee_portal.sql`, then `drizzle/pending/payroll_intake.sql`; create the private bucket `payroll-private` with the storage tool (PDF only, 15 MB); regenerate types; rerun the tests.
3. Owner enters employer number and paying account and confirms the account.
4. Owner links each worker number to an employee from the payroll file, never from a name.
5. Review the first real lists and payslips by hand; compare the first generated file with the bank's acceptance and a real BNP statement before relying on the statement wording.
6. Only then, optionally: a dedicated read-only connection of info@riory.be, approved sender and reference filled in, intake switched on, and a scheduler added as a separate reviewed change.

## Files in this block
- `drizzle/pending/payroll_intake.sql`
- `src/lib/payroll/` — `iban.ts`, `order-list.ts`, `payslip.ts`, `remittance.ts`, `pain001-09.ts`, `intake-rules.ts`, `pdf-pages.server.ts`, `payroll.ts`, `payroll.server.ts`, `payroll-mail.server.ts`, `payroll.functions.ts` and their tests
- `src/components/payroll/PayrollPage.tsx`, `src/routes/_authenticated/loonbetalingen.tsx`
- `src/components/employee-portal/MyDocuments.tsx`, `shared.tsx` (Loonbrieven section), `src/routes/_authenticated/route.tsx` (menu entry)
- Tests and fixtures: `src/test/payroll-*.ts(x)`, `src/test/payroll.test.tsx`, and the browser fixture files extended (`employee-portal-browser.fixture.ts(x)`)
- No new package: `unpdf` and `pdf-lib` were already dependencies.
