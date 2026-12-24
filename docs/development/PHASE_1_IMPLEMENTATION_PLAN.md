# Phase 1: Infrastructure Implementation Plan

> **Status:** Completed (2026-12-03). Results and evidence: [PHASE_1_REPORT](PHASE_1_REPORT.md) · **Date:** 2026-12-03
> Related: [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md) · [SYSTEM_ARCHITECTURE](../architecture/SYSTEM_ARCHITECTURE.md) · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md)

The goal of Phase 1 is to set up a monorepo skeleton that is **working, tested and has secure defaults**, on which the later phases will be built. Phase 1 contains no business rules: there are no user, auth or repository features.

---

## 1. Environment analysis (2026-12-03)

| Tool | Version | Status |
|---|---|---|
| macOS | Darwin 25.6 (arm64) | ✅ |
| Node.js | 24.20.0 | ✅ (`engines: >=24`) |
| pnpm | 12.4.1 | ✅ (pinned with `packageManager`) |
| Docker / Compose | 29.8.2 / v5.5.1 | ✅ |
| Git | 2.54.0 | ✅ (`merge-tree --write-tree`, `http-backend` available) |
| OpenSSH | 10.3p1 | ✅ (for the local tests of Phase 5) |
| gh CLI | 2.100.0 | ✅ (logged in) |
| psql | – | Not installed, not needed (`docker compose exec postgres psql`) |

**Port conflicts:** 5432, 5433 and 5434 are used by containers of other projects. That is why PostgreSQL runs on `127.0.0.1:5440`. Ports 3000 and 3001 are free.

## 2. Completed work (commit `9ea5ee2`)

| # | Task | Evidence |
|---|---|---|
| ✅ | pnpm workspace (`apps/*`, `packages/*`), root scripts (`dev`, `build`, `lint`, `test`, `test:e2e`, `db:*`) | `pnpm -r run build` and `lint` without errors |
| ✅ | `apps/web`: Next.js 16.4 (App Router, TS, Tailwind, ESLint) | `next build` succeeds |
| ✅ | `apps/api`: NestJS 12 (ESM, Vitest, oxlint). External telemetry packages (`@nestjs/observe`, `@nestjs/mau`) removed. | `nest build` succeeds |
| ✅ | PostgreSQL 18 (Docker Compose), only `127.0.0.1:5440`, `pgdata` volume, healthcheck | `docker compose ps` → healthy. Data is kept after `down` + `up` (tested) |
| ✅ | Prisma 7.10.1 + `@prisma/adapter-pg`, `prisma.config.ts`, first migration (`users`) | `prisma migrate dev` succeeds |
| ✅ | `GET /api/health`: sends `SELECT 1` to the DB. Returns 200 on success, 503 if the DB is down. | Unit 2/2, e2e 2/2. Got 503 when the DB was stopped. |
| ✅ | Web ↔ API: `/api/*` → API with Next.js `rewrites`, status card on the home page | `curl :3000/api/health` → 200 |
| ✅ | Root `.env` (random password, `chmod 600`, git-ignored), `.env.example`, `.gitignore` | No real password in the staged files (verified by scanning) |
| ✅ | GitHub private repository, first commit | `github.com/ensarsnr/tayyar` (PRIVATE) |
| ✅ | Architecture documents and ADRs (this delivery) | `docs/` |

## 3. Gap analysis: target architecture ↔ current state

> This section was updated after the [architecture review](../architecture/ARCHITECTURE_REVIEW.md) (2026-12-03). The **binding** requirements and completion criteria of Phase 1 are §4–§5 of that report; this plan breaks them down into work items.

| Target (architecture documents) | Current | Action |
|---|---|---|
| The application connects with a least-privilege DB role | **Connects as superuser** (verified) | P1-05 |
| Postgres only on the internal network, port only with the dev override | Default network, port in the base compose | P1-06 |
| `packages/shared` | Missing (`packages/.gitkeep`) | P1-03 |
| `infrastructure/docker`, `infrastructure/nginx` | Missing | P1-07, P1-08 |
| Nginx reverse proxy | Missing (Next.js rewrites in development) | P1-08 |
| Environment variable validation (fail-fast, `*_FILE`) | Only a `DATABASE_URL` check | P1-04 |
| Liveness / readiness split | A single `/api/health` (depends on the DB) | P1-09 |
| API module structure (`src/core`, `src/modules`) | `src/health`, `src/prisma`, `src/config` | P1-02 |
| CI (lint, test, e2e, build, secret scanning) | Missing | P1-13 |
| Web tests | Missing (only lint and build) | P1-10 |
| Automatic check for shell-free Git / the `$queryRawUnsafe` ban | Missing | P1-11 |
| Next.js dev server only on localhost | Listens on `*:3000` | P1-12 |
| DB conventions (UUIDv7, `timestamptz`) | `users` table in the old convention | In Phase 2 (the users table will be redesigned anyway) |
| `data_checksums`, `TimeZone=UTC` | On / UTC (verified) | – |

## 4. Remaining work (after approval)

> Approved and completed on 2026-12-03. The commit of each task and the deviations from the plan: [PHASE_1_REPORT §3–§4](PHASE_1_REPORT.md#3-work-done).

| ID | Task | Details | New dependency | Test |
|---|---|---|---|---|
| P1-01 | Root `AGENTS.md` / `CLAUDE.md` | A short instruction that makes reading `docs/` mandatory for new development | – | – |
| P1-02 | API folder structure | `src/health`, `src/prisma`, `src/config` → `src/core/{health,prisma,config}`. `src/modules/` (empty, with a README). Behavior does not change. | – | Existing unit and e2e tests must stay green |
| P1-03 | `packages/shared` (`@tayyar/shared`) | ESM TS package, compiled to `dist` with `tsc`. First contents: health response schemas and types, shared constants. The API and the web use these types. | `zod` ([ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022)) | Schema unit test. The web and API builds use the shared type. |
| P1-04 | Env validation | zod schema: `DATABASE_URL`, `MIGRATION_DATABASE_URL` (Prisma CLI only), `API_HOST`, `API_PORT`, `NODE_ENV`. `X_FILE` support for every secret (an error if both are given). For a wrong or missing value, a descriptive error is given **without showing** the value, and the application does not start. | – (zod) | Unit: missing, wrong, `_FILE`, both-given scenarios |
| P1-05 | Least-privilege DB roles ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028)) | A script in `infrastructure/docker/postgres/init/`: creates `tayyar_migrator` (schema owner, DDL) and `tayyar_app` (DML only). `REVOKE CREATE ON SCHEMA public FROM PUBLIC`, `ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator … TO tayyar_app`. A separate shadow DB for `prisma migrate dev` (`tayyar_shadow`, owned by the migrator; `CREATEDB` is not granted). `prisma.config.ts` → `MIGRATION_DATABASE_URL`, API → `DATABASE_URL` (`tayyar_app`). Passwords come from `.env`. **Note:** The init script runs only on an empty volume, so the development volume is reset once (`docker compose down -v`; no real data). | – | e2e: `current_user = tayyar_app`, `rolsuper = false`. `CREATE TABLE` and `DROP TABLE` as `tayyar_app` are **refused**. CRUD works as `tayyar_app`. Migrations are applied as `tayyar_migrator`. |
| P1-06 | Compose structure and networks ([ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029)) | `docker-compose.yml` (production-like): `edge`, `app` (internal), `data` (internal) networks; Postgres only on `data`, **no published port**. `docker-compose.dev.yml`: the `devhost` network + `127.0.0.1:5440` for Postgres. Because `.env` has `COMPOSE_FILE=docker-compose.yml:docker-compose.dev.yml`, `pnpm db:up` works unchanged. (The `gitint` network is added in Phase 5.) | – | `docker network inspect`. In dev, `127.0.0.1:5440` is reachable, `0.0.0.0` is not. Without the override, Postgres has no host port. |
| P1-07 | Dockerfiles | `infrastructure/docker/api.Dockerfile`, `web.Dockerfile`: multi-stage, `node:24-alpine` pinned by digest, non-root UID `10001`, only production dependencies with `pnpm deploy`, Next.js `output: 'standalone'`, can run with a `read_only` root FS (tmpfs: `/tmp`, `.next/cache`). The api image is designed as the shared base to which Git will be added in Phase 4. | – | `docker build` succeeds. `id -u` ≠ 0. `/api/health/live` 200 in the container. |
| P1-08 | Nginx and the `full` profile | `infrastructure/nginx/nginx.conf`: `/` → web, `/api/` → `api:3001`, `/internal/` → 404, `~ \.git/` → 404 (until Phase 5), security headers, `client_max_body_size`, no `Authorization` in the access log, `server_tokens off`. TLS in Phase 10. Compose `full` profile: nginx + web + api + postgres; in dev nginx publishes only `127.0.0.1:8080`. | – (image: `nginx:alpine`, pinned by digest) | `curl 127.0.0.1:8080/api/health/ready` → 200. `/internal/x` and `/a/b.git/info/refs` → 404. Headers present. A TCP connection from the web and nginx containers to `postgres:5432` **fails**. |
| P1-09 | Health split | `GET /api/health/live` (no DB, 200), `GET /api/health/ready` (DB, 200/503), `GET /api/health` = ready (backward compatibility). The container healthcheck uses `live`. | – | Unit + e2e. With the DB stopped, `live` 200, `ready` 503. |
| P1-10 | Web test infrastructure | Vitest + Testing Library. The ok, error and loading states of the `HealthStatus` component are tested. | `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, `@vitejs/plugin-react` (dev) | `pnpm test` green, including web |
| P1-11 | Security checks (static) | `scripts/check-forbidden-apis.mjs`: fails if it finds `exec`/`execSync`/`execFile` + `shell: true` from `child_process`, `$queryRawUnsafe`, `$executeRawUnsafe`. Wired into `pnpm lint`. | – | Negative test with a fixture containing deliberate violations |
| P1-12 | Next.js dev bind | `next dev --hostname 127.0.0.1 --port 3000` | – | `lsof` verifies that only 127.0.0.1 is listened on |
| P1-13 | CI (GitHub Actions) | `.github/workflows/ci.yml`: Node 24, pnpm, frozen lockfile → lint (+P1-11) → typecheck → unit → e2e (Postgres service + role init script) → build → `docker build`. Separate job: gitleaks. Actions are pinned by commit SHA, `permissions: contents: read`. | – (Actions) | A green run on a PR |
| P1-14 | Documentation | README (`full` profile, roles, volume reset note), `.env.example` (new variables, placeholders), updating the Phase 1 status in the documents | – | – |

**Order:** P1-01 → P1-02 → P1-03 → P1-04 → P1-09 → P1-12 → P1-10 → P1-11 → P1-05 → P1-06 → P1-07 → P1-08 → P1-13 → P1-14. The whole test suite is run after each step.

## 5. Acceptance criteria

The Phase 1 completion criteria are kept in [ARCHITECTURE_REVIEW §5](../architecture/ARCHITECTURE_REVIEW.md#5-phase-1-completion-criteria) as the **single source**. Phase 1 does not count as completed until all criteria are met.

## 6. Out of scope (Phase 1)

Users and auth, RBAC, repository and Git operations, Redis, TLS certificates, production installation, monitoring. These will be done in later phases.

## 7. Decisions needing approval

> D1–D5 were accepted on 2026-12-03 with the Phase 1 approval (D2 → [ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022) Accepted). D6 is open.

| # | Decision | Recommendation |
|---|---|---|
| D1 | Project name and folder: keep the current `tayyar` (the `company-git` in the proposed structure is taken as an example)? | Keep `tayyar` |
| D2 | `zod` as the shared validation library for FE and BE ([ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022)) | Accept |
| D3 | Doing the Dockerfile, Nginx and the `full` profile in Phase 1 (instead of leaving them to Phase 10) | Accept: network isolation and the reverse proxy are verified early |
| D4 | Using GitHub Actions (counts against the private repository's minute quota) | Accept |
| D5 | Vitest + Testing Library for web tests (5 dev dependencies) | Accept |
| D6 | The ADRs in Proposed status (011–016, 018, 020, 021, 023, 024, 030, 031, 033, 034) and Q1a (company owner: `ADMIN` or `AUDITOR`; permission to create projects) | Review before moving on to Phase 2 |
