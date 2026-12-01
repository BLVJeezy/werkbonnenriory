# Employee portal — source-only handoff

## Scope and isolation

Baseline: `ddc5067`. The working tree was clean at the first status check. All changes in this request are employee-portal changes; earlier purchase, depreciation, SEPA and not-needed commits are not part of this diff. No production database reads/writes, migrations, settings, secrets, account creation, invitations or publication were performed. No live HR document was read or shown. The earlier implementation checkpoint is `9274f78`; the final hardening commit is reported in chat.

## What is implemented

- Existing personal name/password login leads directly to **Mijn werk**. Shared crew logins, admin, customer and standalone marketing accounts retain their existing destinations.
- **Tik in/Tik uit** requires an explicit tap; logging in never clocks anyone in. Personal and PIN clocks share one atomic database function with employee-row locks. Future open-entry inserts are guarded; historical duplicates remain untouched and cause an honest review error.
- **Mijn uren** shows own clock history by month/day and running durations; boundaries follow Europe/Brussels including DST.
- **Mijn documenten** exposes only explicitly shared own documents and contracts. Admin has per-item switches from the existing employee manager, loading metadata only. Private document downloads are freshly authorized and signed for 60 seconds; already issued links remain usable until that short expiry. Contract download is plain text, not a signed PDF snapshot.
- Personal marketing uses the existing protected marketing role and pages, assigned by admin through an atomic RPC. Inactive employees fail the existing role helper even if an old marketing row exists. No admin or HR permission is added.
- Crew scope requires the selected crew to be explicitly approved and non-external. Personal employees cannot create, schedule, reassign, delete or alter administrative task fields. Execution RPCs and the trigger enforce this, payment requires crew permission, and signed-job read/reopen restrictions remain in force. Existing timer/material/photo policies use the same approved crew helper.
- The shared PIN document listing now also filters explicit document shares. Existing PIN contract signing retains its separate original status-based flow.

## Tests and observed results

- Full regression suite: **173 files passed, 1 opt-in suite skipped; 1133 tests passed, 3 skipped**. The skipped suite was run separately with an explicit disposable local socket and all **3 concurrent-session PostgreSQL tests passed**.
- Isolated database tests cover two fictional employees, inactive users, no-employee accounts, PIN secrecy, own hours/files/contracts, document and contract ID substitution, share revocation, storage policies, crew substitution, marketing combinations, admin paths, signed-job reopening/payment restrictions, execution RPC completion without signed visibility, and preserved historical open clocks.
- Actual `/auth` and employee leaf components were exercised in a separate fixture-only browser entry at 390×844 and 1280×1800. No real auth token/session was used and all external network requests were blocked. Personal login → Mijn werk → Tik in → refreshed Tik uit → Tik uit → Mijn uren → own shared-document download passed. Separate employee B and a marketing-without-crew identity passed their scope checks. No horizontal overflow was observed. Initial fixture dependency reload warnings disappeared on the final clean run.
- The real running app's three employee URLs were checked signed-out: each redirected to `/auth`, with no personal content shown.
- Latest app compilation/typecheck telemetry: **build OK**. No manual app build/typecheck was run.

## Not verified end-to-end

- No real employee login, production save, private HR download, mailbox/SMS delivery, bank action, invitation or published Worker execution was attempted.
- The fixture browser uses the actual login and portal leaf screens but substitutes authentication/transport with isolated fixture adapters. It does not verify a production session or the complete existing admin/crew shell.
- Production migration compatibility, storage-service signed-link redemption and accepted work-order mail delivery remain release checks. In particular, when a crew cannot view signed jobs, completion is protected by the new no-content RPC; its existing mail attempt can still be refused by signed-job read policies and must not be described as delivered.
- The old external tikklok remains active and is not automatically cut over; cross-system reconciliation remains necessary.

## Clean release requirements (not performed)

1. Prepare an isolated release branch/artifact containing only this request, against the desired production baseline; publishing this editor would also publish earlier unpublished changes.
2. Apply `drizzle/pending/employee_portal.sql` through the established migration process only after explicit release authorization. It deliberately has no journal entry and has never been applied to production. Do not run an automatic migration from preview.
3. Regenerate database types after applying, verify function grants and the existing private bucket policies, and rerun isolated regression/concurrency tests plus a staging employee login/crew execution flow.
4. Publish the matching source only after these checks. Before the SQL is installed, personal reads/actions fail closed with “nog niet geactiveerd”; crew switching and new sharing/marketing actions also require it. The PIN clock preserves its previous fallback, while PIN document sharing requires the new share table.
5. Do not send real invitations or change named permissions until owner-approved rollout. Reconcile the integrated clock with the still-running legacy clock before any cutover.

## Source paths

- `drizzle/pending/employee_portal.sql`
- `roadmap.md`
- `src/components/EmployeeCrewManager.tsx`
- `src/components/employee-portal/EmployeeSharing.tsx`
- `src/components/employee-portal/MyDocuments.tsx`
- `src/components/employee-portal/MyHours.tsx`
- `src/components/employee-portal/MyWork.tsx`
- `src/components/employee-portal/shared.tsx`
- `src/components/tikklok/admin-screen.tsx`
- `src/components/tikklok/document-shares.tsx`
- `src/lib/AGENTS.md`
- `src/lib/distance.functions.ts`
- `src/lib/employee-crew.functions.ts`
- `src/lib/employee-portal.db.test.ts`
- `src/lib/employee-portal.functions.ts`
- `src/lib/employee-portal.server.ts`
- `src/lib/employee-portal.test.ts`
- `src/lib/employee-portal.ts`
- `src/lib/tikklok/clock.functions.ts`
- `src/lib/tikklok/clock.server.ts`
- `src/lib/tikklok/hr.functions.ts`
- `src/lib/use-role.ts`
- `src/routeTree.gen.ts`
- `src/routes/_authenticated/dashboard.tsx`
- `src/routes/_authenticated/klanten.tsx`
- `src/routes/_authenticated/mijn-documenten.tsx`
- `src/routes/_authenticated/mijn-uren.tsx`
- `src/routes/_authenticated/mijn-werk.tsx`
- `src/routes/_authenticated/route.tsx`
- `src/routes/_authenticated/werkbonnen.$id.tsx`
- `src/routes/auth.tsx`
- `src/test/employee-portal-browser.fixture.ts`
- `src/test/employee-portal-browser.fixture.tsx`
- `src/test/employee-portal-concurrency.test.ts`
- `src/test/employee-portal-db.ts`
- `src/test/employee-portal.test.tsx`
- `src/test/employee-sharing.test.tsx`
