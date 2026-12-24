# Phase 22: Dependency Security Alerts Implementation Plan

> **Status:** Approved (2026-12-14: "approved, start"), implemented; test report [PHASE_22_TEST_REPORT](PHASE_22_TEST_REPORT.md), approved by the product owner (2026-12-14) · **Date:** 2026-12-14 · **Approval:** Phase 21 approval and "move on to the next one in #20"; Q9 ("support both"), display ("a separate Security tab"), notification ("MAINTAINER+ on high/critical") 2026-12-14

Source: GitHub issue #18, [ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074).

Lock files in repositories are scanned, and package versions with known vulnerabilities show as alerts on the "Security" tab of the repository page. For high and critical vulnerabilities, the repository's maintainers are notified. The vulnerability list (OSV) is downloaded daily if there is internet access; otherwise an ADMIN uploads it from a file. A repository's package list is never sent outside.

## 1. Decisions

| # | Decision | ADR-074 |
|---|---|---|
| 1 | Vulnerability data from the OSV bulk archives (npm, PyPI); only the needed fields into the local PostgreSQL; a withdrawn record produces no alert | §1 |
| 2 | Online daily download (off by default, GET only, ETag) and offline ADMIN upload (512 MiB) plus CLI; replacement in a single transaction; our own zip reader, zip bomb limits | §2 |
| 3 | `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `requirements.txt` (pinned), `poetry.lock`; default branch; limits; line-based parsers; SemVer and PEP 440 | §3 |
| 4 | Push to the default branch → scan queue; when the data is updated, all repositories are re-matched | §4 |
| 5 | Alert `open` / `fixed` / `dismissed`; dismissing with a reason, reopening | §5 |
| 6 | Severity: GHSA, otherwise CVSS v3, otherwise unknown; a malicious package is critical | §6 |
| 7 | Viewing `repository.read`; dismissing `security_alert.manage` (MAINTAINER+); data and summary ADMIN (summary also AUDITOR) | §7 |
| 8 | On a new high/critical alert, bell and email for MAINTAINER+, one notification per scan | §8 |
| 9 | "Security" tab and count; data card and repository summary in the admin panel | §9 |
| 10 | Audit: import, dismissal, reopening (no content and no note text) | §10 |

## 2. Database

Migration `phase22_dependency_alerts`:

- `security_advisories`: `id` (OSV ID, PK), `ecosystem` (`npm` | `PyPI`), `aliases text[]`, `summary` (≤ 500), `severity` (`critical | high | moderate | low | unknown`), `malicious bool`, `published_at`, `modified_at`.
- `security_advisory_packages`: `advisory_id → security_advisories` (CASCADE), `ecosystem`, `name` (normalized), `ranges jsonb` (events), `versions text[]`; index `(ecosystem, name)`.
- `advisory_sources`: per ecosystem `source` (`online | upload | cli`), `etag`, `last_modified`, `imported_at`, `advisory_count`, `last_error`.
- `repository_dependencies`: `repository_id → repositories` (CASCADE), `commit_sha`, `manifest_path`, `ecosystem`, `name`, `version`; index `(ecosystem, name)`. Also `dependency_scan_repos`: queue (`QUEUED | SCANNING | DONE | FAILED`, `scanned_commit`, `skipped jsonb`).
- `security_alerts`: `id uuid`, `repository_id`, `advisory_id` (not RESTRICT: if the record is deleted the alert is set to `fixed`, the link is kept as text), `ecosystem`, `package_name`, `version`, `fixed_version`, `manifest_path`, `severity`, `state` CHECK, `dismissed_reason` CHECK, `dismissed_note` (≤ 500), `dismissed_by_id → users`, `dismissed_at`, `fixed_at`, `created_at`, `updated_at`; `UNIQUE (repository_id, advisory_id, package_name, manifest_path)`.
- `repository.security_alert` in the `notifications.type` CHECK; `security_alert.manage` (MAINTAINER) in the permission matrix.

## 3. Work items

| ID | Work | Test |
|---|---|---|
| P22-01 | ADR-074, plan; DATABASE_DESIGN, SYSTEM_ARCHITECTURE (new `SecurityAlerts` module and flows), SECURITY (data input, zip limits, privacy, permission), roadmap, issue #18 | – |
| P22-02 | Shared: SemVer and PEP 440 comparison, OSV range evaluation, severity (GHSA, CVSS v3 score); schemas (alert, list, dismiss request, data status) | unit: table tests (pre-release, epoch, post/dev, `introduced: 0`, `last_affected`, multiple ranges, version list), CVSS samples |
| P22-03 | Lock file parsers (5 formats), name normalization (npm scoped names, PEP 503), limits | unit: real sample files, broken/truncated/oversized input, nested `node_modules`, aliases (`npm:`), `git+`/local dependencies are skipped |
| P22-04 | Zip reader (central directory, Zip64, deflate) and OSV import (streaming, validation, replacement in a single transaction); CLI | unit: small sample archives, Zip64, broken archive, zip bomb, very large input; e2e: import and preservation of old data |
| P22-05 | Migration; scan queue (push trigger, job), finding files in the default branch tree, dependency list, matching and alert lifecycle; re-matching when the data is updated | e2e: a vulnerable version produces an alert, a fixed version does not, an update sets `fixed`, a rollback reopens it, new data produces alerts in old repositories, a repository without lock files |
| P22-06 | Online sync (scheduler, `ETag`, error record) and ADMIN upload endpoint (streamed to disk, size limit, Nginx) | e2e: download from a local test server; no download on the second run; no repository information in the requests; non-ADMIN `403`; audit |
| P22-07 | Endpoints: `GET …/security/alerts` (filters, counts), `POST …/security/alerts/:id/dismiss`, `POST …/reopen`; `GET/POST /admin/security/advisories…`, `GET /admin/security/summary`; notifications | e2e: a user who cannot read gets `404`, DEVELOPER cannot dismiss `403`, reason required, audit content; MAINTAINER+ notification on high/critical, none on moderate, no repeats; summary ADMIN/AUDITOR |
| P22-08 | UI: repository "Security" tab (count, filters, rows, dismiss form, reopening) | component tests (XSS: `<img onerror>` in package name and summary) |
| P22-09 | UI: data card in the admin panel (status, upload, update now, older-than-7-days warning) and repository summary table; notification text | component tests |
| P22-10 | Smoke test (development and HTTPS staging; a small OSV sample archive is uploaded), test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 4. Exit criteria

| # | Criterion |
|---|---|
| V1 | Version comparison and OSV range evaluation are correct per table tests (SemVer, PEP 440) |
| V2 | The five lock file formats are parsed; a broken, malicious or oversized file does not crash anything (size limit, time limit), a skipped file is shown with its reason |
| V3 | A known vulnerable version (test archive) produces an alert, a fixed version does not; when the package is updated the alert becomes "fixed" |
| V4 | Vulnerability data can be uploaded from a file in an environment without internet; a broken or zip bomb archive is refused and the old data is not corrupted |
| V5 | Online sync downloads only the public archives, and does not download if unchanged; no repository, package or user information in the requests |
| V6 | When the data is updated, new alerts appear in existing repositories (without re-reading git) |
| V7 | Alerts are visible only to users who can read the repository (`404`); dismissing is MAINTAINER+ (`403`), a reason is required, they can be reopened; no note text in the audit record |
| V8 | On a new high/critical alert MAINTAINER+ get a notification (bell, email per preference); no notification on moderate/low or on a rescan |
| V9 | Data status and a summary of all repositories in the admin panel; ADMIN only (summary also AUDITOR) |
| V10 | Archive upload, alert and dismissal flow in the smoke test; 0 CSP violations |

## 5. Out of scope

- Automatic update PRs (Dependabot updates).
- Ecosystems other than npm and PyPI (Go, Maven, Composer…).
- Guessing versions from `package.json` or unpinned `requirements.txt` lines; only exact versions are scanned.
- Scanning branches other than the default branch, and PRs.
- Analysis of whether the vulnerability is actually reachable from the code.
