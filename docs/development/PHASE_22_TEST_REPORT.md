# Phase 22 Test Report: Dependency security alerts

> **Date:** 2026-12-14 · **Scope:** P22-01 – P22-10 ([plan](PHASE_22_IMPLEMENTATION_PLAN.md), [ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074), GitHub issue #18) · **Status:** Approved by the product owner (2026-12-14: "okay, start, I approve")

## 1. Summary

The lock files on the default branch of repositories are compared against known security vulnerabilities. Vulnerable package versions show as alerts on the "Security" tab of the repository page. The vulnerability data (OSV) lives in the local PostgreSQL; a repository's package list never leaves the system.

- **Vulnerability data (OSV):**
  - One archive per ecosystem: `npm/all.zip`, `PyPI/all.zip`.
  - Three paths, the same import:
    - **Admin card:** ADMIN uploads the file (at most 512 MiB). The import runs in the background; the card refreshes itself until it finishes.
    - **Daily download:** if `ADVISORY_SYNC_ENABLED=true` (off by default). GET only; not downloaded if unchanged (ETag). "Update now" on the card.
    - **Command:** `pnpm advisories:import <npm|PyPI> <file>` (on the server `dc run … api node dist/cli/advisories-import.js`).
  - The import is a single transaction: the ecosystem's old records are deleted, and the archive is read entry by entry and written in groups of 1,000.
    - A broken archive or an archive for another ecosystem is refused; the old data stays as it is, and the reason shows on the card in the "Last attempt" row.
    - One import at a time (PostgreSQL advisory lock; API and command together).
  - Withdrawn (`withdrawn`) records and records with no package in this ecosystem are not imported. `GIT` ranges are ignored.
  - When the data changes, the recorded packages of all repositories are re-matched; Git is not read.
- **Zip reader (our own, no dependency):**
  - Central directory, Zip64, `stored` and `deflate`; CRC check.
  - Limits: 500,000 entries, 1 MiB uncompressed per entry (an entry over it is skipped), 4 GiB in total, compression ratio 1,000, central directory 128 MiB.
  - Encrypted entries and other methods are refused. Files are not extracted to disk.
- **Lock files:**
  - npm: `package-lock.json` / `npm-shrinkwrap.json` (v1–v3), `pnpm-lock.yaml` (v5–v9), `yarn.lock` (v1 and Berry).
  - Python: `requirements*.txt` (only `name==version`), `poetry.lock`.
  - Exact versions only; aliases (`npm:`) with the real package name. `git+`, `file:`, `link:`, `workspace:`, `patch:` are skipped.
  - Searched at every depth; anything under `node_modules/` and `vendor/` is skipped.
  - Limits: 20 MiB and 50,000 packages per file, 100 files per repository. An unreadable file is listed on the tab with its reason.
  - The parsers do not use a YAML/TOML library and never throw an exception.
- **Versions (`@tayyar/shared`):**
  - SemVer 2.0 (including pre-release) and PEP 440 (epoch, pre/post/dev release, local label).
  - OSV events: `introduced`, `fixed`, `last_affected`, `limit`; version list.
  - Fixed version: the value that fixes the highest affected version.
- **Severity:**
  - First the GHSA rating, otherwise the CVSS v3 base score (9.0+ critical, 7.0+ high, 4.0+ moderate, above that low), if neither "unknown".
  - `MAL-…` records are critical, with the "Malicious package" label.
- **Scanning:**
  - A push to the default branch (including web commits and merges), repository creation (with content) and a default branch change queue the repository.
  - The queue follows the same pattern as code search: `FOR UPDATE SKIP LOCKED`, lease, missing or stale scans every 10 minutes.
  - `DEPENDENCY_SCAN_ENABLED=false` turns scanning off.
- **Alert lifecycle:** one alert per (repository, vulnerability, package, file).
  - Open → fixed: the package was updated or removed.
  - Fixed → open: rolled back to a vulnerable version; notified again.
  - Open → dismissed: reason required (`not_used`, `risk_accepted`, `false_positive`, `no_fix`), note optional (at most 500). Stays dismissed on a rescan.
  - Dismissed → open: "Reopen".
- **Permission:**
  - Viewing: `repository.read` (a user who cannot read gets `404`).
  - Dismissing and reopening: the new `security_alert.manage` permission, MAINTAINER and above; disabled in an archived repository.
  - Data status, upload, download: ADMIN. Summary of all repositories: ADMIN and AUDITOR.
- **Notification:**
  - High and critical alerts newly opened in a scan go in one notification to the active users with this permission on the repository (owner, MAINTAINER).
  - Bell and, if the preference is on, email: "[repo] n new security alerts", package names and a link; no vulnerability text.
  - No notification for moderate, low and unknown severity; the same alert is not notified again.
- **Audit:**
  - `security_advisories.imported`: ecosystem, source, record and skipped counts.
  - `security_alert.dismissed`: repository, vulnerability ID, package, reason; no note text.
  - `security_alert.reopened`: repository, vulnerability ID, package.
- **UI:**
  - "Security" and the open alert count in the repository menu (only if there are alerts).
  - Tab: Open / Dismissed / Fixed filter (with counts), severity filter, last scan and its commit, unreadable files.
  - Row: severity, "Malicious package", package, current version → fixed version (or "no fix"), summary, IDs (osv.dev link only for values in ID format), file path, first seen.
  - The dismiss form opens below the row (reason and note).
  - A warning on the tab if the data has never been loaded or is older than 7 days.
  - Administration → Overview: "Vulnerability database" card (per ecosystem last update, source, records, last error; upload; "Update now" if online) and the "Dependency alerts" summary card.
  - Package name, summary and note are text only everywhere.
- **Module:**
  - New `SecurityAlerts` module.
  - The trigger (`DependencyScanCoreModule`) is below RefUpdates and the repository lifecycle; it depends only on configuration. No cycle.
- **Database:**
  - A single migration: `security_advisories`, `security_advisory_packages`, `advisory_sources`, `repository_dependencies`, `dependency_scan_repos`, `security_alerts`.
  - CHECKs, and `repository.security_alert` in the `notifications.type` CHECK.
- **Nginx:** 512 MiB body only on the upload endpoint, request buffering off, 600 s timeout.
- **Docs:** DATABASE_DESIGN §2.10, SYSTEM_ARCHITECTURE (module table, §7.7), SECURITY_ARCHITECTURE (permission table, dependency alerts), RUNBOOK §7, `.env.example`.

No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 22: version and range tables 12 tests) | 419 | ✅ 419/419 |
| `apps/api` unit (Phase 22: lock files 9, zip 6, OSV matching 5, environment 1; role matrix and admin endpoint list updated) | 664 | ✅ 664/664 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 22: `security-alerts` 9 tests) | 749 | ✅ 747/747, 2 skipped (68 files); before and after the import fix |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Phase 22: Security tab 6, admin cards 3; menu test updated) | 466 | ✅ 466/466 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Browser smoke test (development, Chrome; Phase 22 step added) | 50 steps | ✅ 50/50, 0 CSP violations; before and after the fix |
| Browser smoke test (HTTPS staging) | 51 steps | ✅ 51/51, 0 CSP violations; before and after the fix |
| `pnpm db:drift`, `pnpm build`, Nginx `nginx -t` | – | ✅ no drift, clean build, valid configuration |
| gitleaks | – | ✅ no findings |
| Real OSV archives (§4) | 2 archives | ✅ imported |

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| V1 | Version comparison and OSV range evaluation are correct per table tests (SemVer, PEP 440) | Shared: SemVer ordering (pre-release, build metadata ignored), PEP 440 (epoch, `a/b/rc`, `post`, `dev`, local label, normalization), `introduced: 0`, `fixed`, `last_affected`, `limit`, multiple ranges, version list, fixed version, CVSS v3 samples, severity order, `MAL-`. 12 tests |
| V2 | The five lock file formats are parsed; a broken, malicious or oversized file does not crash anything (size limit, time limit), a skipped file is shown with its reason | API unit: each format and version with realistic samples (pnpm v5 `name/version_peer`, v6 empty lines, v9 quoted keys; yarn Berry `git+https` skipped; `npm:` aliases; PEP 503 names), broken and binary input `invalid`, 50,000 package limit, a v1 file 5,000 levels deep without a stack overflow, linear time on large input. e2e: anything under `node_modules/` skipped, a broken `yarn.lock` on the tab with its reason. Web: unreadable file list |
| V3 | A known vulnerable version (test archive) produces an alert, a fixed version does not; when the package is updated the alert becomes "fixed" | e2e: `4.17.15` critical alert (fixed in `4.17.21`), a second record with `fixed: 4.17.12` produced no alert, the withdrawn record was not imported; the pin in requirements a high alert, the `>=` line ignored. On updating to `4.17.21` "fixed" and `fixedAt`; on rollback open again and a second notification. Smoke test: critical alert after a push (`1.4.0 → 2.0.0`) |
| V4 | Vulnerability data can be uploaded from a file in an environment without internet; a broken or zip bomb archive is refused and the old data is not corrupted | e2e: ADMIN upload `202`, two records; broken archive "The file is not a ZIP archive.", record count unchanged; an npm archive as PyPI "no advisories". Unit: zip bomb (ratio and size), lying size, CRC error, encrypted entry, Zip64. Command line and real archives (§4). Smoke test: upload on the card |
| V5 | Online sync downloads only the public archives, and does not download if unchanged; no repository, package or user information in the requests | e2e (local test server): only `GET /npm/all.zip` and `GET /PyPI/all.zip`, no query string, cookie or `Authorization`; on the second run `If-None-Match` and `304`, no import, only the attempt time updated; PyPI missing on the server recorded as `404`, uploaded data kept. Unit: a non-`http(s)` URL refused in configuration |
| V6 | When the data is updated, new alerts appear in existing repositories (without re-reading git) | e2e: the `minimist` record in the new archive produced a moderate alert without rescanning the repository (fixed in `1.2.6`) |
| V7 | Alerts are visible only to users who can read the repository (`404`); dismissing is MAINTAINER+ (`403`), a reason is required, they can be reopened; no note text in the audit record | e2e: outsider `404`; REPORTER and DEVELOPER read but `canManage: false`, DEVELOPER cannot dismiss `403`; invalid reason and a 501-character note `400`; dismissal, second dismissal `409`, staying dismissed on a rescan, reopening and second reopening `409`; audit metadata exactly repository, vulnerability, package, reason. Unit: role matrix. Smoke test: dismissal from the UI (note as text), reopening, no note in the audit log |
| V8 | On a new high/critical alert MAINTAINER+ get a notification (bell, email per preference); no notification on moderate/low or on a rescan | e2e: one notification to the owner (two new alerts, `number: 2`), none to DEVELOPER; no new notification on a rescan; no notification on a new moderate alert; `subject.kind: security` in the list. Web: the notification links to the Security tab. Smoke test: notification in the bell list |
| V9 | Data status and a summary of all repositories in the admin panel; ADMIN only (summary also AUDITOR) | e2e: data endpoint DEVELOPER and AUDITOR `403`; summary AUDITOR and ADMIN `200`, DEVELOPER `403`. Unit: admin endpoint list (role, no PAT). Web: card (missing/stale/error badge, upload with raw body, refusal reason), only the summary for AUDITOR. Smoke test: two cards |
| V10 | Archive upload, alert and dismissal flow in the smoke test; 0 CSP violations | 50/50 in development, 51/51 on HTTPS staging; 0 CSP violations |

## 3. Smoke test steps

ADMIN is the repository owner.

1. The script generated a small OSV archive with one record: a made-up npm package, vulnerable from `0` to `2.0.0`, critical, with a summary containing `<img src=x onerror=…>`.
2. Administration → Overview → "Vulnerability database": ecosystem npm, file chosen, "Upload and import". The card showed "continues in the background"; within a few seconds source "upload", records 1.
3. New repository; version `1.4.0` of the package in `package-lock.json` was pushed with git. The alert opened within a few seconds.
4. "Security" tab: "Critical", package, `1.4.0 → 2.0.0`, summary as text (no image, the script did not run), osv.dev link, count 1 in the menu. Security notification in the bell list.
5. "Dismiss": reason "Risk accepted", note `<b>not metin</b>`. "No open alerts."; in the "Dismissed" filter the reason and note as text. Open again with "Reopen".
6. `security_alert.dismissed` (with reason, without note) and `security_alert.reopened` in the audit log.
7. The repository in the "Dependency alerts" card on the overview, with a link to the Security tab.

Screenshots (light and dark theme) were checked: the tab, counter, row and filters look right.

## 4. Real OSV archives

The test archives are small and synthetic. To check the format and size of real data, two public archives (GET only, 2026-12-14) were imported into the development database with the command line:

| Archive | Size | Records (package rows) | Time | Memory |
|---|---|---|---|---|
| `PyPI/all.zip` | 38.7 MB | 26,620 | 10.5 s (including build) | – |
| `npm/all.zip`, first version (Prisma `createMany`) | 224.3 MB | 233,623 (236,798) | 34.6 s | peak heap 1,090 MB, RSS 1.2 GB; not enough memory with a 256 MB heap limit |
| `npm/all.zip`, fixed (`jsonb_to_recordset`) | 224.3 MB | 233,623 (236,798) | 16 s | peak heap 333 MB; also passed with a 192 MB heap limit (peak 125 MB, RSS 380 MB) |

- Parsing alone (without the database) uses a peak of 123 MB heap; the memory was being held in the database write layer. Prisma's `createMany` calls stayed in the heap at ~1 GB until the transaction finished. Since the API's memory limit is 2 GB, this was not acceptable.
- Fix: each group is written with a single JSON parameter via `INSERT … SELECT FROM jsonb_to_recordset(…)` (parameterized `$executeRaw`, no raw SQL concatenation). Record and package row counts match what parsing counted; ranges, aliases and dates are stored correctly.
- After the fix, the gate, the `security-alerts` e2e, the full e2e and both smoke tests were run again (the counts in the §1 table are from these runs).
- The package list did not leave the system: the download was a plain GET, and the request contained only the archive path.

## 5. Failed runs

- **Gate, first run:** web lint gave two errors: `Date.now()` during render on the Security tab (React purity rule) and an unescaped `'`. The data's staleness is now computed in the API (`database[].stale`).
- **Gate, second run:** the environment defaults test did not expect the three new variables; the test was updated and a test for `ADVISORY_SOURCE_URL` validation was added.
- **e2e, during development:** the `reason` field of the dismiss request collided with the ADMIN override reason in the permission check (`400 reason_not_applicable`). The field became `dismissedReason`.
- **Memory on the real npm archive:** the first version went up to 1.2 GB (§4). The import write was changed; the measurement and tests were redone.
- **Command line:** `pnpm --dir <repo> advisories:import … all.zip` run from another directory could not find the relative path (exit 2). The relative path is relative to the repository root; this is in the guide, and an absolute path works from anywhere.
- The full e2e, development and staging smoke tests passed on the first attempt in both rounds (before and after the import fix).

The Phase 22 migration was applied to the smoke database (`tayyar_smoke`). Then the development stack was returned to its normal state. On staging the `migrate` service applied the migration during deployment.

## 6. Known limitations and findings

- **Staging's npm vulnerability data is the smoke test archive.** The smoke test replaces the npm data with a one-record archive. To see real alerts on staging, the real archive must be uploaded.
- **CVSS v4 is not calculated.** Records without a GHSA rating that have only a CVSS v4 vector show as "unknown".
- **Default branch and lock files only.** Repositories with only `package.json` are not scanned; the tab says there is no lock file. Other branches and PRs are not scanned.
- **Development dependencies are not separated.** Every package in the lock file is matched the same way (GitHub also does not separate them in most formats).
- **No automatic update PRs** (out of scope in ADR-074).
- **One process during import.** The import state (`busy`) is kept inside the API process; if the command line and the API try at the same time, the database lock refuses the second with "Another import is running".
- **Pre-existing finding (not fixed, from Phase 19):** PR comment email recipients are not filtered by read permission ([PROJECT_STATUS](../PROJECT_STATUS.md) "Open issues").
