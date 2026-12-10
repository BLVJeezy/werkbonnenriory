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

---

# Follow-up: temporary roles (Planning) — source-only handoff

## Scope and isolation

Built on top of the employee portal above (`ff98ea5`). Source and one new pending SQL file only. No production database read/write, no migration tool, no settings, secrets, accounts, invitations, role assignments, customer notifications or publication. Nobody was given a role. All people, crews and tasks in tests are fictional.

## What is implemented

- **Owner UI** (existing employee manager, next to Marketing and document sharing): button **Tijdelijke rollen** per employee. It lists what Planning may and may not do, asks an explicit start and end date, shows the period as “van … tot en met …” with the note that the end day counts fully until midnight Belgian time, shows every grant as Gepland / Actief / Verlopen / Ingetrokken, offers early revocation behind an explicit confirmation, and shows the history (granted, revoked, automatically revoked) plus the planner's latest moves. The button itself shows “Planning actief t.e.m. …” or “Planning gepland vanaf …”.
- **Role model**: `tk_employee_role_grants` (employee, role, inclusive start/end day, revocation) with a CHECK that only allows roles from the catalogue (`planning`). It never touches `user_roles`, so a grant cannot produce admin, marketing or HR rights. Marketing stays the permanent opt-in it already was. Adding a role later means extending the CHECK and the catalogue in `src/lib/role-grants.ts` on purpose.
- **Validity**: one database function (`tk_has_entitlement`) decides, from the session user and the database clock, on every read and every mutation: active employee, own login, not revoked, today (Europe/Brussels) within the period. Nothing from the client is trusted; an expired, future, revoked or inactive grant is refused even in a session that was opened while it was valid. Deactivating an employee or changing their login revokes open grants permanently (logged as automatic).
- **Planning for the employee** (`/planning`, menu entry and tile only while the grant is valid): two-week view plus “Nog in te plannen”, with customer, address, description, day, time slot and crew — no prices, payments, phone, e-mail, invoices or internal reasons. **Verplaatsen** changes day, time slot and crew of an existing task, nothing else.
- **Server allowlist**: `tk_planning_move` accepts only `scheduled_date`, `scheduled_from`, `scheduled_until`, `technician_id`; anything else is refused, also when combined with an allowed field. The task trigger lets planning columns through only inside that function and only while the grant is valid, so direct table access cannot change a schedule. `work_orders` gets no wider read or write policy. Every move is logged.
- **Kept admin-only on purpose**: creating and deleting tasks; tasks with a customer invitation (moving them would cancel the customer's link), tasks of self-scheduling subcontractor crews, quotes, signed and not-needed tasks; removing a crew; activity, urgency, order within a day, customer, price and invoice fields; everything HR, settings, logins, document sharing and role assignment.

## Tests and observed results

- Full regression suite after this change: see chat for the final numbers.
- `src/lib/role-grants.db.test.ts` (32, isolated in-memory database with both pending SQL files): deny by default for every account type and for signed-out callers; only the admin grants, revokes and reads history; unknown roles (`admin`, `hr`, …) refused; `user_roles` unchanged by a grant; invalid, past, too long and overlapping periods; inactive / no-login employees; status list and immutable history; Brussels boundaries for start day and inclusive end day in summer time, on the 25-hour day (to winter time) and the 23-hour day (to summer time); future grant does nothing; expiry and revocation during an ongoing session; permanent loss on deactivation; price-free planning read; move of day/slot/crew leaves every other column identical; field allowlist; invalid day/time/crew; locked task types; no create/delete/direct update; Marketing + Planning + own data on one login; ordinary employee, shared crew login and admin unchanged.
- `src/lib/role-grants.test.ts` (17): role catalogue, input schemas, Brussels day and status mirror, inclusive end-day text, planning allowlist and window, menu rules, server helpers (no employee ID or timestamp is ever sent).
- `src/test/role-grants.test.tsx` (14): owner dialog and planner screen at phone width.
- Browser, fixture-only entry at 390×844 and 1280×1800 with the real login page and the real components against the in-memory database, all external requests blocked: employee without grant sees no Planning → admin grants with an end date → status Actief and history → the same employee sees Planning, moves an existing task to another day and crew, the invited task has no button → the grant is moved into the past during the session → the next move is refused, the board closes and the menu entry disappears. No horizontal overflow.

## Not verified end-to-end

- No real admin or employee session, no production database, no published Worker. The owner dialog was exercised in the browser on a fixture stand-in page, not inside the real employee manager screen (that screen is covered by typecheck only).
- Simultaneous grant requests were not run against a multi-connection PostgreSQL; the function locks the employee row, but only the single-connection in-memory database exercised it.
- The earlier browser script for Mijn werk / uren / documenten was not rerun after the fixture was extended (its sandbox files were lost in a restart); the component and database tests for those screens pass.
- Database types are not regenerated because nothing was applied; the new functions are called through typed wrappers.

## Behaviour to know before release

- A brand-new task still needs an activity before the admin calendar counts it as fully planned; a planner cannot set the activity (it decides the hourly rate).
- Scheduling a task that came from the appointment mailbox queues the existing internal move of that mail to “Uitgevoerd”, exactly as when the admin schedules it. No customer message is sent by a planner's move.
- When a grant expires while the planner has the app open, the server refuses at once; the menu entry disappears at the next refused action or reload.

## Clean release requirements (not performed)

1. Apply `drizzle/pending/employee_portal.sql` first, then `drizzle/pending/employee_role_grants.sql`, each unchanged as its own migration, only after explicit release authorization. The second file replaces the function behind the `a0_employee_execution_only` trigger and needs the first.
2. Regenerate database types, check function grants (the three new tables have no grants for signed-in users by design), rerun the isolated tests and one staging flow: grant → plan → revoke.
3. Publish the matching source afterwards. Before the SQL is installed the owner dialog reports “nog niet geactiveerd”, no employee gets a Planning entry and nothing else changes.
4. Publishing this editor also publishes the earlier unpublished changes; isolate if that is not wanted.

## Source paths (this follow-up)

- `drizzle/pending/employee_role_grants.sql`
- `docs/employee-portal-release.md`
- `roadmap.md`
- `src/components/EmployeeCrewManager.tsx`
- `src/components/employee-portal/MyWork.tsx`
- `src/components/employee-portal/PlanningBoard.tsx`
- `src/components/employee-portal/RoleGrants.tsx`
- `src/components/employee-portal/shared.tsx`
- `src/lib/AGENTS.md`
- `src/lib/employee-portal.ts`
- `src/lib/employee-portal.test.ts`
- `src/lib/role-grants.ts`
- `src/lib/role-grants.server.ts`
- `src/lib/role-grants.functions.ts`
- `src/lib/role-grants.test.ts`
- `src/lib/role-grants.db.test.ts`
- `src/lib/use-role.ts`
- `src/routeTree.gen.ts`
- `src/routes/_authenticated/planning.tsx`
- `src/routes/_authenticated/route.tsx`
- `src/test/employee-portal-browser.fixture.ts`
- `src/test/employee-portal-browser.fixture.tsx`
- `src/test/employee-portal-db.ts`
- `src/test/role-grants-browser.fixture.ts`
- `src/test/role-grants-db.ts`
- `src/test/role-grants.test.tsx`

---

# Activated 10 Dec 2026 (migration 0199)

The base block was applied on the owner's explicit request, with three changes to the pending file: the two share tables got `tenant_id`, `aa_set_tenant_id`, `ab_same_tenant`, `tenant_isolation` and `home_only`; `tk_set_employee_marketing` only accepts an employee of the caller's tenant; `tk_guard_employee_work_order` ignores nested trigger updates (`pg_trigger_depth() > 1`) so the automatic work-order number at the first time entry is not refused. Employees with a login and exactly one approved crew were placed in that crew. Not applied: clock access, role grants, agenda reminders, payroll blocks. Verified through the API with a disposable employee (removed afterwards); not verified in the browser or with a real employee login.
