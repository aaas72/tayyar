# Domain modules

Each domain module (auth, user, rbac, project, repository, ...) lives in its own folder here,
following the structure in `docs/architecture/SYSTEM_ARCHITECTURE.md` §5.4.
Cross-cutting infrastructure (config, prisma, health, scheduler) lives in `src/core/`.
