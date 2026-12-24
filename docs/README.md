# Tayyar: Technical Documentation

This folder is the project's **technical constitution**. Read the relevant document before starting any new development. Record every decision that changes the architecture in the [ADR](decisions/ARCHITECTURE_DECISION_RECORDS.md) file.

| Document | Contents |
|---|---|
| [architecture/SYSTEM_ARCHITECTURE.md](architecture/SYSTEM_ARCHITECTURE.md) | Context and container diagrams, modules, responsibilities, data flows, open questions |
| [architecture/DATABASE_DESIGN.md](architecture/DATABASE_DESIGN.md) | ER diagrams, conventions, integrity, migration policy |
| [architecture/SECURITY_ARCHITECTURE.md](architecture/SECURITY_ARCHITECTURE.md) | Trust boundaries, threat model, RBAC, auth, Git and web security, backups |
| [architecture/ARCHITECTURE_REVIEW.md](architecture/ARCHITECTURE_REVIEW.md) | Architecture review (2026-12-03): critical issues, fixes, deferred items, Phase 1 hard requirements and completion criteria |
| [architecture/GIT_ENGINE_DESIGN.md](architecture/GIT_ENGINE_DESIGN.md) | Storage, GitRunner security contract, read/write, Smart HTTP, SSH, hooks |
| [development/DEVELOPMENT_ROADMAP.md](development/DEVELOPMENT_ROADMAP.md) | 10 phases, exit criteria, Definition of Done |
| [development/PHASE_1_IMPLEMENTATION_PLAN.md](development/PHASE_1_IMPLEMENTATION_PLAN.md) | Phase 1 status, gap analysis, remaining work, acceptance criteria |
| [PROJECT_STATUS.md](PROJECT_STATUS.md) | Current status: phases, work items, open topics |
| [development/PHASE_2_IMPLEMENTATION_PLAN.md](development/PHASE_2_IMPLEMENTATION_PLAN.md) | Phase 2 (Authentication): firm decisions, API surface, work items, completion criteria |
| [development/PHASE_1_REPORT.md](development/PHASE_1_REPORT.md) | Phase 1 final report: C1–C13 evidence, commits, deviations, known limitations |
| [decisions/ARCHITECTURE_DECISION_RECORDS.md](decisions/ARCHITECTURE_DECISION_RECORDS.md) | All architecture decisions (ADR-001…) |
| [security/](security/README.md) | Security runbooks (secret rotation, incident response; Phase 9–10) |
| [development/PHASE_10_IMPLEMENTATION_PLAN.md](development/PHASE_10_IMPLEMENTATION_PLAN.md) | Phase 10 (Production): staging, TLS, secrets, alerts, DR |
| [operations/RUNBOOK.md](operations/RUNBOOK.md) | Operations guide: backup, restore, reconciliation (`--apply`), email, audit chain |
