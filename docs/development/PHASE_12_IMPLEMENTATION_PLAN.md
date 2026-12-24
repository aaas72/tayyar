# Phase 12: Built-in CI Implementation Plan

> **Status:** In progress · **Date:** 2026-12-08 · **Approval:** product owner ("fine, we can continue … we can continue with the development"); webhooks had been chosen first, and once it became clear that the company has no CI tool, the plan switched to built-in CI
> Related: [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) · [ADR-059](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-059) (postponed) · [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) (protected branches) · [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) (outbox, HKDF) · [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056) (networks, firewall) · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md)

Phase 12 adds built-in CI to the platform. Once a `.tayyar/ci.yml` is placed in a repository, lint, test and build run automatically on every push and PR. The result is shown in the PR. A "no merge until checks pass" rule can be set on a protected branch.

Jobs run with a separate runner in disposable containers isolated from the platform. The goal is that teams building sites with Claude merge code that compiles and is tested, not code that "seems to work".

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Scope: `.tayyar/ci.yml`, push/PR triggers, rerun and cancel, live log, CI secrets, commit statuses, required checks, failure notification. No `needs`, matrix, cache, artifacts, scheduling or webhooks | ADR-060 §1 |
| 2 | YAML configuration, a plain subset (`on`, `jobs.<name>.image/timeout/env/steps[].name/run`); read from the commit itself | §2 |
| 3 | One run per commit; a new push to the same branch cancels the queued ones; no CI in archived repositories | §3 |
| 4 | Separate runner (`apps/runner`): only it has the Docker socket; it talks to the API over the internal network with a token; Docker Engine API, no CLI/shell | §4 |
| 5 | Source from the API via `git archive`; the runner does not run `git` | §5 |
| 6 | Disposable, unprivileged, resource-limited container; separate `ci-jobs` network (internet available, internal networks closed by the firewall) | §6 |
| 7 | Only images allowed by an ADMIN | §7 |
| 8 | Repository CI secrets encrypted, masked in the log | §8 |
| 9 | `ci/<job>` commit statuses, checks on the PR, required checks on a protected branch | §9–10 |
| 10 | Viewing `repository.read`, rerun/cancel DEVELOPER, secrets MAINTAINER, images ADMIN | §11 |
| 11 | Logs in the database (≤ 4 MB/job), runs 90 days, logs 30 days | §12 |
| 12 | The interface term and layout are asked with visual mockups. **Choice (2026-12-08):** "CI" in the menu; on the run page jobs on the left, the selected job's steps and log on the right (the failed step comes expanded). The box on the PR is called "Checks"; the list is a table; if there is no CI, a suggested configuration | §14 |

## 2. Data model (new migration `phase12_ci`)

| Table | Columns (summary) | Constraints |
|---|---|---|
| `ci_runs` | `id`, `repository_id`, `number`, `sha`, `branch`, `title` (commit subject; additional migration `phase12_ci_title`), `event` (`push`/`pull_request`/`rerun`), `pull_request_id`, `triggered_by_id`, `state`, `config_error`, `rerun_of_id`, `created_at`, `started_at`, `finished_at` | `(repository_id, number)` unique; `sha` 40/64 hex; state fixed list; index `(repository_id, created_at desc)`, `(repository_id, sha)` |
| `ci_jobs` | `id`, `run_id`, `name`, `image`, `env` (jsonb), `timeout_minutes`, `state`, `lease_token_hash`, `leased_until`, `runner_name`, `log_bytes`, `log_truncated`, `started_at`, `finished_at`, `error` | `(run_id, name)` unique; name `^[A-Za-z0-9_-]{1,64}$`; index `(state, created_at)` |
| `ci_steps` | `job_id`, `index`, `name`, `script`, `state`, `exit_code`, `started_at`, `finished_at` | PK `(job_id, index)`; script ≤ 16 KB |
| `ci_log_chunks` | `job_id`, `seq`, `step_index`, `content`, `created_at` | PK `(job_id, seq)` |
| `ci_secrets` | `id`, `repository_id`, `name`, `ciphertext`, `key_id`, `created_by_id`, `updated_at`, `created_at` | `(repository_id, name)` unique; name format CHECK |
| `ci_allowed_images` | `id`, `pattern`, `note`, `created_by_id`, `created_at` | `pattern` unique, format CHECK |
| `commit_statuses` | `id`, `repository_id`, `sha`, `context`, `state`, `description`, `target_url`, `ci_job_id`, `created_at` | index `(repository_id, sha, context, created_at desc)` |
| `repositories` | + `next_ci_run_number` | – |
| `protected_branches` | + `required_status_checks` (text[], ≤ 20) | – |
| `notifications` | + `ci_run_id` (nullable FK, cascade); type `ci_failed` | – |

`tayyar_app` privileges as on the existing tables. When a repository is deleted, everything cascades.

## 3. API (summary)

| Endpoint | Permission |
|---|---|
| `GET …/ci/runs?branch=&state=&page=`, `GET …/ci/runs/:number` (jobs, steps) | `repository.read` |
| `GET …/ci/jobs/:id/log?after=` (chunks, for live following) | `repository.read` |
| `POST …/ci/runs/:number/rerun`, `POST …/ci/runs/:number/cancel` | `ci.run` |
| `GET …/commits/:sha/statuses` (latest statuses + combined) | `repository.read` |
| `GET …/ci/secrets`, `PUT/DELETE …/ci/secrets/:name` (the value is never returned; ≤ 50 per repository) | `repository.settings` |
| `GET /api/v1/admin/ci` (runner status, queue, images), `POST /api/v1/admin/ci/images`, `DELETE /api/v1/admin/ci/images/:id` | ADMIN (read AUDITOR) |
| Internal: `POST /internal/ci/claim`, `GET /internal/ci/jobs/:id/source`, `POST …/heartbeat`, `POST …/log`, `POST …/steps/:index`, `POST …/finish` | runner token + job lease token |

Schemas are in `@tayyar/shared` (zod). Route coverage tests are extended.

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P12-01 | ADR-060, plan, roadmap; SYSTEM_ARCHITECTURE, SECURITY, DATABASE_DESIGN, GIT_ENGINE_DESIGN | – |
| P12-02 | `ci.yml` schema and parser (`@tayyar/shared`): limits, branch patterns, errors with line numbers, image pattern matching | Unit: valid/invalid examples, dangerous YAML types are rejected, limits |
| P12-03 | Migration and schema, `tayyar_app` privileges, permission `ci.run` | e2e schema: constraints, cascade; unit: role × permission |
| P12-04 | Triggering: creating runs on ref updates (push, web merge) and PR events, deduplication, cancelling queued runs, recording configuration errors | e2e: push → run, none for a non-matching branch, one run for the same commit, a new push cancels the old queue, with the error line, none in an archived repository, none when the transaction is rolled back |
| P12-05 | Internal runner API: leasing (`SKIP LOCKED`), lease token, `git archive` source, log chunks (masking, 4 MB limit), step/job results, heartbeat, cancel, lost-runner timeout; writing commit statuses | e2e (fake runner): two runners cannot take the same job, wrong token `401`, no access to another job's source, secret masking, limit exceeded, `error` on timeout, statuses `pending→success/failure` |
| P12-06 | User API: list, detail, log, rerun, cancel, statuses, secrets, ADMIN image list; audit; `mfa-rekey` also re-encrypts the secrets | e2e: permissions (`404` for those who cannot see, REPORTER cannot cancel), the secret value is in no response and is encrypted in the database, no value in audit metadata, decrypts after rekey |
| P12-07 | Runner (`apps/runner`): Docker Engine API client (unix socket, `http`), image pull, container creation (limits, privileges, network, user), source upload, running steps in order, log streaming (stdout/stderr demultiplexing), timeout, cancel, cleanup, cleanup of leftovers on startup | Unit (fake Docker API); integration (real Docker, `TAYYAR_DOCKER_TESTS=1`): successful/failed step, timeout, cancel, container not root and unprivileged, no socket/host directory, cannot reach the internal network, cleanup |
| P12-08 | Required checks on a protected branch; merge check; checks on the PR | e2e: `409 merge_blocked` (with names) while a required context is missing/failed/pending, merge after `success`, required again when the head changes |
| P12-09 | Notification: failed run (in-app + email preference); retention periods (scheduler) | e2e: who gets the notification, no email when the preference is off; cleanup |
| P12-10 | Compose: `runner` service (dev, staging, prod), `gitint` (internal API) and the new `ci-jobs` network, `ci_runner_token` secret; INSTALL firewall rule and separate VM option | Staging: the job runs; the job container cannot reach the API/database; compose validation in CI |
| P12-11 | Interface: mockups → product owner's choice; CI tab (list, run page, live log, ANSI colors), suggested configuration, checks on the PR, icon in the commit list, required checks in the protected branch form, CI secrets, CI images and runner status in administration | Component tests; accessibility; CSP |
| P12-12 | Smoke test: in a sample website repository push → successful run; broken commit → failed, merge blocked by a required check; demo data | Browser smoke test (development and staging HTTPS), 0 CSP violations |
| P12-13 | Test report, PROJECT_STATUS, README (CI user guide, sample configurations) | – |

## 5. Completion criteria

| # | Criterion |
|---|---|
| L1 | In a repository with `.tayyar/ci.yml`, push and PR start a run; a configuration error is shown clearly (with its line) |
| L2 | The job runs in a container with an allowed image, as a non-root user, unprivileged, resource-limited and unable to reach the platform's internal networks; when it finishes, the container is deleted |
| L3 | The log can be followed live; secret values do not appear in the log; exceeding the limit truncates it |
| L4 | Rerun and cancel work; if the runner goes down, the job becomes `error` and the platform does not get stuck |
| L5 | Commit statuses appear on the PR and in the commit list; cannot merge until required checks succeed |
| L6 | Secrets are write-only, stored encrypted, survive the MFA key rotation; no value in the audit log |
| L7 | Permissions: `404` for those who cannot see, REPORTER cannot rerun, DEVELOPER cannot see/write secrets |
| L8 | The interface matches the mockup the product owner chose; component tests; 0 CSP violations in the smoke test |
| L9 | Phase 1–11 tests pass; CI green; staging starts with the runner and the sample job passes; CI history stays after backup/restore |

## 6. Risks

| Risk | Mitigation |
|---|---|
| User code escapes the container and takes over the host | Unprivileged, non-root, `no-new-privileges`, seccomp, no socket or host directory; no Docker in the API; separate VM and gVisor option in INSTALL |
| The job container reaches internal systems (database, API) | Separate `ci-jobs` network, not connected to the platform networks; the firewall blocks private networks; verified on staging |
| Secrets leak via the log | Masking; write-only; README warning (masking is an accident preventer) |
| A bad configuration overloads the server (infinite loop, large log) | Time limit, CPU/memory/process limit, concurrency limit, log limit |
| The server has no internet access (images, npm) | `CI_HTTP_PROXY`, mirror registry; Q9 open question |
| The runner or Docker crashes | Heartbeat timeout, cleanup on startup, runner status and alert in administration |
