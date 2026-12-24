# Phase 10 Test Report: Production (Staging)

> **Date:** 2026-12-08 · **Scope:** P10-01 – P10-12 ([plan](PHASE_10_IMPLEMENTATION_PLAN.md), [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056)) · **Open:** P10-13 (installation on the company server, server awaited) · **Status:** Awaiting product owner approval

## 1. Summary

Following the product owner's decisions (staging first, certificate from a file, company network/VPN only, built-in monitoring and email alerts), the production configuration was prepared. The configuration was tried from start to finish in the local staging environment. Since the company server does not exist yet, **installation on the real server (P10-13) was not done**. Three server-specific steps could not be run on staging (Docker Desktop on macOS) and are marked "to be verified on the server" in the guide: firewall rules, the systemd timer actually running, `chattr +a`.

- **Production configuration:**
  - `docker-compose.prod.yml` is self-contained; staging uses the same file with a small override.
  - Secrets only in files. TLS certificate from a file.
  - Migration in a separate job; the API runs without DDL privileges.
  - Limits, log rotation and hardening on all services.
- **Alerts (ADR-056 §7):** Disk, long write freeze, backup age and failure, audit chain, failed email and reconciliation findings open an alert. Email goes to active ADMINs only when the state changes and as a reminder once every 24 hours. The overview screen has an Alerts section.
- **Security:**
  - ZAP (HTTPS) FAIL 0, WARN 0.
  - 0 fixable high/critical vulnerabilities in four images (Trivy, in CI on every push).
  - TLS 1.0/1.1 is rejected.
  - 0 CSP violations in the browser smoke test.
  - Details: [ZAP_REPORT_PHASE_10](../security/ZAP_REPORT_PHASE_10.md).
- **DR drill (exit criterion J9):** Staging was deleted completely and brought back from a backup into a new installation. Data, audit chain, MFA, Git and the SSH host key came out the same. From restore to a working state took 25 seconds ([DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) §4).
- **Guides (J10):** [INSTALL](../operations/INSTALL.md) (installation, firewall, update, rollback, secret rotation), [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md), [RUNBOOK](../operations/RUNBOOK.md) §6 (alerts).
- **Gap found during the phase:** MFA key rotation was in the docs but not in the code. It was implemented (ADR-056 §12), tested and performed three times on staging.

Migration: `20261208090000_phase10_system_alerts`. No new npm dependency. New tools only in CI and staging: Trivy 0.69.3 (pinned digest), Mailpit (staging), ZAP (by hand).

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` | 187 | ✅ 187/187 |
| `apps/api` unit (Phase 10: +15) | 449 | ✅ 449/449 |
| `apps/api` e2e (real PostgreSQL `tayyar_test`, real `git`; Phase 10: +7) | 568 | ✅ 568/568 (47 files) |
| `apps/web` (Phase 10: +2) | 324 | ✅ 324/324 |
| Browser smoke test (HTTPS staging, Chrome, Git HTTPS and SSH) | 29 steps | ✅ 29/29, 0 CSP violations, 0 unexpected console errors (with the latest images, after the MFA rotation) |
| Staging checks (TLS, secrets, hardening, SMTP, alerts, backup, rotations) | §4 | ✅ |
| DR drill | 11 checks | ✅ (§5) |
| OWASP ZAP (HTTPS) and Trivy (4 images) | – | ✅ FAIL/WARN 0, high/critical 0 |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") and `pnpm build` are clean. CI is green on the latest commits (lint/test/build, gitleaks, Docker images + Trivy + compose and `nginx -t` validation).

## 2. Completion criteria (J1–J11)

| # | Criterion | Evidence | Result |
|---|---|---|---|
| J1 | TLS | Staging: TLS 1.2/1.3 with certificate verification, 1.0/1.1 handshake rejected; HTTP/2; HSTS `max-age=31536000` only on HTTPS; `http://…/x?y` → `308 https://…/x?y`; a client that does not recognize the staging CA was rejected; Git HTTPS `clone`/`push`. Certificate renewal: when the file changed the old certificate kept being served, after `--force-recreate nginx` the new one was served (written into the guide). CI: `nginx -t` with the TLS configuration | ✅ |
| J2 | Secrets | Unit: `*_FILE` reading, rejection if both are given, empty file rules (only `smtp_password` and `mfa_previous_encryption_key` may be empty), no values in error messages. Staging: no secret values in the `docker inspect` environment of any container; PostgreSQL role passwords from files via `pg_read_file`; secret files `0644`, directory `0700` (container users 70/101/10001 can read them). `deploy.mjs secrets` does not touch an existing file | ✅ |
| J3 | Migration | The `migrate` service runs with `tayyar_migrator` and exits, `api` waits for its success; no Prisma CLI in the API image (CI). Full migration on an empty database; the second run and the run after DR give "No pending migrations to apply." | ✅ |
| J4 | Hardening | All services: non-root user, read-only, `cap_drop: ALL`, `no-new-privileges`, memory/CPU/`pids` limit, `json-file` 10 MB × 5 (`docker inspect`). No npm/npx/corepack/yarn in runtime images (CI). Trivy: 0 fixable high/critical in 4 images | ✅ |
| J5 | Network | PostgreSQL and the internal API are not published to any port; `data`, `app`, `gitint` are internal networks; only `api` is on `egress-smtp`; staging ports only on `127.0.0.1`. Allowlist: `403` outside the list. `edge` and `egress-smtp` have fixed bridge names (`tayyar-edge`, `tayyar-smtp`); the syntax and order of the `DOCKER-USER` rules were tried in a Linux container, **the effect on traffic will be verified on the server** | ✅ (firewall: P10-13) |
| J6 | Email | Staging Mailpit with mandatory STARTTLS, certificate from the internal CA: password reset and alert emails delivered; with a different CA `ESOCKET` (no delivery, retry scheduled), delivered on retry with the correct CA | ✅ |
| J7 | Alerts | Unit 15 (conditions, thresholds, plan: open/escalate/remind/update/close) + e2e 5 (permissions, full lifecycle, email only to active ADMINs, one open record per type in the database, evaluation with a real write freeze file) + component 2. Staging: backup and email alerts opened, their emails arrived; after a real backup the backup alert closed | ✅ |
| J8 | Staging regression (exit criterion) | Browser smoke test over HTTPS (including Git HTTPS and SSH), 0 CSP violations; ZAP FAIL/WARN 0 (§3) | ✅ |
| J9 | DR drill (exit criterion) | §5 | ✅ |
| J10 | Guides (exit criterion) | INSTALL (installation, firewall, update, rollback, secret rotation and the staging result of each rotation), DISASTER_RECOVERY, RUNBOOK §6, systemd units (`systemd-analyze verify` valid) | ✅ |
| J11 | Existing tests | Phase 1–9 tests pass; the new admin route is in the route coverage test; CI green | ✅ |

## 3. Security scan

Details and commands: [ZAP_REPORT_PHASE_10](../security/ZAP_REPORT_PHASE_10.md). In short:

- **ZAP full scan (HTTPS, unauthenticated):** FAIL 0, WARN 0, PASS 113. The DOM XSS rule (40026) was skipped because ZAP itself crashed on that rule (three attempts). This is written in the report with its justification.
- **Trivy:** the first scan found 27 high findings (Node's npm and Alpine packages). All were closed by image hardening; CI scans on every push.
- **Found by the smoke test:** Nginx and the application both sent the same security header (CSP, `nosniff`), twice. Nginx now only adds it if the application did not send it.

## 4. Staging checks

`node scripts/deploy.mjs staging …` (`docker-compose.prod.yml` + `docker-compose.staging.yml`): HTTPS `127.0.0.1:8443`, SSH `127.0.0.1:2223`, Mailpit with TLS. Certificates from the staging CA (`deploy.mjs staging-certs`).

| Check | Result |
|---|---|
| Empty installation: PostgreSQL roles from files, migrate, API, git-ssh, web, nginx `healthy` | ✅ |
| First ADMIN with the `admin-create` ops service; rejection while an active ADMIN exists | ✅ |
| No secret values in the environment of any container | ✅ |
| Backup with the `ops` service (write freeze ~5 s, encrypted, signed); the "Backup" alert closed | ✅ |
| The audit anchor file is written; appending works with `chattr +a`, overwrite/delete `EPERM` (in a Linux container) | ✅ |
| SMTP STARTTLS + CA verification; wrong CA rejected | ✅ |
| TLS certificate renewal (`--force-recreate nginx`) | ✅ |
| `tayyar_app` password rotation (`\password`): wrong password rejected over the network, API `healthy` with the new one, no password in the PostgreSQL log | ✅ |
| Internal SSH token rotation: when only `git-ssh` was recreated, SSH `clone` was rejected; it worked when `api` + `git-ssh` were recreated together | ✅ |
| MFA key rotation: k1→k2 with `mfa-rekey` (audit `system.mfa.rekeyed`), k2→k3 via sign-in, k3→k1 again; sign-in without the old key rejected (fail closed), `mfa-rekey` counted the unknown ID and exited with `1` | ✅ |
| Rotation of `smtp_password`, the `tayyar_migrator` password, the backup key | Not tried (the staging relay has no authentication; migrator follows the same path; the backup key is only a file change). Noted in the guide |

## 5. DR drill (P10-11, J9)

Details: [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) §4. Flow: backup → stack and all volumes deleted, all secrets except two keys deleted → new secrets, only the PostgreSQL and SSH host keys put back → restore → stack → verification.

| Check | Result |
|---|---|
| User/project/repository/open PR counts (4/0/0, 3, 5+0, 1) | same |
| `yonetici` sign-in + TOTP (same MFA key) | ✅ |
| Audit chain (101 records), anchor finding | intact, 0 |
| HTTPS `clone` (new PAT), HEAD, `git fsck` | `d4160153ae21` same, clean |
| Restore: manifest and bundle verification, fsck errors | ✅, 0 |
| Reconciliation | `"clean": true` |
| SSH host key fingerprints (ED25519, ECDSA) | same |
| `migrate` after restore | "No pending migrations to apply." |
| Duration: from restore to a working state | **25 s** (backup 6, new installation 6, restore 1, startup 18) |
| Image build without cache (development machine) | 76 s |

This drill was done with 5 repositories and about 140 KB of data. The real RTO should be measured in the first drill with real data on the company server (P10-13). The RPO/RTO target is still waiting for the product owner's decision (ADR-050 §1).

## 6. Mutation (breaking) attempts

| Work | Attempt | Caught by |
|---|---|---|
| P10-07 alerts | The `system.alert.resolved` audit record written on closing was deleted | `alerts` e2e |
| P10-12 MFA rotation | Re-encryption with the new key on sign-in was removed | `mfa-rekey` e2e |
| P10-07 route | (Not on purpose) the new `AlertsController` had been forgotten in the coverage list | `admin-route-coverage` unit caught it on the first run |

## 7. Known limitations and open items

- **P10-13 Installation on the company server:** when the server arrives. Installation with the guide, firewall and systemd verification, `chattr +a`, real SMTP relay, smoke test and a DR drill with real data.
- **Q5 (domain name, certificate source):** open. The configuration works with a file from any source.
- **RPO/RTO:** waiting for the product owner's decision. Today there is a nightly backup and a 26-hour alert threshold.
- **`migrate` image 1.54 GB:** development dependencies for the Prisma CLI. It only runs and exits during installation and update.
- **ZAP DOM XSS rule:** could not be run because it crashed ZAP in this environment (§3).
- **Two of the security runbooks** (responding to a leaked PAT/SSH key, suspected account takeover) were not in the Phase 10 plan and are still open ([security/](../security/README.md)).
