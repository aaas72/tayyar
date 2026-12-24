# Phase 9 Test Report: Administration, Audit, Email, Backup

> **Date:** 2026-12-07 · **Scope:** P9-01 – P9-13 ([plan](PHASE_9_IMPLEMENTATION_PLAN.md), [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) – [ADR-055](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-055)) · **Status:** Approved by the product owner (2026-12-07).

## 1. Summary

The entire Phase 9 scope was implemented and tested. During the phase, an interface round was also done based on the product owner's feedback (§6).

- **Audit sealing (ADR-049):** The hash chain is computed in the database with `audit_seal()`; `tayyar_app` and the schema owner cannot touch the seal columns. Tampered, deleted and late-arriving records and a recomputed chain (with the anchor file) are caught.
- **Audit interface:** Filters, inline details, CSV/NDJSON export (formula escaping, at most 100 000 rows, the export itself is also written to the audit log), chain status and "Verify now".
- **Admin panel:** Overview cards (Git storage, backup, reconciliation, audit chain, email, restore), projects, maintenance history; AUDITOR only reads, other roles `403`.
- **Email (ADR-048):** SMTP is enabled via settings; outbox, retry, body deleted once sent, plain text. The SMTP password is only read from a file and is not in responses or logs.
- **Self-service password reset:** A response that does not reveal whether the account exists; 30 minutes, single use, limits, session revocation. No endpoint when email is off.
- **Invitation by email (ADR-053):** Activation and administrator reset links go to the user's email; if email is off, the link is shown to the administrator once.
- **Notification emails:** Follow the user's preference, are not sent to a suspended user, no comment text in the content.
- **Backup, restore, reconciliation (ADR-050):**
  - The backup is encrypted, signed and consistent. Writes get `503` during the write freeze; the freeze is lifted even on failure.
  - Restore is only done into an empty target; then `fsck` and reconciliation run.
  - Reconciliation reports; `--apply` only performs safe repairs.
  - **Exit criterion I8 met:** restoring from a backup to a new environment was tried both in e2e and with the real Docker images (§5).
- **Security tests:**
  - ZAP: no critical or high findings ([report](../security/ZAP_REPORT_PHASE_9.md)).
  - `pnpm audit --audit-level high` clean. **Exit criterion I10 met.**
- **Common password list (ADR-051):** 72 988 passwords, generated offline and reproducibly.
- **Disabling MFA in development (ADR-052):** `MFA_ENFORCE=false` is only accepted outside production; in the Docker stack the API did not start with this setting (§5).

Migrations: `20261206220000_phase9_audit_seal`, `20261206230000_phase9_audit_seal_horizon`, `20261207100000_phase9_email` (`pnpm db:drift`: "No difference detected"). New npm dependency: `nodemailer` (ADR-048 §2, with its justification).

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Phase 9: +4) | 187 | ✅ 187/187 |
| `apps/api` unit (Phase 9: +53) | 434 | ✅ 434/434 |
| `apps/api` e2e (real PostgreSQL `tayyar_test`, `tayyar_app`, real `git`, `pg_dump`/`pg_restore`, test SMTP server; Phase 9: +70) | 561 | ✅ 561/561 (45 files, twice in a row) |
| `apps/web` (Phase 9: +94) | 322 | ✅ 322/322 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build, Mailpit) | 28 steps | ✅ (see §4) |
| Docker stack (real images, nginx; backup → restore → reconciliation) | 14 checks | ✅ (see §5) |
| OWASP ZAP (Docker stack) | 4 scans | ✅ critical/high 0 |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (I1–I12) and tests

| # | Criterion | Evidence | Result |
|---|---|---|---|
| I1 | Admin panel | e2e `admin-system` (6): ADMIN and AUDITOR read, USER `403`, anonymous `401`; counts match the database exactly (§7.3); disk thresholds, write freeze and `storage_full`, SMTP summary (no credentials), latest runs, project search and pagination. `restore` e2e: reconciliation API ADMIN `202`, a second one at the same time `409`, report only; runs are readable by ADMIN and AUDITOR, others `403`. `security-phase9` e2e: admin endpoints reject a PAT (even with `api:write`); user text in the project list is JSON, not HTML. Component: overview 6, projects 3, maintenance 5; admin route coverage test (20, verified by mutation). Smoke test: cards, admin pages in the left menu, USER is redirected from `/admin/users` to the home page | ✅ |
| I2 | Audit interface | e2e `audit-chain` (11; 4 of them for this criterion): filters (action prefix, actor, date, repository name), seal information on the record; in CSV a formula cell (`=HYPERLINK(…)`) is neutralized by prefixing it with `'`, NDJSON returns the value as is, both exports are written to the audit log; outside ADMIN and AUDITOR, list, chain, verification and export are `403`. Component (11): metadata as plain text (XSS payload as text), filter → list and export link, verification results. Smoke test: filter, details, CSV download (`text/csv`, `attachment`), `audit.exported` appearing in the list, "Verify now" | ✅ |
| I3 | Sealing | e2e `audit-chain` (7 of them for this criterion): the hash is computed independently with the documented definition; a non-seal change by `tayyar_app` and the schema owner is rejected by the trigger; a record modified and deleted in a rolled-back transaction, an (late) unsealed record left between sealed ones, an anchor mismatch and a missing line are caught | ✅ |
| I4 | Email | Unit (11): header injection, templates, retry schedule, error code, settings rules (password without TLS rejected, `none` in production only for localhost). e2e `email` (9): real delivery to a test SMTP server, encrypted token, retry after `4xx`, `FAILED` after 5 attempts, `5xx` immediately `FAILED`, deletion of the body (database constraint), suspended account, `409` when email is off, cleanup. `account-link-email` (4): invitation and administrator reset by email, the link is not in the response. Smoke test: the invitation and reset really went to Mailpit, plain text only | ✅ |
| I5 | Self-service reset | e2e `forgot-password` (7): the same response and the same duration (≥ 400 ms) for existing and non-existing accounts, single-use reset via the link, all sessions closed, rejection at the 31st minute, account (1 per 15 min, 5 per day) and IP (5 per minute) limits, suspended and non-activated account, Origin; `404` when email is off. Component 5. Smoke test: the same message for an unknown account too; new password via the link in the email, the token is removed from the address bar, the old password is rejected | ✅ |
| I6 | Notification emails | e2e `notification-email` (4): none when the preference is off, review request email, not sent to the person who performed the action, no comment text in the email, in-app only when email is off. Unit 2, component 2 | ✅ |
| I7 | Backup | Unit (11): chunk swap/drop/flip/truncate, wrong key and tag, manifest signature; no values in error messages. e2e `backup` (4): web write `503` during the freeze, the decrypted dump is `PGDMP`, `main` in the bundle, no plain files left; on a `pg_dump` failure the freeze is lifted and the partial directory is deleted; does not start when a freeze exists; retention. Docker: 5 repositories in the real image, freeze 5.1 s | ✅ |
| I8 | Restore test (exit criterion) | e2e `restore` (4, also runs in CI): after restoring to a new database and storage, PR/user rows, audit order, refs identical; `tayyar_app` privileges and hook path; a modified manifest/bundle and a wrong key are rejected without touching the target. Docker (§5): with the real images backup → restore into an empty database and volume → `fsck` clean, refs of 5 repositories identical, counts and the first 72 audit records the same; sign-in, MFA, PAT and `git clone` via nginx on the restored installation | ✅ |
| I9 | Reconciliation | e2e `restore`: every finding type (repository not on disk, orphan directory, PR head without its object, release without its tag, unfinished push), the report changes nothing, repair with `--apply`, 1-hour age threshold. Docker: an orphan directory named with an ID was reported and moved to `trash/` with `--apply`; a directory whose name is not an ID was only reported | ✅ |
| I10 | Security tests (exit criterion) | ZAP: unauthenticated and authenticated full scan, deep active scan with 91 endpoints, verification scan: critical/high 0; medium findings were fixed and verified with a rescan ([report](../security/ZAP_REPORT_PHASE_9.md)). `pnpm audit --audit-level high` clean in CI. `security-phase9` e2e (4: Origin, PAT rejection on admin endpoints, API CSP, user text in JSON), identity forms component tests (6) | ✅ |
| I11 | Web | Smoke test: **0 CSP violations, 0 unexpected console errors** in 28 steps; an injected inline event handler is blocked by CSP; no token in web storage (the MFA suggestion preference is only written when "Hide" is pressed). User content (audit metadata, README, PR, release title, tag message) is text only | ✅ |
| I12 | Existing tests | Phase 1–8 tests pass; new routes are in the route coverage test; CI green (latest commits) | ✅ |

## 3. Mutation (breaking) attempts

To see that the tests really catch something, the code was broken on purpose; the test failed, the code was reverted. Details of the work items are in [PROJECT_STATUS](../PROJECT_STATUS.md).

| Work | Attempt | Caught by |
|---|---|---|
| P9-02 sealing | 2 attempts | `audit-chain` e2e |
| P9-05 email | 2 attempts | `email` e2e |
| P9-06 reset | 2 attempts | `forgot-password` e2e |
| P9-07 notification email | 1 attempt | `notification-email` e2e |
| P9-08 backup | The freeze removal in `finally` was deleted | `backup` e2e |
| P9-09 reconciliation | The 1-hour age threshold and the one-run-at-a-time check were removed | `restore` e2e |
| P9-11 security | An admin route was removed from the role list | route coverage unit |
| Interface round | The extra "Sign in" link on the sign-in page was brought back | shell component test |
| Smoke test finding | `SidePanel` was reverted to its old state (focus on "Close") | `side-panel` component test (§4) |
| Report preparation | The overview's active repository count also counted deleted ones | `admin-system` e2e (§7.3) |
| Report preparation | Two advisory lock keys were made to collide; the key in the migration was removed from the registry | `advisory-locks` unit (§7.4) |

## 4. Browser smoke test (P9-13)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), real nonce CSP. The test had its own environment: a separate database `tayyar_smoke`, separate Git storage, API `:3021` (SMTP → Mailpit, `MFA_ENFORCE=true`), web `:3020`. The development database and servers were not touched. The Phase 2–8 steps were updated for the new interface (left menu, new terms, Users screen). Added for Phase 9:

1. **Users:** The list and status filters are visible; the create form is closed. "New user" opens the side panel as a modal dialog and focus moves to the first field in the panel. The invitation goes **by email**:
   - The email in Mailpit is plain text only.
   - The link's token is not on the administrator's screen.
   - The search narrows down to the new user; status "Invited"; the "Invited" filter works.
2. **Administration:** The overview has counts and five cards, email "on"; the admin pages are in the left menu. Audit:
   - Filter by action group and actor (`user.`, administrator); details open.
   - CSV export: `200`, `text/csv`, `attachment`, filtered.
   - `audit.exported` appears in the list; "Verify now" returns a result.
3. **Forgot my password:**
   - The link on the sign-in page leads to the form; the same message appears for existing and non-existing accounts.
   - When the link in the email is opened, the token is removed from the address bar and a new password is set.
   - The old password is rejected; the user signs in with the new password.

**Result:** all 28 steps passed; **0 CSP violations, 0 unexpected console errors**. With `UI_SMOKE_SHOTS`, screenshots of the Users, new user panel, overview and audit screens were taken in light and dark themes and checked by eye.

The smoke test found two problems, both fixed:

- **`SidePanel` put focus in the wrong place (product bug).** Focus went to the "Close" button in the header instead of the first field. Also, because the effect ran again on every re-render, focus could shift while typing. Fix: focus goes to the first field in the content and is only set on opening. The new component test (2) fails on the old code.
- **Race in the test script.** On a clean database the new user appeared in the list before the search result arrived, so the check ran too early. The check now waits for the list to narrow down.

A visual bug was also found in the screenshots and fixed: the "Chain intact" message had two check icons.

Runs and cleanup: four runs were done; the first three stopped at the two problems above, after the fixes the fourth passed from start to finish. The test database was dropped and recreated on every run and dropped at the end. The test API and web processes were stopped by PID.

## 5. Docker stack (P9-13)

`docker compose --profile full`, images rebuilt. With a temporary override the stack was pointed at a separate database (`tayyar_smoke`) and a separate Git volume; development data was not touched. Maintenance commands ran in the API image with `docker compose run`. The backup directory, the key and the schema owner's connection were mounted as read-only secret files ([runbook](../operations/RUNBOOK.md)).

| Check | Result |
|---|---|
| In production mode the API does not start with `MFA_ENFORCE=false`: "MFA_ENFORCE: cannot be false in production (ADR-052)" | ✅ (expected rejection) |
| Demo data loaded via nginx (API in development mode): 7 users, 3 projects, 5 repositories, commits via real `git push`, 3 PRs, review and merge, 2 releases | ✅ |
| API switched to production mode (`NODE_ENV=production`, `MFA_ENFORCE=true`) | ✅ |
| Backup (real image, `postgresql18-client`): freeze 5.1 s, dump 124 277 bytes, 5 bundles, encrypted, signed manifest | ✅ |
| Restore into an empty database and empty volume: manifest and 5 bundles verified, 5 repositories, 0 `fsck` errors, reconciliation clean | ✅ |
| Source and target: user, repository, PR, review, release, member counts the same; audit 1–72 identical (order and action digest); on the target only `maintenance.restore` and `maintenance.reconcile` (SYSTEM) were added | ✅ |
| Refs of the 5 repositories identical (name + object), `git fsck` clean in each | ✅ |
| Restoring the same backup into a populated target: "REFUSED: the target database is not empty", exit 1, target unchanged | ✅ |
| The stack started in production mode with the restored database and volume; `/api/health/ready` `200` | ✅ |
| The restored administrator password works; production asks for MFA (`MFA_ENROLLMENT`), TOTP set up, session `ACTIVE` | ✅ |
| Restored PRs come from the API; PAT created; `git clone` via nginx: 8 commits, `main` and two feature branches | ✅ |
| Reconciliation: a directory whose name is not an ID was only reported (including `--apply`) | ✅ |
| Orphan repository named with an ID, older than 1 hour: report "can_move_to_trash", `--apply` "moved_to_trash"; the directory is in `trash/`, visible for review in the next report (nothing is deleted) | ✅ |
| The stack returned to the development configuration (`tayyar`, `git_storage`); temporary databases, volumes and secret files deleted | ✅ |

**Email was not tested in the stack.** The `api` service has no SMTP setting and no egress network to SMTP (ADR-048 §8: the company relay and the `egress-smtp` network are in Phase 10). In production the API refuses to connect without encryption (`none`) to an SMTP server other than localhost. The email flows were verified with real Mailpit in the smoke test (§4) and with a test SMTP server in e2e.

## 6. Product owner feedback and interface round (2026-12-07)

The product owner found user creation and the overall look impractical. After a round of 22 screens, the options were asked with visual mockups and the recommended ones were chosen.

- **ADR-053:** Invitation and administrator reset links go by email.
- **ADR-054:** e2e tests run on a separate database. The development database was reset once (17 474 users and 1 831 projects left over from tests were deleted) and made-up demo data was loaded (`pnpm db:seed:demo`). The "failed" and "problem found" warnings on the admin screens came from these test leftovers.
- **ADR-055:**
  - The second-level menu was moved to the left menu; Repositories and Projects became tables.
  - The Users screen was redesigned: filters and their counts, "⋯" menu, side panel.
  - Turkish terms: Dallar, Sürümler, Etiketler, İnceleyenler, Ek erişimler, SSH anahtarları, Klonla (Branches, Releases, Tags, Reviewers, Additional access, SSH keys, Clone). "Pull request" and "commit" stayed the same.
  - Small fixes: Turkish backup errors, "System is running", dismissible MFA suggestion, `/dashboard` redirect, readable task boxes.

Tests: shell 4, Users 10, home page 2, `SidePanel` 2, project and repository lists; e2e: user filter and counts, project counts, `pushedAt`.

## 7. Found and fixed while preparing the report

1. **`SidePanel` focus** (§4).
2. **Double icon in the audit verification message** (§4).
3. **Flaky e2e test.** `admin-system` › "counts follow the data" failed once in a full run: active repositories came back as 262, the test expected ≥ 263. The cause was not a product bug but the test's assumption. The test treated "previous value + 1" as a lower bound; however, files running in parallel delete repositories in the same database. The test now compares the API value exactly with the database count at that moment: it counts before and after the API request, and if the two counts are the same, the API's value must be the same too. This is a stricter check than before: broken code that adds deleted repositories to the active repository count is now caught (§3).
4. **Advisory lock key collisions:**
   - The `admin:create` command used the same key as the lock of `audit_seal()` (7 302 001). The command waited for sealing unnecessarily.
   - The trash cleanup job used the same key as notification cleanup (7 301 004). Since both use "skip this round if the lock cannot be taken", one of them could be silently skipped now and then.
   - Fix: all keys are in one place in `src/core/locks/advisory-locks.ts`. A new unit test checks that the keys are unique, that the keys in migrations are in the registry and that there is no unregistered hard-coded key in the source; it caught two breaking attempts (§3). Applied migrations did not change.
5. **Missing in the docs:** the code referred to a runbook in `docs/operations`, but the file did not exist. [`docs/operations/RUNBOOK.md`](../operations/RUNBOOK.md) was written. The email, backup and Mailpit commands and a link to the runbook were added to the README.

## 8. Known limitations

1. **No email in the Docker stack.** The SMTP relay and egress network are in Phase 10 (ADR-048 §8). In the stack email is off; the invitation link is shown to the administrator.
2. **No RPO/RTO target** (ADR-050 §1, the product owner's decision). Backup scheduling will be set up on the server (systemd example in the runbook). A remote and immutable copy is the job of Phase 10 and of the server backup.
3. **The freeze duration grows with the number of repositories.** No file system snapshot (the server's file system is unknown). During the backup, pushes and web writes get `503` for a short time.
4. **Taking a backup is not written to the audit log.** It only appears in `maintenance_runs` and in the admin panel; restore and reconciliation are written to the audit log.
5. **The audit anchor file is not configured by default.** The panel warns about this. An immutable anchor target is in Phase 10.
6. **The ZAP active scan is limited by time.** To stay below the rate limit, the scan was cut off at 60 minutes; not every rule may have been fully applied to every endpoint ([report](../security/ZAP_REPORT_PHASE_9.md)).
7. **Orphan directories are deleted by hand.** Reconciliation deletes nothing; after `--apply` the directory in `trash/` stays in the report, the operator reviews and deletes it.
8. **The browser smoke test and the Docker stack check do not run in CI** (they need Chrome, Mailpit and a running stack); they were run by hand.
9. **The demo data needs an administrator without MFA.** That is why it only runs in development mode (`MFA_ENFORCE=false`); it is rejected in production.

## 9. CI

The GitHub Actions `CI` workflow runs on every commit:

- lint, typecheck, unit
- e2e: PostgreSQL service, `<db>_test` database, real `git`, `pg_dump`/`pg_restore`; including the restore test
- migration drift, build, `pnpm audit --audit-level high`
- Docker images and image checks, real `sshd` smoke test, gitleaks
