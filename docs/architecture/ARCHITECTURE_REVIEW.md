# Architecture Review Report

> **Date:** 2026-12-03 · **Reviewer:** Senior Software Architect / Technical Lead · **Scope:** all architecture documents under `docs/` (v1)
> **Result:** 4 critical, 6 high, 16 medium, 15 low severity findings (41 in total). All findings were fixed in the documents or deliberately deferred. No code was written.

## 0. Method

1. **Documents reviewed:** SYSTEM_ARCHITECTURE, DATABASE_DESIGN, SECURITY_ARCHITECTURE, GIT_ENGINE_DESIGN, DEVELOPMENT_ROADMAP, PHASE_1_IMPLEMENTATION_PLAN, ADR-001…026.
2. **Review areas:** (1) system architecture, (2) database, (3) authentication and RBAC, (4) native Git security, (5) SSH/HTTPS access, (6) Docker and network isolation, (7) backup and data integrity, (8) phase ordering.
3. **Verifying assumptions in a real environment.** To avoid writing findings based on guesses, the following tests were run:

| Test | Result | Impact |
|---|---|---|
| `SELECT rolsuper FROM pg_roles WHERE rolname = current_user` (the application's DB user) | `true`, i.e. **superuser** | AR-01 (critical) |
| `-p 127.0.0.1:5998:5432` on a container attached only to an `internal: true` network | The port was **not published** | AR-02 (critical) |
| `SHOW data_checksums`, `SHOW TimeZone` (PostgreSQL 18.6) | `on`, `UTC` | No extra work needed |
| `--end-of-options` support for 11 subcommands in Git 2.54 | All support it. `log --end-of-options --output=/tmp/x` was rejected, no file was created. | Design verified |
| `git check-ref-format --branch -evil` | Rejected | Design verified |
| Partial index support in Prisma 7.10.1 | None (not even as a preview feature) | AR-22 |

---

## 1. Critical issues

Moving on without fixing these issues means a **vulnerability** or a **design that cannot be implemented**.

| ID | Area | Issue | Impact | Fix |
|---|---|---|---|---|
| **AR-01** | Database / security | The application connects to PostgreSQL as a **superuser** (verified in Phase 1). The documents said "least-privileged role" but no role model was defined. | A superuser bypasses audit triggers and all permission restrictions. Any SQL injection turns into running commands on the server via `COPY … TO PROGRAM`. The claim "the audit log cannot be changed" becomes meaningless. | The `tayyar_migrator` / `tayyar_app` / (`tayyar_audit_sealer`, `tayyar_backup`) roles are set up **in Phase 1**. [ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028), [DATABASE_DESIGN §3.2](DATABASE_DESIGN.md#32-database-roles-adr-028), P1-05 |
| **AR-02** | Docker / network | The plan foresaw putting Postgres on an `internal: true` network and at the same time publishing `127.0.0.1:5440`. Docker does **not support** this (tested). | Had P1-05 been implemented as written, DB access in development would have broken. The alternative would have been giving up isolation. | A production-like base compose + a `docker-compose.dev.yml` override (`devhost` network, loopback port only). Selected with `COMPOSE_FILE`. [ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029), P1-06 |
| **AR-03** | System / SSH-HTTPS | The hook, SSH key lookup and SSH authorization endpoints (`/internal/*`) were on the **same port** as the public API. Keeping them closed to the outside depended only on an Nginx path rule. The `web` container could also reach these endpoints. | A single Nginx configuration error exposes push policy decisions and the key lookup to the internet. | A separate `:3101` listener, a separate `gitint` internal network, a separate token per caller. These routes do **not exist at all** on the public port. [ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027) |
| **AR-04** | SSH-HTTPS / system | The Smart HTTP path (`/<ns>/<repo>.git/...`) was outside the API's global `/api` prefix. How Nginx would forward this request to the API was not defined. Dumb HTTP was not explicitly disabled. | HTTPS Git access could not have been implemented as designed. A wrong "static serving" solution could have exposed repository files without authorization. | Nginx maps only 3 patterns (with `service` validation) to the API's non-prefixed `/git/*` routes. Other `*.git/*` requests return 404. [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032) |

### High severity issues

| ID | Area | Issue | Fix |
|---|---|---|---|
| AR-05 | Phase order | Password reset by email in Phase 2 depended on SMTP (Q4, Phase 9) | Administrator-initiated reset in Phase 2, email in Phase 9 ([ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)) |
| AR-06 | Auth | Immediate invalidation of a suspended user's PATs and SSH keys was not defined. There was only session revocation. | A `status = ACTIVE` check on every PAT/SSH authentication. `AuthorizedKeysCommand` returns empty for a suspended user ([SECURITY §5.3](SECURITY_ARCHITECTURE.md#53-session-management)). |
| AR-07 | SSH | Persistence of the SSH host keys was not defined. When the container is recreated the key changes, and users get used to accepting the warning (MITM). | A persistent secret volume, backup, published fingerprints ([SECURITY §5.5](SECURITY_ARCHITECTURE.md#55-ssh-public-key-verification)) |
| AR-08 | Backup | Git and DB backups were to be taken "soon". It was not taken into account that copying directories without a snapshot produces a corrupt backup. | Write freeze + FS snapshot + restore point + reconciliation, a ban on `rsync` ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)) |
| AR-09 | System | `RbacModule` (Layer 2) needed `RepositoryModule` (Layer 3) to resolve repository ownership: a circular dependency. The owner of the membership tables was also unclear (Project or Rbac?). | The `ResourceContext` pattern and Rbac being the single owner of the membership tables ([SYSTEM §5.3](SYSTEM_ARCHITECTURE.md#53-inter-module-communication-rules)) |
| AR-10 | System / Docker | The single health endpoint depended on the DB. If the container healthcheck used it, the API would be restarted continuously during a DB outage (cascading failure). | Splitting into `/api/health/live` and `/api/health/ready` (P1-09) |

---

## 2. Corrected architecture decisions

### 2.1 All findings by area

| ID | Severity | Area | Finding | Where it was fixed |
|---|---|---|---|---|
| AR-01…04 | Critical | – | See §1 | – |
| AR-05…10 | High | – | See §1 | – |
| AR-11 | Medium | DB | If the audit hash chain is computed at insert time, concurrent writes race and all writes are serialized into a single queue | Sealing job, `seq` column ([DATABASE §3](DATABASE_DESIGN.md#3-integrity-and-concurrency)) |
| AR-12 | Medium | RBAC | `REPORTER` could open a PR, but since there are no forks it cannot push the source branch: the matrix was inconsistent | `pull_request.create` → `DEVELOPER+` ([SECURITY §4.2](SECURITY_ARCHITECTURE.md#42-permission-matrix-initial)) |
| AR-13 | Medium | Auth | Recovery codes were stored with Argon2id: 10 expensive hashes per attempt (DoS) | SHA-256 + at least 80 bits of entropy |
| AR-14 | Medium | System | The scheduled job infrastructure was undefined (session cleanup, purge, maintenance) | [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030) |
| AR-15 | Medium | DB | The FK delete policy was said to be "below" but was never written. User deletion was undefined. | [DATABASE §3.1](DATABASE_DESIGN.md#31-foreign-key-delete-policy). Users are never deleted. |
| AR-16 | Medium | Auth | The client IP was lost on requests coming through Next.js SSR (audit and rate limiting would see the web IP) | Trusted proxy list + forwarding `X-Forwarded-For` |
| AR-17 | Medium | Auth | Mutations through Next.js Server Actions opened a second CSRF surface | Mutations only browser → `/api` |
| AR-18 | Medium | Git | If `api` and `git-ssh` use different Git versions or UIDs, a `safe.directory` error and behavior differences occur | Shared base image, fixed UID, Git ≥ 2.45 and a patch policy |
| AR-20 | Medium | Git | `cat-file --batch` is line-based; a line break in user input can inject a second request | Only full OIDs are written (rule 3a) |
| AR-21 | Medium | Docker | A full disk aborts all pushes midway, and there was no monitoring | Disk usage alerts, a free-space threshold in pre-receive |
| AR-22 | Medium | DB | Prisma 7.10.1 does not support partial indexes (verified). Manually added indexes can be DROPped as drift. | A `migrate diff` CI check, the `active_slug` alternative ([DATABASE §5](DATABASE_DESIGN.md#5-migration-policy)) |
| AR-36 | Medium | Git | Web merges do not run hooks, so post-receive side effects (audit, event) were missed | A shared "push completed" function |
| AR-37 | Medium | DB / security | If the name of a deleted project is reused, the remote of old clones points to someone else's repository | `namespaces.path` is not released |
| AR-39 | Medium | Audit | `git.push` is not a DB transaction. The "same transaction" rule could not be applied to pushes. | `git.push.attempted` + post-receive + reconciliation |
| AR-40 | Medium | Docker | Docker socket mounting and image pinning were unclear | Socket ban, pinning by digest |
| AR-41 | Medium | DB | `prisma migrate dev` wants to create a shadow DB. It does not work with a least-privileged migrator role (no `CREATEDB`). | A separate shadow DB (P1-05) |
| AR-19 | Low | SSH | `git-upload-archive` was an unnecessary attack surface | [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) |
| AR-23 | Low | SSH | There was no `AcceptEnv GIT_PROTOCOL` (protocol v2 does not work, it falls back to the slow v0) | sshd_config |
| AR-25 | Low | Phase order | Reviewer assignment (Phase 6) had no notification (notifications are in Phase 9) | Basic in-app notifications moved to Phase 6 |
| AR-26 | Low | Phase order | User creation (Phase 2) and transfer (Phase 4) had no admin interface (the panel is in Phase 9) | APIs and a minimal screen in the relevant phase, merged into the panel in Phase 9 |
| AR-27 | Low | Docker | There was no egress path from the internal networks to SMTP | A separate `egress-smtp` network / relay (Phase 9) |
| AR-29 | Low | DB | `last_seen_at` was written on every request | 60 s throttling |
| AR-30 | Low | Auth | Account lockout can be used to lock someone else's account (DoS) | Progressive delay, no permanent lockout |
| AR-31 | Low | DB | Audit targets had FKs, and the actor name could not be read after it changed | No FKs on targets, an `actor_username` copy |
| AR-32 | Low | Auth | What to do if the MFA device and codes are lost was undefined | An administrator reset procedure |
| AR-33 | Low | HTTPS | Basic auth user name not matching the token owner, `Authorization` in logs | 401 + logging rule |
| AR-34 | Low | Secret | The secret inventory was incomplete (hook HMAC, internal tokens, host key, migrator URL) | [SECURITY §10](SECURITY_ARCHITECTURE.md#10-secret-management) |
| AR-35 | Low | System | Active pushes were cut off on deploy/restart | 60 s graceful shutdown |
| AR-38 | Low | Phase order | The Phase 4 file browser could not be tested without push (Phase 5) | Test fixture repositories |
| AR-24 | Low | System | Renaming users, projects and repositories was undefined (remote URLs, redirects) | Names cannot be changed in Phases 2–8, renaming deferred (§3) |
| AR-28 | Low | System | The text said "cannot see in search" but no phase had a search feature | Global search deferred (§3). In Phase 4 only the list of accessible repositories is filtered. |

### 2.2 Decision changes (ADR)

| ADR | Change | Status |
|---|---|---|
| [ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027) | Internal API on a separate port (`:3101`) and network (`gitint`) | **New**, Accepted |
| [ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028) | Least-privileged DB roles, in Phase 1 | **New**, Accepted |
| [ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029) | Compose base + dev override | **New**, Accepted |
| [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030) | Scheduled jobs: `@nestjs/schedule` + advisory lock | **New**, Proposed |
| [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031) | Administrator-initiated password reset in Phase 2 | **New**, Proposed |
| [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032) | Smart HTTP → `/git/*` mapping, no dumb HTTP | **New**, Accepted |
| [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) | `git-upload-archive` disabled | **New**, Proposed |
| [ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034) | Consistent backup procedure | **New**, Proposed |
| ADR-007, 010, 012, 013 | Revision notes added (secret files, port publishing, `/git` mapping, SSH host key / protocol v2 / shared image) | Updated |

### 2.3 Unchanged and verified decisions

Monorepo + modular monolith, native Git CLI, Prisma 7.10 stable, server-side sessions, disk paths derived from UUIDs, branch protection through pre-receive, `merge-tree --write-tree` + CAS, personal/project namespaces, all repositories being private, and administrator visibility. The review found no issue against these decisions. The behavior of `--end-of-options` and `check-ref-format` was verified with real Git.

---

## 3. Features that should be deferred

These features are deliberately out of scope. Each one requires an ADR and approval before it is added.

| Feature | Why it was deferred | Earliest |
|---|---|---|
| User/project/repository **renaming** and old URL redirects (`namespace_redirects`) | Remote URLs, namespace reuse and redirect chains are complex. Ownership transfer can be done without renaming. | After Phase 9 |
| **Global search** (code, repositories, users) | Permission-filtered search requires a separate indexing design. Phase 4 only has filtering in the list of accessible repositories. | After Phase 10 |
| **Fork** flow | All repositories are private, the collaborator model is enough. Forks double the PR and RBAC design. | On demand |
| **Git LFS** | Q6 was not answered. Requires separate storage and transport. | Depends on Q6 |
| **Email notifications** and **self-service password reset** | SMTP (Q4) | Phase 9 |
| **LDAP/AD/SSO** | Q2 was not answered. The AuthModule abstraction is designed to be open to it. | Depends on Q2 |
| **Rebase merge**, commit **signature verification** (GPG/SSH signing) | `git replay` is experimental. Signature verification requires key management. | After Phase 8 |
| **Webhooks**, CI/CD runner integration, commit status API | Out of scope (Section 1) | On demand |
| **Fine-grained PAT** (per-repository token) | Scoped PATs are enough | After Phase 9 |
| **Redis** and **multiple API instances** / HA | Single-server target ([ADR-019](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-019)) | If there is a measured need |
| A **separate origin** for raw content | `nosniff` + `sandbox` CSP is enough in Phase 4 | Phase 10 |
| Audit log **hash chain / WORM export** | In Phase 2, INSERT-only permission provides enough protection | Phase 9 |
| Audit log **partitioning** | Unnecessary before the volume is measured | Depends on volume |
| Repository/user **disk quota** | Monitoring and warnings first. A quota policy requires a company decision. | Phase 9 |
| Wiki, issue tracker | Out of scope | – |

---

## 4. Hard technical requirements for Phase 1

This list is the **binding** definition of Phase 1. Broken down into work items: [PHASE_1_IMPLEMENTATION_PLAN §4](../development/PHASE_1_IMPLEMENTATION_PLAN.md#4-remaining-work-after-approval).

### 4.1 Runtime and versions
- R1. Node.js ≥ 24 (`engines`, `engine-strict`), pnpm `12.4.1` (`packageManager`).
- R2. PostgreSQL `18-alpine` (pinned by image digest), `data_checksums=on`, `TimeZone=UTC`.
- R3. Prisma `7.10.1` pinned (`prisma`, `@prisma/client`, `@prisma/adapter-pg`). The 8.x RC is not used.
- R4. Next.js `16.4.x`, NestJS `12.x`, TypeScript strict, API ESM.

### 4.2 Repository structure
- R5. `apps/web`, `apps/api`, `packages/shared` (`@tayyar/shared`, zod), `infrastructure/docker`, `infrastructure/nginx`, `docs/`, `scripts/`.
- R6. API core `src/core/{config,prisma,health}`, `src/modules/` for domain modules.
- R7. Root `AGENTS.md` / `CLAUDE.md`: makes reading `docs/` mandatory for new work.

### 4.3 Database
- R8. Roles: `tayyar_migrator` (schema owner, DDL), `tayyar_app` (DML only, no `SUPERUSER/CREATEDB/CREATEROLE`). `REVOKE CREATE ON SCHEMA public FROM PUBLIC`. `ALTER DEFAULT PRIVILEGES`.
- R9. API `DATABASE_URL` → `tayyar_app`. Prisma CLI `MIGRATION_DATABASE_URL` → `tayyar_migrator`. A separate shadow DB.
- R10. The superuser password is kept only in `.env` and is not used by the application.

### 4.4 Containers and network
- R11. `docker-compose.yml`: `edge`, `app` (internal), `data` (internal) networks. Postgres only on `data` and **no port publishing**.
- R12. `docker-compose.dev.yml`: a `devhost` network for Postgres and only `127.0.0.1:5440`. `.env` → `COMPOSE_FILE`.
- R13. `full` profile: nginx (`127.0.0.1:8080`) + web + api + postgres. web is not on the `data` network.
- R14. Dockerfiles: multi-stage, base pinned by digest, non-root UID `10001`, `read_only` compatible, production dependencies only. No Docker socket mount.
- R15. Nginx: `/` → web, `/api/` → `api:3001`, `/internal/` → 404, `*.git/*` → 404 (until Phase 5), security headers, `server_tokens off`, no `Authorization` in logs.

### 4.5 API
- R16. Env validation (zod): on error the process stops with a clear message without showing the value. `X_FILE` support for secrets.
- R17. `GET /api/health/live` (without DB), `GET /api/health/ready` (DB), `GET /api/health` = ready. The container healthcheck uses `live`.
- R18. The API listens on `127.0.0.1` (development) / the container network (full). Global prefix `/api`.

### 4.6 Web
- R19. `next dev --hostname 127.0.0.1`. The browser uses only same-origin `/api`.
- R20. Component tests with Vitest + Testing Library.

### 4.7 Quality and security automation
- R21. `scripts/check-forbidden-apis.mjs`: bans `exec*`, `shell: true`, `$queryRawUnsafe`, `$executeRawUnsafe`. Part of `pnpm lint`.
- R22. GitHub Actions CI: frozen lockfile → lint → typecheck → unit → e2e (Postgres + role script) → build → docker build. Plus gitleaks. Actions pinned by SHA, `permissions: contents: read`.
- R23. The only new dependencies are: `zod` (runtime), web test tools (dev). Any other dependency requires an ADR or a justification.

---

## 5. Phase 1 completion criteria

Phase 1 counts as complete only when **all** of the following have been verified and reported. Every criterion has a verification method. "It seems to work" is not accepted.

| # | Criterion | Verification |
|---|---|---|
| C1 | In a clean clone, `cp .env.example .env` (filling in the placeholders) → `pnpm install && pnpm db:up && pnpm db:migrate && pnpm dev` works | Manual test with a fresh clone into a separate directory |
| C2 | `pnpm lint && pnpm test && pnpm test:e2e && pnpm build` without errors. Including web tests. | The command output is attached to the report |
| C3 | `live` is always 200. `ready` is 200 while the DB is up, 503 when the DB is stopped. This holds directly on the API, through Next.js (dev), and through Nginx (`full`). | `curl` outputs + e2e test |
| C4 | The API connects as `tayyar_app`: `current_user = tayyar_app`, `rolsuper = false`. `CREATE TABLE` / `DROP TABLE` as `tayyar_app` are rejected. Migrations are applied as `tayyar_migrator`. | e2e test |
| C5 | In development, Postgres listens on the host **only** on `127.0.0.1:5440`. Without the override there is no host port. | `lsof`, `docker compose -f docker-compose.yml config` |
| C6 | In the `full` profile, a TCP connection to `postgres:5432` from the web and nginx containers **fails**. From api it succeeds. | `docker compose exec … nc -z` |
| C7 | Nginx: `/internal/x` → 404, `/a/b.git/info/refs` → 404. The `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` headers are present. | `curl -i` |
| C8 | With a missing `DATABASE_URL`, the API exits with a non-zero code, and the message contains the variable name but not the value. It starts with `DATABASE_URL_FILE`. | Unit + manual |
| C9 | `check-forbidden-apis` fails on the violation fixture and passes on the codebase | Unit/CI |
| C10 | Containers do not run as root (`id -u` ≠ 0) | `docker compose exec api id -u` |
| C11 | CI is green on a PR opened against `main`. gitleaks is clean. | GitHub Actions run |
| C12 | No real secrets in the repository, `.env.example` contains only placeholders | gitleaks + manual check |
| C13 | The Phase 1 report is written: changed files, test outputs, remaining work | `docs/development/` |

---

## 6. Topics awaiting approval

| # | Topic | Recommendation |
|---|---|---|
| D1–D6 | Decisions in [PHASE_1 plan §7](../development/PHASE_1_IMPLEMENTATION_PLAN.md#7-decisions-needing-approval) | Accept as recommended |
| Q1a | Is the company owner `ADMIN` or `AUDITOR`? Who can open a team project? | `AUDITOR`. Opening projects: everyone. |
| Q7 | SSH port 22 or 2222? | 22 (the server's administration SSH moves to another port), before Phase 5 |
| Q8 | RPO / RTO | RPO ≤ 1 hour, RTO ≤ 4 hours |
| ADR | ADRs in Proposed status: 011–016, 018, 020, 021, 023, 024, 030, 031, 033, 034 (022 Accepted with the Phase 1 approval) | Batch review before Phase 2 |
