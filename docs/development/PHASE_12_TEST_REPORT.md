# Phase 12 Test Report: Built-in CI

> **Date:** 2026-12-09 · **Scope:** P12-01 – P12-13 ([plan](PHASE_12_IMPLEMENTATION_PLAN.md), [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)) · **Status:** Awaiting the product owner's approval

## 1. Summary

Every repository has built-in CI. The `.tayyar/ci.yml` file at the repository root defines the jobs. On every push and pull request update, jobs run on the server's runner in disposable containers. The result is shown on the commit, in the commit list and on the pull request ("Checks").

- **Configuration:** Jobs, steps, image, timeout, environment variables and branch patterns. Errors are shown in Turkish and with the line number; a suggestion for a misspelled field, and "put it in quotes" where YAML reads a boolean/number instead of text. If the file is missing, the CI page suggests a ready-made configuration for website projects.
- **Isolation:**
  - The runner is a separate service; only it has the Docker socket. No Docker in the API.
  - Jobs run with images from the allowlist, as user uid 1000, unprivileged (`CapDrop ALL`), `no-new-privileges`, with a 4 GB / 2 CPU / 1 024 process limit.
  - Jobs are on the `tayyar-ci-jobs` network set up by the runner. This network reaches the internet but cannot reach the platform's networks or other jobs (verified on staging, §4).
  - The source code comes via `git archive`; the runner does not run `git`.
- **Secrets:** Per repository, write-only. Stored encrypted (a key derived from the MFA key), re-encrypted together with `mfa-rekey`, masked as `***` in logs, only the name in the audit log.
- **Required checks:** `ci/<job>` contexts can be made required in a branch protection rule. Merge before success gives `409 merge_blocked` (`status_checks`).
- **Operations:**
  - The log is truncated at 4 MB per job and kept for 30 days; runs are kept for 90 days.
  - A job not picked up within a day ends with an error.
  - The job of a runner that goes silent becomes `error`.
  - If a job has been waiting for more than 15 minutes and no runner is online, ADMINs get a "No CI runner" alert.
  - On a failed run, the person who pushed and the PR author get a notification (email according to the preference).
- **Interface (the product owner's choice):** "CI" in the menu. The run page uses layout A: jobs on the left, the selected job's steps and live log on the right; the failed step is expanded automatically. ANSI colors are shown with classes (no HTML and no inline style). Also "Checks" on the PR and commit page, an icon in the commit list, CI secrets in the repository settings and Administration → CI (runner status, queue, image list).

Migrations: `20261209090000_phase12_ci`, `20261209100000_phase12_ci_title`, `20261209110000_phase12_ci_runner_alert`. New dependency: `yaml` (API; ADR-060 §2). The runner only uses Node's built-in modules.

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 7 | ✅ 7/7 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Phase 12: +68; `ci.yml` schema, CI and status schemas) | 280 | ✅ 280/280 |
| `apps/api` unit (Phase 12: +40; configuration parser, log masking, alert) | 516 | ✅ 516/516 |
| `apps/api` e2e (real PostgreSQL `tayyar_test`, real `git`; Phase 12: +47, 5 new files) | 651 | ✅ 649/649, 2 skipped (Docker tests, separately below) (55 files) |
| `apps/api` e2e, real runner and Docker (`TAYYAR_DOCKER_TESTS=1`) | 2 | ✅ 2/2 |
| `apps/runner` (new; 36 without Docker, +4 with real Docker) | 40 | ✅ 40/40 |
| `apps/web` (Phase 12: +17) | 360 | ✅ 360/360 |
| Browser smoke test (development, Chrome, runner on the host) | 34 steps | ✅ 34/34, 0 CSP violations, 0 unexpected console errors |
| Browser smoke test (HTTPS staging, runner in compose) | 35 steps | ✅ 35/35, 0 CSP violations, 0 unexpected console errors |
| Staging backup/restore (DR drill) | §5 | ✅ CI tables the same, the runner connected with a new token, job successful with the restored secret; 25 s from restore to a working state |
| Demo data (`pnpm db:seed:demo`, empty database, runner on) | §6 | ✅ `randevu/sunucu` CI successful |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") and `pnpm build` are clean. GitHub CI green on `694f2bd`: lint/typecheck/test/build, gitleaks, Docker images (five images including the runner image; Trivy and non-root user check).

## 2. Completion criteria (L1–L9)

| # | Criterion | Evidence | Result |
|---|---|---|---|
| L1 | Push and PR start a run; configuration error with its line | `ci-trigger.e2e` (9: repository without configuration, branch pattern, one run per commit, a new commit cancels the queued one, broken file with its line, disallowed image, `pull_request` only, rolled-back transaction); `ci-config.spec` (parser, limits, suggestions, boolean hint); `ci-api.e2e` "configuration error … with its line" | ✅ |
| L2 | Allowed image, uid 1000, unprivileged, limited, cannot reach internal networks, container deleted | `docker.int.spec` (real Docker: uid 1000, no privileges, no socket, container deleted; root operations rejected; timeout; job network with its bridge name and traffic between jobs blocked); `job.spec` (container definition: `CapDrop ALL`, `no-new-privileges`, memory/CPU/process limit, CI network only); on staging no access from a job container to the API, PostgreSQL, `api-internal` or another job, internet available | ✅ |
| L3 | Live log, secret not visible, truncated at the limit | `ci-runner-api.e2e` "masks secrets … cuts the log at 4 MB"; `ci-log.spec`; `ci-api.e2e` log pagination; `ci-docker.e2e` mask in a real job; in the smoke test `token=***` in the log, colors as classes | ✅ |
| L4 | Rerun and cancel; `error` if the runner goes down | `ci-api.e2e` cancel and re-run (`403` for REPORTER); `ci-runner-api.e2e` heartbeat (cancel, timeout), sweep (silent runner, archived repository), a queue older than a day; `job.spec` cancel, timeout, lease loss, runner shutdown; `ci_runner` alert when there is no runner (`alerts.spec`, `alerts.e2e`) | ✅ |
| L5 | Statuses on the PR and in the commit list; no merge without the required check | `pull-merge.e2e` "required checks … 409 merge_blocked"; `ci-api.e2e` combined status; `ci.test.tsx` (Checks box, the page refreshes when the status changes); smoke test: merge blocked on the failed PR, merge after the fix | ✅ |
| L6 | Secrets write-only, encrypted, survive MFA rotation, no value in the audit log | `ci-api.e2e` "secrets: MAINTAINER writes, nobody reads …"; `mfa-rekey.e2e` "moves CI secrets too"; in the DR drill a job with the restored secret was successful and masked (§5) | ✅ |
| L7 | `404` for those who cannot see, REPORTER cannot rerun, DEVELOPER cannot see secrets | `ci-api.e2e` "hides everything …" (404), cancel/re-run role checks, DEVELOPER `403` in the secrets test; admin image list: ADMIN manages, AUDITOR reads, others `403` | ✅ |
| L8 | Interface matching the chosen mockup, component tests, 0 CSP violations | Layout A (jobs on the left, failed step expanded), menu "CI", "Checks" on the PR; `ci.test.tsx` (10), `ci-admin-view.test.tsx` (2), `lib/ci.test.tsx`; 0 CSP violations in both smoke tests; screenshots checked in light and dark themes | ✅ |
| L9 | Phase 1–11 tests pass; CI green; staging starts with the runner; CI history stays after DR | §1 table; on staging the runner is healthy, the jobs in the smoke test passed (§4); DR drill (§5) | ✅ |

## 3. Smoke test

A CI flow enabled with `UI_SMOKE_CI=1` was added to `apps/web/scripts/ui-smoke.mjs` (3 steps):

1. In Administration → CI the runner is "Online". In the new `ci-site` repository the CI page shows the suggested configuration. In the repository settings the `SITE_TOKEN` secret is added and its value is never shown again.
2. `.tayyar/ci.yml` (node:20; Source, Secret, Test steps) and a test that produces colored output are pushed. The run succeeds; `token=***` in the log, colors as classes (`<span>`, no inline style); a success icon in the commit list.
3. The protection rule for `main` makes `ci/build` required. A commit on the `bozuk` branch breaks the test, and a PR is opened from it. On the PR "Checks" failed and merge is blocked; the run page shows the failed step expanded (exit code 1, red line); the failure notification arrives. After the fixing push the checks pass and the PR is merged.

| Environment | Result |
|---|---|
| Development (`next start` + API, runner on the host, Docker Desktop) | 34/34 steps, 0 CSP violations, 0 unexpected console errors |
| Staging (HTTPS, `runner` service in compose) | 35/35 steps (including Git HTTPS and SSH), 0 CSP violations, 0 unexpected console errors |

Note (2026-12-11): In the development run the API and the runner run from `dist`; the gate does not rebuild this output and the run was done with the API build dated 2026-12-09 16:51. That build contained all of the CI code; the only API change added later (the runner alert) is not exercised in the smoke test. The staging run was done with images built from the current code. The smoke script now builds the API and the runner too; after MFA was disabled, the development run repeated with a fresh build passed 33/33 (the MFA step was reduced to one step), 0 CSP violations.

The first run found an interface bug: while the failed check was visible on the PR, the merge box kept saying "pending" (§7).

## 4. Staging

- The staging images were rebuilt from the new code (including the runner image). The `migrate` job applied `20261209110000_phase12_ci_runner_alert`; the stack started healthy, the runner works without restarting and set up the `tayyar-ci-jobs` network itself.
- Isolation (in P12-10, from a job container on staging): no connection could be made to the API, PostgreSQL and `api-internal` addresses; another job on the same network could not be reached; internet access is available.
- The smoke test passed with the result in §3.

## 5. Backup and restore (L9)

The Phase 10 procedure (INSTALL §9) was repeated with CI checks (`node scripts/deploy.mjs staging`; local staging only):

1. The row count and content digest of the CI tables were taken (`ci_runs`, `ci_jobs`, `ci_steps`, `ci_log_chunks`, `ci_secrets`, `ci_allowed_images`, `commit_statuses`, the run counter per repository).
2. A backup was taken. The stack, the volumes and all secrets except the MFA/backup key were deleted.
3. New installation: secrets were regenerated (including `ci_runner_token`), the two keys stayed the same. Restore, starting the stack.

| Check | Result |
|---|---|
| Restore | Database and 7 bundles verified; 12 repositories, 0 fsck errors, reconciliation clean |
| Sign-in + TOTP, counts, audit chain, HTTPS clone | ✅ (239 records, 0 anchor findings) |
| CI tables | all 8 digests the same (4 runs, 1 secret) |
| Runner | Connected with the new `ci_runner_token` without restarting (seen after the restart) |
| Restored secret | Run #1 was rerun → #5 successful; `token=***` in the log, no value |
| Duration | 25 s from restore to a working state; 66 s for the whole drill |

In the first attempt the TOTP check gave `401`. The cause was the test setup, not the product: the staging smoke test resets the administrator's MFA and enrolls it again, while the drill used the old TOTP key. MFA was enrolled again, the drill was run from the start and all of it passed.

## 6. Demo data

`scripts/seed-demo.mjs` adds `.tayyar/ci.yml` to the `randevu/sunucu` repository: `node:22-alpine`, `node --experimental-strip-types src/takvim.test.ts` (no extra dependency). On an empty database, with the runner on:

- The seed completed (users, projects, issues, PRs, releases).
- `randevu/sunucu` #1 (push, `main`) successful. Log: image, source code ready, command, green "✓ takvim testleri geçti" ("calendar tests passed").

## 7. Found and fixed

| # | Finding | Where it was found | Fix |
|---|---|---|---|
| 1 | Compose does not create a network that no service uses; the runner kept restarting with `network.missing` | Staging | The runner sets up the job network itself (`tayyar-ci` bridge, traffic between jobs blocked, `tayyar.ci=1` label); the INSTALL §3 firewall rule is based on this bridge name |
| 2 | `run: true` is read as a boolean in YAML; the error message did not say why | Docker e2e | The message says "Put it in quotes" (for booleans and numbers) |
| 3 | While the check showed as failed on the PR, the merge box said "Check ci/build: pending" | Smoke test | The "Checks" box refreshes the PR when the status changes; component test added |
| 4 | On the run page the step's command appeared twice (definition and log) | Screenshot | The command comes from the definition until the log arrives; afterwards only from the log |
| 5 | The Docker e2e left the `alpine:3*` it added to the allowlist, and two tests failed in the next e2e run | Full e2e | The test deletes the entry at the end |
| 6 | gitleaks caught the made-up secret value in the Docker e2e (`generic-api-key`); CI was red on `8c93eda` and `5ce5183` | GitHub CI | The value is generated at run time; the finding in the old commit is in `.gitleaksignore` with its justification |

## 8. Known limitations

- No cache, artifacts, matrix, dependencies between jobs or manual triggering (out of ADR-060 scope). Every job downloads its dependencies again.
- The runner is on the same server as the platform (accepted by the product owner). The Docker socket is root-equivalent on the host; a container escape takes over the host. INSTALL §11 describes moving the runner to a separate virtual machine and optional gVisor.
- The jobs' internet access depends on the server's network (open question Q9): without access, a proxy server (`CI_HTTP_PROXY`) or a local mirror is needed.
- Secret masking prevents accidents, not malice: a step can print a secret split up or encoded. Secrets should be values that everyone who can write to the repository is trusted with (README warning).
- The firewall rule (INSTALL §3, `tayyar-ci` bridge) is ready syntactically; its effect on traffic will be verified on the real server (together with P10-13). On Docker Desktop the isolation between bridges already cuts off the platform networks (§4).
