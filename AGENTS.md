# AGENTS.md

Tayyar: internal, company-controlled Git platform (pnpm monorepo: `apps/web` Next.js, `apps/api` NestJS, PostgreSQL, Prisma, native Git CLI).

## Read before you change anything

`docs/` is the binding technical specification. Before starting any work, read the documents relevant to it:

- `docs/architecture/SYSTEM_ARCHITECTURE.md`: modules, boundaries, data flows
- `docs/architecture/DATABASE_DESIGN.md`: schema conventions, DB roles, migration policy
- `docs/architecture/SECURITY_ARCHITECTURE.md`: AuthN/AuthZ, threat model, required controls
- `docs/architecture/GIT_ENGINE_DESIGN.md`: the only allowed way to run `git`
- `docs/architecture/ARCHITECTURE_REVIEW.md`: Phase 1 requirements (R1–R23) and completion criteria (C1–C13)
- `docs/development/DEVELOPMENT_ROADMAP.md`, `docs/development/PHASE_1_IMPLEMENTATION_PLAN.md`
- `docs/decisions/ARCHITECTURE_DECISION_RECORDS.md`

## Rules

- Work phase by phase. Do not start the next phase without the product owner's approval.
- A change that contradicts the architecture docs needs a new ADR first.
- Never mark work as done without running the tests. Report failures as failures.
- Do not commit secrets. `.env` is git-ignored, `.env.example` holds placeholders only.
- Never run `git` (or any process) through a shell: no `exec`, `execSync`, or `shell: true`. No `$queryRawUnsafe` / `$executeRawUnsafe`. `pnpm lint` enforces this.
- Do not add dependencies without a reason. External telemetry packages are forbidden (ADR-008).
- Commit messages follow Conventional Commits.

## Commands

```bash
pnpm install          # also generates the Prisma client
pnpm db:up            # PostgreSQL (dev override publishes 127.0.0.1:5440)
pnpm db:migrate       # prisma migrate dev (runs as tayyar_migrator)
pnpm dev              # web :3000 + api :3001
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```
