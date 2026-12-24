# Phase 1 Report: Infrastructure

> **Date:** 2026-12-03 · **Status:** Completed, awaiting approval for Phase 2
> Related: [PHASE_1_IMPLEMENTATION_PLAN](PHASE_1_IMPLEMENTATION_PLAN.md) · [ARCHITECTURE_REVIEW §4–§5](../architecture/ARCHITECTURE_REVIEW.md#4-hard-technical-requirements-for-phase-1)

## 1. Summary

All 14 tasks in the plan (P1-01…P1-14) were done, and each was pushed to `main` as a separate commit. Two critical findings of the architecture review were removed from the code in this phase:

- **AR-01:** The application no longer connects to PostgreSQL as superuser, but with the `tayyar_app` role, which can only read and write rows.
- **AR-02:** Network isolation was applied without breaking database access in the development environment.

All 13 completion criteria were verified (§2). CI (GitHub Actions) is green in three jobs.

## 2. Completion criteria (C1–C13)

| # | Criterion | Result | Evidence |
|---|---|---|---|
| C1 | On a clean clone, `.env.example` → install, db:up, db:migrate, dev | ✅ | Fresh clone into a separate directory, separate compose project and ports. Migrations applied. lint, test, e2e and build passed. With `pnpm dev`, `ready` 200 through Next.js, page 200. |
| C2 | `lint && test && test:e2e && build` | ✅ | lint ok, typecheck ok. Tests: checker 4/4, shared 4/4, api 11/11, web 5/5, e2e 12/12. build ok. |
| C3 | `live` always 200, `ready` 200/503 depending on the DB (API, Next.js, Nginx) | ✅ | e2e: with an unreachable DB, `live` 200 / `ready` 503. Through Next.js, with Postgres stopped `live` 200, `ready` 503, 200 again when started. Through Nginx, `/api/health/*` 200. |
| C4 | The API connects as `tayyar_app`, DDL is refused, migrations are applied as `tayyar_migrator` | ✅ | `test/db-roles.e2e-spec.ts` (6 tests). Negative check: when the suite is run with a superuser connection, 4 tests fail and nothing changes in the database. Destructive attempts always run inside a transaction that is rolled back. |
| C5 | Postgres on the host only at `127.0.0.1:5440`, no port without the override | ✅ | `lsof`: `127.0.0.1:5440`. With only `docker-compose.yml`, the port refuses connections and the container is only on the `tayyar_data` network. |
| C6 | In the `full` profile, `postgres:5432` fails from web and nginx, succeeds from api | ✅ | api: CONNECTED. web: `EAI_AGAIN` (the name does not even resolve). nginx: `bad address 'postgres'`. Outbound to the internet from web: `ENETUNREACH`. |
| C7 | Nginx 404s and security headers | ✅ | `/internal/x`, `/internal/`, `/a/b.git`, `/a/b.git/info/refs(?service=…)` → 404. `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`, CSP also present on 404 responses. No `X-Powered-By`. |
| C8 | Exit ≠ 0 with a missing `DATABASE_URL`, the message has the name but not the value, `_FILE` works | ✅ | 7 unit tests. Tried by hand: exit code 1, the secret value is not in the output. With `DATABASE_URL_FILE` the API started and `ready` 200. |
| C9 | `check-forbidden-apis` fails on the violation fixture, passes on the code base | ✅ | `node:test` 4/4: all 11 marked violations are caught on the right line. The allowed fixture is clean, the repository is clean. |
| C10 | Containers are not root | ✅ | api 10001, web 10001, nginx 101. Also checked for the images in CI. |
| C11 | CI green, gitleaks clean | ✅ | Run `47147482475`: test, images and secrets jobs success. Note: there is no pull request flow yet; CI runs both on push to `main` and on pull requests. |
| C12 | No real secrets in the repository | ✅ | gitleaks found no leak in the whole history (13 commits). `.env` is not in git. `.env.example` contains only `change-me-*` placeholders. No DB passwords were found in the web build output. |
| C13 | Phase 1 report | ✅ | This document |

## 3. Work done

| Task | Commit | Main files changed |
|---|---|---|
| Architecture documents, ADR-001…034, review | `fd1ff6e` | `docs/` |
| P1-01, P1-02: agent instructions, `src/core` structure | `cc957b4` | `AGENTS.md`, `CLAUDE.md`, `apps/api/src/core/*`, `apps/api/src/modules/README.md` |
| P1-03: `@tayyar/shared` | `1cfb680` | `packages/shared/*` |
| P1-04: env validation | `0eacaba` | `apps/api/src/core/config/{env,config.module}.ts`, `env.spec.ts`, `main.ts` |
| P1-09: live/ready | `8a0bd0f` | `apps/api/src/core/health/*`, `apps/api/test/app.e2e-spec.ts`, `apps/web/src/app/health-status.tsx` |
| P1-12: localhost bind | `d72d1f7` | `apps/web/package.json` |
| P1-10: web tests | `d9c839b` | `apps/web/vitest.config.mts`, `health-status.test.tsx` |
| P1-11: forbidden API check | `807a6e7` | `scripts/check-forbidden-apis.mjs`, tests and fixtures |
| P1-05: DB roles | `44b17e5` | `infrastructure/docker/postgres/init/01-roles.sql`, new migration, `prisma.config.ts`, `db-roles.e2e-spec.ts` |
| P1-06: compose and networks | `19e5bfb` | `docker-compose.yml`, `docker-compose.dev.yml` |
| P1-07: Dockerfiles | `abbd573` | `infrastructure/docker/{api,web}.Dockerfile`, `prune-optional-peers.mjs`, `.dockerignore`, `next.config.ts` |
| P1-08: Nginx, `full` profile | `f08c0eb` | `infrastructure/nginx/nginx.conf`, compose |
| P1-13: CI | `0100da2`, `2e4c586` | `.github/workflows/ci.yml`, typecheck scripts |
| P1-14: documentation | this commit | `README.md`, `.env.example`, `docs/` |

## 4. Deviations from the plan (with rationale)

None of them changes an architecture decision, so no new ADR was needed.

1. **Nginx image:** Instead of the planned `nginx:alpine`, NGINX Inc.'s official `nginxinc/nginx-unprivileged:alpine` image (pinned by digest) was used. Rationale: C10 ("no root containers").
2. **Web test dependencies:** 4 were added instead of the planned 5. `@testing-library/jest-dom` 8 wants Vitest 5; the repository uses Vitest 4 throughout. `@vitejs/plugin-react` was not needed, because Vite 8 transforms TSX by itself.
3. **`prune-optional-peers.mjs`:** Because pnpm links the optional peers of `@prisma/client` (the `prisma` CLI, Studio, TypeScript) in the lockfile, `pnpm deploy --prod` put them into the production image. No pnpm option prevented this. The script deletes only unreachable packages: the image went down from 718 MB to 383 MB (R14).
4. **`typescript` devDependency at the root:** For the AST-based `check-forbidden-apis`. TypeScript is already in all packages.
5. **Telemetry:** The anonymous usage data of Next.js and the Prisma CLI is off in the images and in CI (`NEXT_TELEMETRY_DISABLED`, `CHECKPOINT_DISABLE`), in line with ADR-008. To turn it off on developer machines, see §5.
6. **`tayyar_app` timeouts:** The `statement_timeout` (30 s) and `idle_in_transaction_session_timeout` (60 s) from DATABASE_DESIGN §3.3 were already applied at the role level.
7. **Postgres image:** When pinning by digest, a newer 18.x build was adopted. Existing data was kept, the e2e tests passed.

## 5. Known limitations and items left for later phases

| Topic | Status | When |
|---|---|---|
| `X-Forwarded-For` | Nginx overwrites the incoming value (config). Since the API does not use it yet, it was not tested end to end. To be tested together with `TRUSTED_PROXIES`. | Phase 2 |
| CSP | There is a base policy that needs no nonce. Tightening `script-src` will come with the auth UI. | Phase 2 |
| `users` table | In the old convention (UUIDv4, `timestamp`). To be redesigned. | Phase 2 |
| Container secrets | In the `full` profile, `DATABASE_URL` is given as env (visible with `docker inspect`). `_FILE` support is ready; a switch to Docker secrets will be made. | Phase 10 |
| Migrations in the `full` profile | Run from the host with `pnpm db:migrate`. A migration container / step will be defined. | Phase 10 |
| TLS, HSTS, 80→443 | None (Nginx only on `127.0.0.1:8080`) | Phase 10 |
| Telemetry on developer machines | The Next.js dev server sends anonymous telemetry by default. To turn it off, each developer can run `pnpm --filter @tayyar/web exec next telemetry disable` once. For the Prisma CLI, `CHECKPOINT_DISABLE=1` can be added to `.env`. | Decision: product owner |
| Image sizes | api 383 MB, web 294 MB (mostly the Node base image) | Being monitored |

## 6. Topics awaiting approval

| # | Topic | Recommendation |
|---|---|---|
| Phase 2 | Moving on to the authentication phase | After approval |
| Q1a | Is the company owner `ADMIN` or `AUDITOR`? Who can create a team project? | `AUDITOR`. Creating projects: everyone. |
| Q7 | SSH port for Git: 22 or 2222? | 22, before Phase 5 |
| Q8 | RPO / RTO | RPO ≤ 1 hour, RTO ≤ 4 hours |
| ADR | Proposed ADRs: 011–016, 018, 020, 021, 023, 024, 030, 031, 033, 034 | Review before Phase 2. Those that directly affect Phase 2: 011 (session), 023 (argon2), 024 (username), 030 (scheduler for session cleanup), 031 (password reset). |
