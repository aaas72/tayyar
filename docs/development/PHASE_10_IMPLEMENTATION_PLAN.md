# Phase 10: Production Implementation Plan

> **Status:** In progress · **Date:** 2026-12-07 · **Approval:** product owner (Phase 9 approval: "approved"; no server yet → staging first; domain/TLS not decided → certificate from a file; company network/VPN only; simple built-in monitoring)
> Related: [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056) · [ADR-008](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-008) · [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) §8 · [ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050) · [SECURITY §9–11](../architecture/SECURITY_ARCHITECTURE.md#9-infrastructure-and-network-isolation)

Phase 10 makes the platform installable on the company server: TLS, secret files, a separate migration job, resource and log limits, SMTP egress, alert emails, scheduled backup and installation/DR guides. Since there is no server yet, everything is first tested on a local **staging** installation with the same compose configuration as production.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Production configuration `docker-compose.prod.yml`; staging = prod + local differences | ADR-056 §1 |
| 2 | TLS certificate and key from a file; 80 → 443; TLS 1.2/1.3, HSTS | ADR-056 §2 |
| 3 | Access only from the company network/VPN; optional allowlist file in Nginx (`NGINX_ALLOWLIST`) | ADR-056 §3 |
| 4 | All secrets from files (compose `secrets:`); MFA and backup key also kept outside the server | ADR-056 §4 |
| 5 | One-off `migrate` service; the API does not run with DDL privileges | ADR-056 §5 |
| 6 | Memory/CPU/process limit per service; log rotation | ADR-056 §6 |
| 7 | Built-in alerts: evaluation every 15 min, email to ADMINs when the state changes, list in the panel | ADR-056 §7 |
| 8 | Separate `egress-smtp` network for `api`; company CA via `NODE_EXTRA_CA_CERTS` | ADR-056 §8 |
| 9 | `backup`/`restore`/`reconcile` in the compose `ops` profile; systemd timers | ADR-056 §9 |
| 10 | Images are built on the server; Trivy scan in CI | ADR-056 §10 |
| 11 | DR drill on staging, duration measured (no target, Q8) | ADR-056 §11 |

## 2. Environments

| | Development | Staging (local) | Production |
|---|---|---|---|
| Compose | `docker-compose.yml` + `.dev.yml` | `docker-compose.prod.yml` + `.staging.yml` (`node scripts/deploy.mjs staging …`) | `docker-compose.prod.yml` |
| Address | `http://127.0.0.1:3000` | `https://127.0.0.1:8443` (80 → `127.0.0.1:8088`), SSH `127.0.0.1:2223` | `https://<company address>`, SSH 2222 (Q7) |
| Certificate | none | internal CA from `scripts/deploy.mjs staging-certs` | company certificate / internal CA |
| Secrets | `.env` | `scripts/deploy.mjs secrets` → `.staging/secrets/` (git-ignored) | `scripts/deploy.mjs secrets --dir /etc/tayyar/secrets` (directory `0700`) |
| Email | Mailpit (plain) | Mailpit, STARTTLS + internal CA, on the `egress-smtp` network | company relay |
| `MFA_ENFORCE` | can be `false` | `true` | `true` (mandatory) |

## 3. New components

| Component | Description |
|---|---|
| `docker-compose.prod.yml` | Self-contained: Nginx with TLS (8443/8080), `secrets:`, `migrate` service, limits, log settings, `egress-smtp`, `ops` profile (backup/restore/reconcile/admin-create), anchor file directory, published ports (443, 80, 2222) |
| `docker-compose.staging.yml`, `infrastructure/staging/` | Staging differences: Mailpit with TLS, internal `egress-smtp`, `127.0.0.1` ports, redirect port |
| `infrastructure/production/tayyar.env.example` | Production settings template (no secrets) |
| `infrastructure/nginx/nginx.prod.conf`, `tayyar/` | TLS server block, HTTP → HTTPS, HSTS, allowlist; security headers, redirects and limits in the `tayyar/` files shared with development |
| `infrastructure/docker/postgres/init/01-roles.sql` | `TAYYAR_*_PASSWORD_FILE` → role passwords, via `pg_read_file` (on first installation) |
| API Dockerfile `migrate` target | Prisma CLI + migrations; only `migrate deploy` (`infrastructure/docker/migrate.mjs`) |
| `scripts/deploy.mjs` | `secrets` (staging and production), `staging-certs`, `staging <compose arguments>` (without a shell) |
| Alert module (API) | `system_alerts` table, evaluation job, email template `system_alert`, `GET /api/v1/admin/alerts`, list on the overview |
| `infrastructure/systemd/` | `tayyar-backup.service/.timer` examples |
| `docs/operations/INSTALL.md` | Server requirements, firewall and VPN, certificate, secrets, first installation, first ADMIN, update and rollback |
| `docs/operations/DISASTER_RECOVERY.md` | DR procedure and drill record |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P10-01 | ADR-056, plan, roadmap, status | – |
| P10-02 | Secret files: PostgreSQL init script, remaining `_FILE` support in the API, compose `secrets:`, `scripts/deploy.mjs secrets` | Unit: `_FILE` reading and no values in error messages; on staging role passwords from files |
| P10-03 | `migrate` target and service; the API does not start before migrate finishes | Staging: migrate on an empty database → API; second run "No pending migrations" |
| P10-04 | Nginx TLS configuration, HTTP → HTTPS, HSTS, allowlist, staging internal CA | Staging: TLS 1.2/1.3 with `curl --cacert`, rejection of 1.1, redirect, headers; `403` outside the allowlist; Git HTTPS clone/push |
| P10-05 | Resource limits, log rotation, `pids_limit`, health checks on all services | Staging: limits and log settings with `docker inspect`; health states |
| P10-06 | `egress-smtp`, moving the SMTP settings to the prod compose, `NODE_EXTRA_CA_CERTS`; staging Mailpit STARTTLS | Staging: test email and password reset over TLS; delivery with a wrong CA fails (verification not disabled) |
| P10-07 | Alerts: table, evaluation job, email, audit, API, panel | Unit: conditions and thresholds; e2e: opening/closing, single email, 24-hour reminder, AUDITOR reads, others `403`; component test |
| P10-08 | `ops` profile (backup/restore/reconcile), anchor file directory, systemd units | Staging: `docker compose run --rm backup`; the anchor file is written |
| P10-09 | CI: Trivy image scan; prod compose validation (`docker compose config`) | CI green |
| P10-10 | Full staging regression: browser smoke test (HTTPS), SSH and HTTPS Git, ZAP scan against TLS | 0 CSP violations, critical/high 0 |
| P10-11 | DR drill | Backup → stack deleted → new installation → restore → sign-in, MFA, `git clone`, reconciliation clean; duration measurement |
| P10-12 | Installation and DR guides, README, test report | – |
| P10-13 | Installation on the company server | When the server arrives; installation with the guide and smoke test (open dependency) |

## 5. Completion criteria

| # | Criterion | Expected |
|---|---|---|
| J1 | TLS | HTTPS only (80 redirects), TLS 1.2/1.3, HSTS; certificate from a file; Git HTTPS works |
| J2 | Secrets | No secrets in environment variables in the production configuration; secrets not visible in `docker inspect` or images |
| J3 | Migration | The API runs without DDL privileges; migration in a separate job |
| J4 | Hardening | Non-root, read-only, capabilities dropped, limits and log rotation on all services; no fixable critical/high findings in Trivy |
| J5 | Network | PostgreSQL and the internal API closed to the outside; only `api` on SMTP egress; the allowlist works |
| J6 | Email | SMTP with TLS works with certificate verification; a wrong CA is rejected |
| J7 | Alerts | Every condition opens and closes an alert; email only when the state changes and a reminder once every 24 hours |
| J8 | Staging regression (exit criterion) | Smoke test, Git (HTTPS and SSH), ZAP pass on staging |
| J9 | DR drill (exit criterion) | Documented and successful; duration recorded |
| J10 | Guides (exit criterion) | Installation, update, rollback, backup, DR, secret rotation under `docs/` |
| J11 | Existing tests | Phase 1–9 tests pass; CI green |

Installation on the server (P10-13) is done when the server arrives; when J1–J11 are met on staging, the Phase 10 report states this open item explicitly.
