# System Architecture

> **Status:** Draft v2 (after the architecture review, [ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md)) · **Date:** 2026-12-03 · **Owner:** Technical Lead
> Related: [DATABASE_DESIGN](DATABASE_DESIGN.md) · [SECURITY_ARCHITECTURE](SECURITY_ARCHITECTURE.md) · [GIT_ENGINE_DESIGN](GIT_ENGINE_DESIGN.md) · [ADR](../decisions/ARCHITECTURE_DECISION_RECORDS.md)

This document defines the high-level architecture of Tayyar (an internal company Git platform). It MUST be read before starting any new development. No change that contradicts this document is made without first recording it in an ADR.

---

## 1. Purpose and scope

- A GitHub-like Git platform that serves a single company and runs fully under the company's control.
- We do **not** write a Git engine. Repositories are kept on the server as **bare repositories**, and all Git operations are done with the **native Git CLI** ([ADR-003](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-003)).
- **It is not multi-tenant.** One organization, one database, one Git storage.
- Access: company network/VPN and secure internet access (HTTPS + SSH).

### Out of scope (for now)
Git LFS, wiki, fork workflow, external IdP (LDAP/SSO) and multi-server (HA) setup. If any of these is needed, it is added with a separate ADR. (The issue tracker was brought into scope in Phase 11: [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058). Built-in CI was brought into scope in Phase 12: [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060); webhooks were postponed: [ADR-059](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-059).)

## 2. Architecture principles

1. **Modular Monolith.** A single NestJS process, modules with clear boundaries. No microservices ([ADR-002](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-002)).
2. **Authorization is always checked in the backend.** The frontend only displays; it does not decide.
3. **Deny by default.** Repositories are private; without an explicit permission there is no access.
4. **Git is never run through a shell.** Only `spawn(binary, args[])`, allowed subcommands and validated inputs are used ([GIT_ENGINE_DESIGN §4](GIT_ENGINE_DESIGN.md#4-gitrunner-safe-command-execution)).
5. **Each module owns its own data.** No direct Prisma query is made against another module's table; that module's public service is used.
6. **Observability and auditing.** Every security-relevant action is written to the Audit Log.
7. **Simplicity.** Redis, queues and extra services are added only when there is a measured need ([ADR-019](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-019)).

## 3. Context diagram (C4 – Level 1)

```mermaid
flowchart LR
    dev["Developer<br/>(browser + git client)"]
    admin["Platform Administrator"]
    sys["Tayyar Platform"]
    smtp["Company SMTP server<br/>(notifications, optional)"]
    backup["Independent backup storage<br/>(encrypted, off-site)"]

    dev -- "HTTPS (web, API, git smart HTTP)" --> sys
    dev -- "SSH (git)" --> sys
    admin -- "HTTPS (admin panel)" --> sys
    sys -- "SMTP/TLS" --> smtp
    sys -- "encrypted backup" --> backup
```

## 4. Container diagram (C4 – Level 2)

```mermaid
flowchart TB
    user(["User"])

    subgraph edge["Docker network: edge (containers that publish ports)"]
        nginx["Nginx<br/>TLS termination, routing,<br/>request size and rate limit"]
        sshgw["git-ssh<br/>OpenSSH + forced command<br/>(Phase 5)"]
    end

    subgraph app["Docker network: app (internal)"]
        web["web<br/>Next.js (SSR + UI)"]
        api["api<br/>NestJS modular monolith<br/>:3001 public API<br/>:3101 internal API"]
    end

    subgraph gitnet["Docker network: gitint (internal)"]
        gitint["only api:3101 and git-ssh"]
    end

    subgraph data["Docker network: data (internal)"]
        pg[("PostgreSQL")]
        redis[("Redis<br/>(when needed)")]
    end

    gitvol[("git-data volume<br/>bare repositories")]

    user -- "443 HTTPS" --> nginx
    user -- "SSH (host 2222)" --> sshgw
    nginx -- "/ (UI)" --> web
    nginx -- "/api/* and Smart HTTP (mapped to /git/*) → :3001" --> api
    web -- "server-side fetch → :3001<br/>(cookie and X-Forwarded-For)" --> api
    sshgw -- "internal API :3101: key lookup, authorization" --> gitint
    gitint --> api
    sshgw -- "git-upload-pack / git-receive-pack" --> gitvol
    api -- "Prisma (tayyar_app role)" --> pg
    api -. "optional" .-> redis
    api -- "native git CLI" --> gitvol
```

| Container | Technology | Responsibility | Exposed? |
|---|---|---|---|
| `nginx` | Nginx | TLS, HTTP→HTTPS, path routing, `client_max_body_size`, basic rate limit, security headers | **Yes** (443, 80→443) |
| `git-ssh` | OpenSSH + a small wrapper (`apps/git-ssh`), **the same base image and Git version** as `api` | SSH Git access; no shell, forced command only | **Yes** (port Q7: 22 or 2222) |
| `web` | Next.js | UI, SSR. Contains no business rules | No (only through Nginx) |
| `api` | NestJS | All business rules, authorization, Git operations, Smart HTTP. **Two listeners:** `:3001` public API (from Nginx and web), `:3101` internal API (only the `gitint` network and in-container hooks) | No |
| `postgres` | PostgreSQL 18 (data checksums on) | Persistent relational data | No. In development, only `127.0.0.1:5440` through the dev override. |
| `redis` | Redis | Distributed rate limit, cache, queue (**when needed**) | No |
| `runner` (Phase 12) | Node (`apps/runner`), Docker Engine API | Runs CI jobs in throwaway containers. No business logic: it leases a job from the internal API (`:3101`, `gitint` network) with a token, gets the source code as `git archive`, and sends logs and the result back. **The Docker socket exists only in this container**; there is no Docker in `api` ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §4–6) | No |
| CI job containers | An allowed image chosen by the user | `.tayyar/ci.yml` steps; non-root user, unprivileged, resource-limited; only the `ci-jobs` network (internet available, platform networks and private networks closed by the firewall) | No |
| `git-data` | Docker volume / host directory (a snapshot-capable FS in production) | Bare repositories | Mounted only by `api` and `git-ssh` (same UID) |

**Network isolation:**
- The `app`, `gitint` and `data` networks are `internal: true` and have no egress.
- Only `api` can access `postgres`. `web` cannot access the database or the internal API.
- The internal API (`:3101`) is separated from the public API **at the port and network level**. Path blocking in Nginx alone is not relied on ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027)).
- **Port publishing:** Docker **does not publish to the host** the port of a container attached only to `internal` networks (tested on 2026-12-03). Therefore:
  - The main `docker-compose.yml` defines the production-like, isolated structure.
  - The development-only `docker-compose.dev.yml` override additionally attaches Postgres to the non-internal `devhost` network and publishes the port `127.0.0.1:5440` ([ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029)).
- Details: [SECURITY_ARCHITECTURE §9](SECURITY_ARCHITECTURE.md#9-infrastructure-and-network-isolation).

## 5. Backend module architecture

### 5.1 Module map and dependency direction

Dependencies flow **only downward**. Circular dependencies are forbidden (`forwardRef` is not used). If horizontal communication is needed, a domain event is used (§5.3).

```mermaid
flowchart TB
    subgraph L4["Layer 4: Interaction"]
        PR["PullRequestModule"]
        CR["CodeReviewModule"]
        REL["ReleaseModule"]
        ISS["IssueModule"]
        CI["CiModule<br/>(runs, runner internal API, secrets)"]
    end
    subgraph L3["Layer 3: Repository domain"]
        REPO["RepositoryModule"]
        BR["BranchModule"]
        CM["CommitModule"]
    end
    subgraph L2["Layer 2: Organization and access"]
        PRJ["ProjectModule"]
        RBAC["RbacModule"]
        AUTH["AuthModule"]
        USR["UserModule"]
        NS["NamespaceModule"]
    end
    subgraph L1["Layer 1: Infrastructure / core"]
        GIT["GitModule<br/>(native git CLI)"]
        AUD["AuditLogModule"]
        NTF["NotificationModule"]
        CORE["Core: Config, Prisma,<br/>Health, Events"]
    end

    PR --> CR
    PR --> BR
    PR --> CM
    CR --> CM
    REL --> BR
    REL --> CM
    ISS --> IL["IssueLinks<br/>(PR merge → issue closing)"]
    PR --> IL
    GT --> IL
    PR --> CT["CiTrigger<br/>(push/PR → run)"]
    GT --> CT
    CI --> CT
    CT --> GIT
    BR --> REPO
    CM --> REPO
    GT["GitTransportModule<br/>(Smart HTTP, internal API, hooks)"] --> REPO
    GT --> BR
    GT --> GIT
    BR --> GIT
    CM --> GIT
    REPO --> GIT
    REPO --> PRJ
    REPO --> RBAC
    PRJ --> RBAC
    RBAC --> USR
    RBAC --> NS
    USR --> NS
    PRJ --> NS
    REPO --> NS
    AUTH --> USR
    L4 --> RBAC
    L3 --> RBAC
    L2 --> AUD
    L3 --> AUD
    L4 --> AUD
    GIT --> CORE
    AUD --> CORE
    NTF --> CORE
```

> For auditing, `AuditService.record()` is called inside the business transaction. From Phase 6 on, notifications are also written not through events but inside the business transaction with `NotificationWriter` ([ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md) §11; the event infrastructure ADR-018 stays Proposed). `NotificationWriter` is in a separate module that depends on no other module; this way the `RefUpdates`, merge and PR services use it without cycles.

### 5.2 Module responsibilities

| Module | Responsibility | Tables it owns | Modules it depends on | What it exposes (public API) | Phase |
|---|---|---|---|---|---|
| **Core** (`config`, `prisma`, `health`, `events`, `scheduler`) | Environment variable validation, Prisma connection, liveness/readiness, domain event infrastructure, scheduled jobs (with a single-runner guarantee, [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030)) | – | – | `PrismaService`, `ConfigService`, `EventBus`, `JobScheduler` | 1 (config, prisma, health), 2 (scheduler) |
| **AuthModule** | Login/logout, session, MFA/TOTP, password change, password reset (started by an administrator in Phase 2, self-service by email once SMTP arrives: [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)), authentication with PAT and SSH key, CSRF, trusted proxy / client IP resolution | `sessions`, `mfa_factors`, `recovery_codes`, `personal_access_tokens`, `password_reset_tokens` | User, Audit | `AuthGuard`, `CurrentUser` decorator, `TokenAuthService` (for Git HTTP) | 2 |
| **UserModule** | User lifecycle, profile, status (active/suspended), system role (`ADMIN`/`AUDITOR`/`PROJECT_MANAGER`/`USER`), SSH key management. Also creates the personal namespace when a user is created. | `users`, `ssh_keys` | Namespace, Audit | `UserService`, `SshKeyService` | 2 (SSH key: 5) |
| **NamespaceModule** | Uniqueness of the first URL segment (username / project slug), reserved names, namespace resolution | `namespaces` | Core | `NamespaceService` | 2 |
| **RbacModule** | Role and permission model, **sole owner** of the membership tables, administrator visibility, the `can(user, action, resourceContext)` decision. It does not read the repository table: the resource information is passed in by the caller as a `ResourceContext` (§5.3/5). | `project_members`, `repository_members` | User, Namespace | `PermissionGuard`, `@RequirePermission()`, `AccessPolicy`, `MembershipService` | 3 |
| **ProjectModule** | Team projects (a namespace type), project settings. Adding/removing members goes through Rbac's `MembershipService`. | `projects` | Namespace, Rbac, Audit | `ProjectService` | 3 (create, list, members), 4 (settings, delete) |
| **RepositoryModule** | Repository metadata, creating personal and project repos, delete/archive, ownership transfer, collaborator management, default branch, file browser and README. All repos are private. | `repositories` | Namespace, Project, Rbac, Git, Audit | `RepositoryService`, `RepositoryResolver` | 3 (metadata read, resolver, collaborators; [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)), 4 (create, browser, transfer, archive, delete) |
| **GitModule** | The single entry point to the native Git CLI: safe execution, storage path, read/write primitives. **It is pure infrastructure** and knows nothing about authorization. | – (file system) | Core | `GitRunner`, `GitReader`, `GitWriter`, `RepoStorage` | 4 (read), 5 (write) |
| **GitTransportModule** | Smart HTTP endpoints (`:3001`, `/git/*`), internal API (`:3101`): SSH key lookup, SSH authorization, pre/post-receive hook endpoints | – | Git, Repository, Rbac, Branch, Auth, Audit | – (controllers only) | 5 |
| **BranchModule** | Branch listing/creation/deletion, protected branch rules, push policy evaluation | `protected_branches` | Repository, Git, Rbac | `BranchService`, `BranchProtectionService` | 5, 7 |
| **CommitModule** | Commit history, commit detail, diff, comparison | – | Repository, Git | `CommitService`, `DiffService` | 5 |
| **PullRequestModule** | PR lifecycle, numbering, reviewer assignment, merge (merge/squash) | `pull_requests`, `pull_request_reviewers`, `pr_comments` | Branch, Commit, CodeReview, Rbac | `PullRequestService` | 6 |
| **CodeReviewModule** | Reviews (approve / request changes), line comments, mergeability check | `reviews`, `review_comments` | Commit, Rbac | `ReviewService`, `MergeabilityService` | 7 |
| **ReleaseModule** | Tag, SemVer validation, release and release notes | `releases` | Branch, Commit, Git, Rbac | `ReleaseService` | 8 |
| **IssueModule** | Issue lifecycle (numbers shared with PRs), comments, labels, assignees, timeline, list and filters | `issues`, `issue_comments`, `issue_events`, `labels`, `issue_labels`, `issue_assignees` | Repository, Rbac, IssueLinks, Audit, Notification | `IssueService` | 11 |
| **IssueLinks** (sublayer) | `closes #N` links in the PR description, and closing the linked issues when the PR is merged into the default branch. Web merge (PullRequest) and merge detected through a push (RefUpdates) call the same path | `pull_request_issue_links` | Audit, Notification | `IssueLinkService` | 11 |
| **Mentions** (sublayer) | Records `@user` names in issue/PR bodies, comments, reviews and line comments and notifies those who can read them (new names, at most 50); reduces the `mentions` field in responses to existing users (`MentionsInterceptor`); `@` suggestions (`GET /v1/repos/:ns/:repo/mentionable`). Called by the Issue and PullRequest modules ([ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070)) | `mentions` | IssueLinks (access), Notification, Rbac, Repository (resolver) | `MentionService`, `MentionsInterceptor` | 19 |
| **Suggestions** (sublayer) | Applies code suggestions from PR line comments to the source branch as a single commit: freshness of the lines, text replacement, marking the comments, resolving the thread, PR event, audit ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)). It writes the commit through WebEdit's path (branch protection, secret scanning, CAS, ref events); since WebEdit already depends on PullRequest, this logic is not in the PullRequest module | `review_comments` (suggestion columns) | WebEdit, Git, Rbac, Repository, Audit | `SuggestionService` | 20 |
| **CodeOwners** (sublayer) | Reads and parses the CODEOWNERS file on the target branch (cached by commit), finds the owners of the PR's changed files, adds owners automatically as reviewers (PR opened, out of draft, push to the source branch), computes the owner approval condition for merge ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)). Sits below PullRequest and RefUpdates: both call it | `pull_request_reviewers.is_code_owner`, `protected_branches.require_code_owner_review` | Git, Rbac, NotificationWriter, Audit | `CodeOwnersService` | 21 |
| **SecurityAlerts** | Dependency security alerts ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)): imports OSV archives (ADMIN upload, daily download `ADVISORY_SYNC_ENABLED`, `pnpm advisories:import`; its own zip reader), scans the default branch's lock files through a queue, matches packages with SemVer/PEP 440 ranges, keeps the alert lifecycle (open, fixed, dismissed), notifies MAINTAINER+ about new high/critical alerts; the "Security" tab and admin endpoints. Its trigger (`DependencyScanTrigger`) sits below RefUpdates and the repo lifecycle | `security_advisories`, `security_advisory_packages`, `advisory_sources`, `repository_dependencies`, `dependency_scan_repos`, `security_alerts` | Git, Rbac, Repository (resolver), NotificationWriter, Audit | `DependencyAlertsService`, `AdvisorySyncService`, `/api/v1/repos/:ns/:repo/security/alerts`, `/api/v1/admin/security/*` | 22 |
| **CiModule** | Built-in CI ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)): run list and detail, logs, rerun/cancel, commit statuses, CI secrets, allowed images, the runner's internal API (lease, source code, logs, result) | `ci_runs`, `ci_jobs`, `ci_steps`, `ci_log_chunks`, `ci_secrets`, `ci_allowed_images`, `ci_runners`, `commit_statuses` | CiTrigger, Repository, Rbac, Git, Audit, Notification | `CiService` | 12 |
| **CiTrigger** (sublayer) | On a push (RefUpdates) and on PR open/update/reopen, creates a run inside the business transaction according to the commit's `.tayyar/ci.yml`; one run per commit; cancels the branch's older queued runs | – (writes to `ci_runs`) | Git | `CiTriggerService` | 12 |
| **NotificationModule** | In-app notifications (Phase 6: reviewer assignment, PR events), email and preferences (Phase 9, depends on SMTP) | `notifications`, `notification_preferences` | Rbac, Repository (access check on read) | `NotificationWriter` (writes in the business transaction), `/api/v1/notifications` | 6 (basic), 9 |
| **AuditLogModule** | Immutable audit log, querying, export | `audit_logs` | Core | `AuditService.record()` | Starts in 2, completed in 9 |

### 5.3 Inter-module communication rules

1. **Synchronous calls:** Only services in the target module's `exports` list are used. No imports from another module's internal files (`*.repository.ts`, internal DTOs).
2. **Table ownership:** A module writes only to its own tables. Reads also go through the owner's service. If several modules need to write in the same transaction, the owner module's services are designed to accept a `Prisma.TransactionClient` (Unit of Work).
3. **Domain events** (in-process, `@nestjs/event-emitter`, [ADR-018](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-018)): Used for side effects. Examples: `repository.pushed`, `pull_request.opened`, `pull_request.merged`, `review.submitted`, `user.password_changed`. Listeners are written to be idempotent. Critical events may be moved to a transactional outbox later.
4. **Authorization checks** are done at the controller level with `PermissionGuard`, and the second, resource-based check at the service level with `AccessPolicy` (defense in depth).
5. **Cycle-free authorization resolution:** `RbacModule` (Layer 2) **cannot** depend on `RepositoryModule` (Layer 3) to read the `repositories` table. Instead, `RepositoryResolver` (Layer 3) produces a `ResourceContext` from the slug and passes it to `AccessPolicy.can(user, action, ctx)`. `ResourceContext` contains: `repositoryId`, `namespaceKind`, `ownerUserId`, `projectId`, `isArchived`. Rbac reads only its own membership tables.
6. **Audit writes** are done inside the business transaction with `AuditService.record(tx, …)`. Events outside a DB transaction, such as a Git push, are recorded in post-receive in a separate transaction.

### 5.4 Internal module structure (standard)

```text
apps/api/src/modules/<module>/
  <module>.module.ts         # Nest module; exports = public API
  <module>.controller.ts     # HTTP layer: validation, guard, DTO <-> domain
  <module>.service.ts        # business rules (SOLID: single responsibility)
  <module>.repository.ts     # Prisma access (only this module's tables)
  <module>.policy.ts         # (if needed) resource-based authorization rules
  dto/                       # request/response schemas (zod, from packages/shared)
  events/                    # event types this module publishes
  *.spec.ts                  # unit tests next to the code
```

The existing `src/health` and `src/prisma` are core folders. Moving them under `src/core/` is planned in Phase 1 ([PHASE_1 plan](../development/PHASE_1_IMPLEMENTATION_PLAN.md)).

## 6. Monorepo structure

```text
tayyar/
  apps/
    web/                 # Next.js
    api/                 # NestJS (modular monolith)
    git-ssh/             # (Phase 5) OpenSSH access layer: forced command wrapper
  packages/
    shared/              # shared FE/BE types, zod schemas, constants (no business rules)
  infrastructure/
    docker/              # Dockerfiles
    nginx/               # nginx.conf and site configurations
  docs/
    architecture/  security/  decisions/  development/
  docker-compose.yml
  pnpm-workspace.yaml
  package.json
  .env.example
```

**Rules:** `packages/shared` cannot depend on any app. `apps/*` cannot import each other; code to be shared is moved under `packages/`.

## 7. Data flows

### 7.1 Web request (logged-in user, server-side render)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant N as Nginx
    participant W as Next.js
    participant A as NestJS API
    participant D as PostgreSQL
    participant G as Git storage

    B->>N: GET /project-x/repo-y (session cookie)
    N->>W: proxy
    W->>A: GET /api/projects/project-x/repos/repo-y (cookie forward)
    A->>D: verify session (token hash)
    A->>A: RBAC: repository.read?
    A->>D: repository metadata
    A->>G: git ls-tree / cat-file (README)
    A-->>W: JSON
    W-->>B: HTML (SSR)
```

### 7.2 Clone/fetch over HTTPS

```mermaid
sequenceDiagram
    autonumber
    participant C as git client
    participant N as Nginx
    participant A as NestJS (GitHttpController)
    participant D as PostgreSQL
    participant G as git upload-pack

    C->>N: GET /project-x/repo-y.git/info/refs?service=git-upload-pack
    N->>A: proxy → :3001/git/project-x/repo-y.git/info/refs (buffering off)
    A->>A: Basic auth: username + PAT
    A->>D: verify PAT hash, expiry, scope (repository:read), is the user ACTIVE
    A->>A: RBAC: repository.read?
    A->>G: spawn git upload-pack --stateless-rpc --advertise-refs
    G-->>C: ref advertisement (stream)
    C->>N: POST /project-x/repo-y.git/git-upload-pack
    N->>A: proxy
    A->>G: spawn git upload-pack --stateless-rpc (stdin/stdout stream)
    G-->>C: packfile (stream)
    A->>D: audit (repository.fetched, sampled)
```

### 7.3 Push over SSH (with protected branch check)

```mermaid
sequenceDiagram
    autonumber
    participant C as git client
    participant S as sshd (git-ssh)
    participant A as NestJS (internal API)
    participant R as git receive-pack
    participant H as pre-receive hook

    C->>S: ssh git@host git-receive-pack 'project-x/repo-y.git'
    S->>A: AuthorizedKeysCommand → internal API :3101 (fingerprint)
    A-->>S: forced command line if the key and its owner are ACTIVE, otherwise empty (deny)
    S->>S: forced command: tayyar-serve (restrict, no-pty)
    S->>A: :3101 authorize(keyId, service, path)
    A-->>S: allow + repoId + short-lived hook token
    S->>R: exec git-receive-pack (UUID path)
    C->>R: packfile
    R->>H: ref updates (old new ref)
    H->>A: POST :3101/internal/hooks/pre-receive (hook token)
    A->>A: branch protection, force push, delete and permission check
    A-->>H: allow / deny (with message)
    H-->>R: exit 0 / 1
    R-->>C: result
    Note over R,A: post-receive hook: repository.pushed event, audit and PR update
```

### 7.4 Pull request merge

```mermaid
sequenceDiagram
    autonumber
    participant U as User
    participant A as PullRequestService
    participant M as MergeabilityService
    participant L as PostgreSQL advisory lock
    participant G as GitWriter

    U->>A: POST /api/.../pulls/42/merge (CSRF token)
    A->>A: RBAC: pull_request.merge?
    A->>M: approval count, required reviewer, protected branch, CI (later)
    M-->>A: mergeable / not (reason)
    A->>L: pg_advisory_xact_lock(repoId)
    A->>G: merge-tree --write-tree and commit-tree
    A->>G: update-ref refs/heads/main new-sha expected-old-sha (CAS)
    A->>A: PR status MERGED, merge_commit_sha
    A-->>U: 200
    Note over A: event pull_request.merged: notification and audit
```

### 7.5 File change from the browser ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067))

```mermaid
sequenceDiagram
    autonumber
    participant U as User (editor / upload)
    participant A as WebCommitService
    participant G as GitWriter
    participant S as SecretScanService
    participant R as RefUpdatesService

    U->>A: POST /v1/repos/:ns/:repo/commits (changes, branch, baseOid, target)
    A->>A: repository.push, archive, write gate, path and size limits
    A->>A: branch rules and branch protection (same function as push)
    A->>G: if the branch tip moved past baseOid, did the same files change? (if so, 409 file_changed)
    G->>G: hash-object → ls-tree/mktree (bottom up) → commit-tree
    A->>S: secret scan on the new commit (finding → 422, ref unchanged)
    A->>G: update-ref refs/heads/<branch> (CAS) or new branch (create)
    A->>R: applied(): CI, Pages, PR head, notification, pushedAt; audit repository.file_committed
    A-->>U: commit (and the PR opened on the new branch)
```

### 7.6 Code search ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068))

```mermaid
sequenceDiagram
    autonumber
    participant R as RefUpdatesService
    participant Q as code_search_repos (queue)
    participant I as CodeIndexer (scheduler)
    participant G as GitReader
    participant D as code_search_files
    participant U as User
    participant S as CodeSearchService

    R->>Q: default branch moved → QUEUED (push, web commit, merge)
    I->>Q: lease (FOR UPDATE SKIP LOCKED)
    I->>G: ls-tree -r (tree), cat-file --batch for files whose OID changed
    I->>D: write / delete text files (exclusion rules, limits)
    I->>Q: READY, commit_sha
    U->>S: GET /v1/search/code?q= (or within a repo)
    S->>S: parse the query, permission filter (membership / repository.read)
    S->>D: parameterized LIKE + pg_trgm GIN, 5 s limit
    S-->>U: files, line groups, highlight ranges, side filter counts
```

### 7.7 Dependency security alerts ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074))

```mermaid
sequenceDiagram
    autonumber
    participant A as ADMIN / scheduler / command
    participant S as AdvisorySyncService
    participant O as OSV repository (online only)
    participant I as AdvisoryImporter
    participant R as RefUpdatesService
    participant Q as dependency_scan_repos (queue)
    participant J as DependencyScanJobs
    participant M as DependencyAlertsService
    participant N as NotificationWriter

    A->>S: upload archive (202) / Update now / daily check
    S->>O: GET /<ecosystem>/all.zip (If-None-Match) — no repo information is sent
    S->>I: read the zip as a stream, replace in a single transaction
    I->>M: rematch all repos against the stored packages (no git reads)
    R->>Q: default branch moved → QUEUED
    J->>Q: lease (FOR UPDATE SKIP LOCKED)
    J->>M: ls-tree + read lock files, parse
    M->>M: refresh repository_dependencies, open / fix / reopen alerts
    M->>N: new high/critical alerts → MAINTAINER and OWNER (single notification)
```

## 8. Address (URL) scheme

| Purpose | Pattern |
|---|---|
| Web UI | `https://git.<company>/<namespace>/<repo>` |
| REST API | `https://git.<company>/api/...` |
| Git HTTPS | `https://git.<company>/<namespace>/<repo>.git` |
| Git SSH | `git@git.<company>:<namespace>/<repo>.git` |
| Raw file | `https://git.<company>/raw/<namespace>/<repo>/<ref>/<path>`. A separate origin will be evaluated: [ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020) |

`<namespace>` is either a **username** (personal repo, e.g. `/ensar/test`) or a **project slug** (team repo, e.g. `/payment-system/api`). The two share the same name space, so the same name cannot be given to both a user and a project ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)). Names like `api`, `raw`, `admin`, `login`, `settings`, `explore`, `_next` are **reserved**.

**Visibility:** All repos are private. A user sees only the repos they own, the repos they were added to as a collaborator, or the repos in projects they are a member of. The `ADMIN` and `AUDITOR` roles see all repos ([ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026), [SECURITY_ARCHITECTURE §4](SECURITY_ARCHITECTURE.md#4-authorization-rbac)).

**Smart HTTP routing ([ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032)):** All API routes are under the `/api` global prefix. So the public path the Git client uses cannot go to the API directly. Nginx maps only requests that match these three patterns to the API's `/git/...` routes, which are kept outside the prefix:
- `^/<ns>/<repo>\.git/info/refs$` (the `service` parameter MUST be `git-upload-pack` or `git-receive-pack`),
- `^/<ns>/<repo>\.git/git-upload-pack$`,
- `^/<ns>/<repo>\.git/git-receive-pack$`.

Every other `*.git/*` path returns **404**. There is no dumb HTTP protocol (serving repo files statically). In development, the same mapping is done with Next.js `rewrites`.

**Renaming:** The username, project slug and repo name **cannot be changed** during Phases 2–8. Renaming and redirects from the old URL (`namespace_redirects`) are postponed ([ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md#3-features-that-should-be-deferred)). An ownership transfer, however, can be done without changing names.

## 9. Frontend architecture

- **Next.js App Router.** Pages are Server Components by default. Data is fetched from the API on the server side. The user's session cookie and the **client IP** (`X-Forwarded-For`, preserving the value from Nginx) are forwarded. The API trusts the `X-Forwarded-For` value only from addresses in the trusted proxy list (Nginx, web). Otherwise audit records and the IP-based rate limit would see the IP of the web container instead of the client.
- **State-changing requests (mutations)** are made only from the browser to `/api/...` with a CSRF token. Next.js **Server Actions are not used for mutations**: a single CSRF and Origin check point remains.
- **There are no business rules or authorization decisions in the frontend.** Hiding a button is only for user experience; the real check is in the API.
- **Same-origin API.** The browser sends requests only to its own origin: Next.js `rewrites` in development, Nginx in production. No CORS is needed ([ADR-009](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-009)).
- **User content** (Markdown/README, comments, file contents) is sanitized before rendering. `dangerouslySetInnerHTML` is used only with sanitized output and with code review approval.
- **Shared types and schemas** are derived from the zod schemas in `packages/shared` ([ADR-022](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-022)).

## 10. Cross-cutting concerns

| Topic | Decision |
|---|---|
| Configuration | Root `.env` (development). In production, environment variables and Docker secret files via `*_FILE`. Schema validation runs at startup; the application does not start if a variable is missing. |
| Error format | `{ "error": { "code": "REPOSITORY_NOT_FOUND", "message": "...", "requestId": "..." } }`. Stack traces are not exposed. |
| Logging | Structured JSON logs, a `requestId` on every request. Passwords, tokens, cookies and PATs are **not logged** (redaction). |
| Time | All times are UTC and `timestamptz`. |
| IDs | UUIDv7 (time-ordered). The PR number shown to users is an incrementing integer per repository. |
| API versioning | `/api/v1/...` from Phase 2 on. The health endpoint stays unversioned. |
| Tests | Unit (Vitest, next to the code). E2E with real PostgreSQL and the real `git` binary, in temporary directories. |
| Health | `GET /api/health/live`: is the process up (does not check the DB). The container healthcheck uses this, so a DB outage does not cause the API to be restarted. `GET /api/health/ready`: DB access (later, Git storage writability). Nginx and monitoring use this. For backward compatibility, the existing `GET /api/health` = `ready`. |
| Scheduled jobs | Run in-process with `@nestjs/schedule`. Each job takes a single-runner guarantee with `pg_try_advisory_lock` ([ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030)). Examples: session and token cleanup, `trash/` cleanup, Git maintenance, audit sealing. |
| Shutdown | On `SIGTERM`, no new Git transport requests are accepted, active `upload-pack`/`receive-pack` processes are given at most 60 s to finish, then the processes are terminated. |
| DB connection | The application connects with the `tayyar_app` role (DML only). Migrations run with the `tayyar_migrator` role. The superuser is only for installation ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028)). |

## 11. Scalability and limits

- **Target:** a single server, hundreds of users, thousands of repositories. Vertical scaling is considered sufficient.
- **Obstacles to horizontal scaling:** Git storage is on the local file system and rate limit counters are kept in memory. If more than one `api` instance is needed, Redis (rate limit, session cache) and shared storage are required. If this need arises, an ADR is opened.
- Long-running Git operations (large clones) are streamed and not held in memory. Timeouts and size limits are in [GIT_ENGINE_DESIGN §10](GIT_ENGINE_DESIGN.md#10-performance-and-limits).

## 12. Open questions (approval needed)

| # | Question | Impact |
|---|---|---|
| ~~Q1~~ | ~~Will there be personal repositories?~~ **Answered (2026-12-03):** Yes. All repos are private, the owner adds collaborators, administrators see all of them ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025), [ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026)). | – |
| Q1a | ~~Is the company owner `ADMIN` or `AUDITOR`? Who can create a team project?~~ **Answered (2026-12-03):** the company owner is `AUDITOR`, the system administrator is `ADMIN`; project creation is for `ADMIN` and `PROJECT_MANAGER` ([ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026), [ADR-035](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-035)) | RBAC (Phase 3) |
| Q2 | ~~Identity source?~~ **Answer for Phase 2 (2026-12-03):** local users, no open registration; LDAP/SSO postponed ([ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036)) | AuthModule design |
| Q3 | What is the estimated number of users and repositories, and the largest repository size? **Phase 4 (2026-12-06):** not known yet; we proceed with default limits, all adjustable with environment variables ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) §8). | Limits, disk and backup plan |
| Q4 | Can the company SMTP server be used for notifications? | NotificationModule (Phase 9), self-service password reset (ADR-031) |
| Q7 | ~~SSH port?~~ **Answered (2026-12-03):** host `2222` → container `22` ([ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013)) | git-ssh, user remote URLs (Phase 5) |
| Q8 | ~~Backup targets?~~ **Answered (2026-12-03):** RPO ≤ 1 hour, RTO ≤ 4 hours ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)) | Backup design (Phases 9–10) |
| Q5 | What is the domain name and the TLS certificate source (internal company CA or public CA)? | Nginx, Phase 10 |
| Q6 | Is Git LFS needed? | Storage and transport (currently out of scope) |
