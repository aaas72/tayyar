# Phase 9: Administration and Security Implementation Plan

> **Status:** In progress · **Date:** 2026-12-06 · **Approval:** product owner (Phase 8 approval: "I approve phase 8"; Q4: SMTP is available, connected via settings; backup without snapshots; Q8 postponed)
> Related: [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) · [ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049) · [ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050) · [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031) · [SECURITY_ARCHITECTURE §8, §11, §13](../architecture/SECURITY_ARCHITECTURE.md) · [DATABASE_DESIGN §3.2](../architecture/DATABASE_DESIGN.md#32-database-roles-adr-028)

Phase 9 makes the platform operable and auditable: a unified admin panel, an audit interface and sealing with a hash chain, email (self-service password reset, notifications), encrypted consistent backup, restore and reconciliation, security tests.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | SMTP is connected via settings; if empty, email is off and behavior is the same as in Phase 8 | ADR-048 §1 |
| 2 | Emails go from the outbox, plain text, fixed templates; `nodemailer` | ADR-048 §2–4 |
| 3 | "Forgot password": the same `202` in every case, 30 min token, account and IP limits | ADR-048 §5 |
| 4 | Notification emails controlled by a user setting (on by default) | ADR-048 §6 |
| 5 | Audit hash chain in the database with a `SECURITY DEFINER` function; no separate role | ADR-049 §1–2 |
| 6 | A seal every 5 min, daily verification, anchor file | ADR-049 §3–5 |
| 7 | Audit export as CSV/NDJSON, protected against formula injection, written to the audit log | ADR-049 §6 |
| 8 | Backup: write freeze + `pg_dump` + one `git bundle` per repository, AES-256-GCM, signed manifest | ADR-050 §2–4 |
| 9 | Restore only into an empty target; then `fsck` and reconciliation | ADR-050 §6–7 |
| 10 | No RPO/RTO target (Q8 postponed); scheduling on the server | ADR-050 §1 |

## 2. Flows

**Password reset:** Sign in → "Forgot password" → `POST /auth/password/forgot {login}` → `202` → (if the account is eligible and the limit is not exceeded) in the same transaction a token (`RESET`, 30 min) + encrypted outbox row + audit → the sender sends the email → link `/setup-password#token=…` → new password → all sessions revoked.

**Sealing:** Scheduler → advisory lock → `SELECT audit_seal(5000)` → the last `{seq, hash}` is appended to the anchor file. Verification: `audit_verify()` + comparison of the anchor lines → `maintenance_runs`.

**Backup:** `backup` → freeze file → wait → `pg_dump` → repository bundles → freeze lifted → encryption and digests → signed manifest → retention cleanup → `maintenance_runs`.

**Restore:** `restore <directory>` → is the target empty → manifest signature → decryption and digest check → `pg_restore` → repositories from bundles → `git fsck --full` → reconciliation report.

## 3. API surface

| Endpoint | Permission | Description |
|---|---|---|
| `GET /api/v1/admin/system` | ADMIN, AUDITOR | Version, counts (users, projects, repositories, open PRs), Git storage disk usage (80% warning, 90% critical), database size, write freeze, last backup / reconciliation / seal / verification, SMTP status and email counts for the last 24 hours |
| `POST /api/v1/admin/system/test-email` | ADMIN | Test email to the administrator's own address (`admin.email.test`) |
| `GET /api/v1/admin/projects` | ADMIN, AUDITOR | All projects: name, path, member and repository count, creation; search, pagination |
| `GET /api/v1/admin/audit-logs` | ADMIN, AUDITOR | Existing list + `repositoryId`, `from`, `to`, `actor` (username), action prefix filters |
| `GET /api/v1/admin/audit-logs/export` | ADMIN, AUDITOR | `format=csv\|ndjson`, same filters, streaming, at most 100 000 rows, `audit.exported` |
| `GET /api/v1/admin/audit-logs/chain` | ADMIN, AUDITOR | Last seal, unsealed count, late-arriving records, last verification |
| `POST /api/v1/admin/audit-logs/verify` | ADMIN, AUDITOR | Runs verification now (`audit.verified`) |
| `GET /api/v1/admin/maintenance-runs` | ADMIN, AUDITOR | Backup, restore, reconciliation, verification runs and their reports |
| `POST /api/v1/admin/reconcile` | ADMIN | Runs reconciliation now (report only; moving to `trash/` is done in the CLI with `--apply`) |
| `GET /api/v1/auth/features` | everyone | `{passwordResetByEmail: boolean}` (for the sign-in page) |
| `POST /api/v1/auth/password/forgot` | everyone | `{login}` → always `202` |
| `GET/PATCH /api/v1/user/preferences` | session | `{emailNotifications}` |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P9-01 | ADR-048–050, plan, SECURITY, DATABASE, roadmap and status update | – |
| P9-02 | Audit sealing: migration (functions, trigger, index), scheduler job, anchor file, `maintenance_runs` | e2e: seal order and hash match an independent computation; `tayyar_app` cannot write the seal columns; a row tampered with by the migrator, a deleted row, a recomputed chain (anchor) are caught; late-arriving record |
| P9-03 | Audit interface and export: filters, CSV/NDJSON streaming, chain status, verification | e2e: filters, `403` for anyone other than AUDITOR/ADMIN, CSV formula escaping, `audit.exported`; component tests (metadata as plain text, XSS) |
| P9-04 | Admin panel: system status API and `/admin` overview page, project list, menu | e2e: counts, disk thresholds, permissions; component tests |
| P9-05 | Email infrastructure: settings, `email_outbox`, sender job, Mailpit, test email | Unit: template, header sanitizing, retry schedule; e2e: real delivery to a local SMTP server, retry on failure, deletion of the body |
| P9-06 | Self-service password reset: API, limits, sign-in page and form | e2e: same response for existing/non-existing account, limits, 30 min, single use, session revocation, suspended account, `404` when email is off; component tests |
| P9-07 | Notification emails and user preference | e2e: outbox on PR events, none when the preference is off, none to a suspended user; component test |
| P9-08 | Backup command: freeze, `pg_dump`, bundles, encryption, manifest, retention; PostgreSQL client in the API image | Unit: encryption (chunk swap, truncation, wrong key), manifest signature; e2e: push and web writes `503` during the freeze, the freeze is lifted on failure too |
| P9-09 | Restore and reconciliation commands, reconciliation job and API | e2e: restore test (backup → new DB and storage → `fsck` → same data), every finding type of reconciliation, rejection of a restore into a non-empty target |
| P9-10 | Large common password list (offline) | Unit: passwords in the list are rejected, upper/lower case |
| P9-11 | Security tests: OWASP ZAP scan (against the stack), dependency audit in CI, header/CSRF/XSS regression | ZAP report: no critical or high findings; `pnpm audit --audit-level high` clean |
| P9-12 | Admin interface: backup/reconciliation runs, email status; Settings → Notifications | Component tests |
| P9-13 | Browser smoke test, Docker stack, test report, README and runbook | Smoke test: forgot password → Mailpit → new password; audit filter and export; admin overview |

## 5. Completion criteria

| # | Criterion | Expected |
|---|---|---|
| I1 | Admin panel | ADMIN and AUDITOR see system status, projects, users, repositories, audit; AUDITOR cannot make changes; other roles `403` |
| I2 | Audit interface | Filters, details, export work; export is written to the audit log; no CSV formula injection |
| I3 | Sealing | The chain is computed in the database; `tayyar_app` cannot write the seal columns; a tampered record, a deleted record and a recomputed chain are caught |
| I4 | Email | SMTP is enabled via settings; outbox, retry, body deletion; plain text; the SMTP password is not in logs or responses |
| I5 | Self-service reset | The existence of the account is not revealed; 30 min, single use, limits, session revocation; no endpoint when email is off |
| I6 | Notification emails | Follow the preference; not sent to a suspended user; no comment text in the content |
| I7 | Backup | Encrypted, signed, consistent; writes `503` during the freeze, the freeze is lifted on failure |
| I8 | Restore test | After restoring from a backup to a new environment, `fsck` is clean, data and refs are the same, reconciliation is clean (exit criterion) |
| I9 | Reconciliation | Every finding type is reported; an orphan directory is moved to `trash/` (`--apply`) |
| I10 | Security tests | No critical or high findings in the ZAP report; dependency audit clean (exit criterion) |
| I11 | Web | 0 CSP violations on the new screens; user content is text only |
| I12 | Existing tests | Phase 1–8 tests pass; new routes are in the route coverage test; CI green |
