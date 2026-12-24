# Database Design

> **Status:** v3 (Phase 2 decisions incorporated) · **Date:** 2026-12-03
> Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [SECURITY_ARCHITECTURE](SECURITY_ARCHITECTURE.md)

PostgreSQL 18 and Prisma 7 (driver adapter: `@prisma/adapter-pg`) are used. The Git data itself (commits, trees, blobs) is **not stored in the database**. The single source of truth is the bare repository. The database holds only platform metadata.

---

## 1. Conventions

| Topic | Rule |
|---|---|
| Table/column name | `snake_case`, tables plural (`pull_requests`). Prisma models are `PascalCase` singular, mapped with `@@map` / `@map`. |
| Primary key | `id uuid`, **UUIDv7** (`@default(uuid(7)) @db.Uuid`). Being time-ordered, it is index-friendly. |
| Time | `timestamptz` (`@db.Timestamptz(6)`), UTC. Every table has `created_at`, mutable tables have `updated_at`. |
| Deletion | Business-relevant records (projects, repositories) are deleted with a **soft delete** (`deleted_at`). Others are hard deleted. The audit log is never deleted. |
| Enum | PostgreSQL native enum (Prisma `enum`). |
| Money/counter | `integer` / `bigint`. Counter increments are done atomically with `UPDATE ... RETURNING`. |
| Secret data | Tokens and passwords are **never stored in plain text**: passwords with Argon2id, tokens with SHA-256. The TOTP secret is encrypted with AES-256-GCM. |
| Naming fields | `slug` / `username` are stored in lowercase, canonical form; the application normalizes them on input ([ADR-024](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-024)). |
| Foreign key | An index is defined for every FK. The `onDelete` policy is chosen according to the [§3.1](#31-foreign-key-delete-policy) table. |
| SQL | Raw SQL is written only with the `$queryRaw` tagged template (parameterized). `$queryRawUnsafe` is **forbidden**. |

## 2. Entity-relationship diagrams

### 2.1 Identity and authentication (Phase 2, SSH key: Phase 5)

The final form of the Phase 2 migration. Detailed constraints and migration steps: [§6](#6-phase-2-migration-design).

```mermaid
erDiagram
    users ||--o| namespaces : "personal namespace"
    users ||--o{ sessions : "session"
    users ||--o| mfa_factors : "MFA (at most 1)"
    users ||--o{ recovery_codes : "recovery"
    users ||--o{ personal_access_tokens : "PAT"
    users ||--o{ ssh_keys : "SSH key (Phase 5)"
    users ||--o{ password_reset_tokens : "activation / reset"

    users {
        uuid id PK "UUIDv7"
        text username UK "3-32, ^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$"
        text email UK "lowercase"
        text display_name
        text password_hash "argon2id PHC, NULL until activation"
        enum system_role "ADMIN | AUDITOR | PROJECT_MANAGER | USER"
        enum status "ACTIVE | SUSPENDED | DEACTIVATED"
        timestamptz password_changed_at
        timestamptz last_login_at
        int failed_login_count
        timestamptz locked_until
        timestamptz suspended_at
        uuid created_by_id FK "NULL = first ADMIN via CLI"
        timestamptz created_at
        timestamptz updated_at
    }
    namespaces {
        uuid id PK
        text path UK "username / project slug"
        enum kind "USER | PROJECT"
        uuid user_id UK, FK "kind=USER"
        timestamptz created_at
    }
    sessions {
        uuid id PK
        uuid user_id FK
        bytea token_hash UK "sha256(token)"
        enum state "MFA_PENDING | MFA_ENROLLMENT | ACTIVE"
        int mfa_failed_attempts
        inet ip
        text user_agent
        timestamptz created_at
        timestamptz last_seen_at
        timestamptz idle_expires_at
        timestamptz absolute_expires_at
        timestamptz revoked_at
        text revoked_reason "logout | rotated | password_changed | suspended ..."
    }
    mfa_factors {
        uuid id PK
        uuid user_id UK, FK
        enum type "TOTP"
        bytea secret_encrypted "AES-256-GCM: iv + ciphertext + tag"
        text key_id "encryption key version"
        bigint last_used_step "TOTP replay protection"
        timestamptz confirmed_at "NULL = setup incomplete"
        timestamptz created_at
    }
    recovery_codes {
        uuid id PK
        uuid user_id FK
        bytea code_hash UK "sha256, 80-bit code"
        timestamptz used_at
        timestamptz created_at
    }
    personal_access_tokens {
        uuid id PK
        uuid user_id FK
        text name
        text token_prefix "first characters, for display"
        bytea token_hash UK "sha256"
        text_array scopes "api:read, api:write, repository:read, repository:write"
        timestamptz expires_at "required, at most 365 days"
        timestamptz last_used_at
        inet last_used_ip
        timestamptz revoked_at
        timestamptz created_at
    }
    ssh_keys {
        uuid id PK
        uuid user_id FK
        text fingerprint_sha256 UK
        text public_key
        timestamptz created_at
    }
    password_reset_tokens {
        uuid id PK
        uuid user_id FK
        bytea token_hash UK "sha256"
        enum purpose "ACTIVATION | RESET"
        uuid created_by_id FK "ADMIN; NULL = CLI"
        timestamptz expires_at "24 hours"
        timestamptz used_at
        timestamptz revoked_at "when a new token is generated"
        timestamptz created_at
    }
```

### 2.2 Organization, repository and access (Phase 3–5)

Every repository belongs to a **namespace**. A namespace is either a user (personal repository) or a project (team repository). The first part of the URL (`/<namespace>/<repo>`) must not clash between a username and a project slug. That is why both are kept unique through a single `path` field in the shared `namespaces` table ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)).

**There is no visibility column.** All repositories are private. There is no concept of a public or "open to everyone in the company" repository ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)).

```mermaid
erDiagram
    users ||--o| namespaces : "personal namespace"
    projects ||--|| namespaces : "project namespace"
    namespaces ||--o{ repositories : "contains"
    projects ||--o{ project_members : "members"
    repositories ||--o{ repository_members : "collaborator"
    repositories ||--o{ protected_branches : "rules"
    users ||--o{ project_members : "member"
    users ||--o{ repository_members : "member"

    namespaces {
        uuid id PK
        text path UK "lowercase, username or project slug, reserved names forbidden"
        enum kind "USER | PROJECT"
        uuid user_id UK "set if kind=USER"
        uuid project_id UK "set if kind=PROJECT"
        timestamptz created_at
        timestamptz updated_at
    }
    projects {
        uuid id PK
        text name
        text description
        uuid created_by FK
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    project_members {
        uuid project_id PK, FK
        uuid user_id PK, FK
        enum role "OWNER | MAINTAINER | DEVELOPER | REPORTER"
        uuid granted_by FK
        timestamptz created_at
    }
    repositories {
        uuid id PK "the storage path is derived from this id"
        uuid namespace_id FK
        text slug "unique within the namespace"
        text description
        uuid created_by FK
        text default_branch "main"
        int next_number "atomic counter (shared by PRs and issues, Phase 11)"
        bigint size_bytes "updated periodically"
        bool is_archived
        bool is_empty
        timestamptz pushed_at
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }
    repository_members {
        uuid repository_id PK, FK
        uuid user_id PK, FK
        enum role "MAINTAINER | DEVELOPER | REPORTER"
        uuid granted_by FK
        timestamptz created_at
    }
    protected_branches {
        uuid id PK
        uuid repository_id FK
        text pattern "main, release/* (glob)"
        bool allow_force_push "default false"
        bool allow_deletion "default false"
        bool require_pull_request "direct push forbidden, default true"
        int required_approvals "default 1"
        bool dismiss_stale_approvals "default true"
        bool block_on_changes_requested "default true"
        bool require_code_owner_review "default false (Phase 21)"
        text push_min_role "DEVELOPER | MAINTAINER | OWNER, default MAINTAINER"
        text merge_min_role "DEVELOPER | MAINTAINER | OWNER, default DEVELOPER"
        uuid created_by_id FK
        timestamptz created_at
        timestamptz updated_at
    }
```

- `namespaces`: `CHECK ((kind = 'USER' AND user_id IS NOT NULL AND project_id IS NULL) OR (kind = 'PROJECT' AND project_id IS NOT NULL AND user_id IS NULL))`. When a user is created, their personal namespace is created, and when a project is created, the project namespace is created, **in the same transaction**.
- `UNIQUE (namespace_id, slug)` applies to active repositories. For soft-deleted records a partial unique index is used: `WHERE deleted_at IS NULL`. Since it cannot be expressed in the Prisma schema, it is added manually to the migration SQL.
- `protected_branches`: `UNIQUE (repository_id, pattern)`.
- `repository_members` (collaborator):
  - **In a personal repository** it is the only way of access for everyone other than the owner. The owner adds users of the system here.
  - **In a project repository** it only raises the project role.
  - How the effective role is computed: [SECURITY_ARCHITECTURE §4](SECURITY_ARCHITECTURE.md#4-authorization-rbac).
- The owner of a personal repository is `namespaces.user_id`. The owner is not written to `repository_members`; their permission is resolved in code as `OWNER`.

### 2.3 Collaboration: PR, review, release (Phase 6–8)

```mermaid
erDiagram
    repositories ||--o{ pull_requests : "PR"
    pull_requests ||--o{ pull_request_reviewers : "assigned"
    pull_requests ||--o{ pr_comments : "conversation"
    pull_requests ||--o{ reviews : "review"
    pull_requests ||--o{ pull_request_events : "timeline"
    reviews ||--o{ review_comments : "line comments"
    repositories ||--o{ releases : "release"
    users ||--o{ pull_requests : "author"

    pull_requests {
        uuid id PK
        uuid repository_id FK
        int number "unique within the repository"
        text title
        text body
        uuid author_id FK
        text source_branch
        text target_branch
        text head_sha "last known source commit"
        text base_sha "merge-base"
        enum state "OPEN | CLOSED | MERGED"
        bool is_draft
        enum merge_method "MERGE | SQUASH"
        text merge_commit_sha
        uuid merged_by FK
        timestamptz merged_at
        timestamptz closed_at
        timestamptz created_at
        timestamptz updated_at
    }
    pull_request_reviewers {
        uuid pull_request_id PK, FK
        uuid user_id PK, FK
        bool is_required
        bool is_code_owner "Phase 21: added through CODEOWNERS"
        uuid requested_by FK
        timestamptz created_at
    }
    pr_comments {
        uuid id PK
        uuid pull_request_id FK
        uuid author_id FK
        text body
        timestamptz edited_at
        timestamptz deleted_at
        timestamptz created_at
    }
    pull_request_events {
        uuid id PK
        uuid pull_request_id FK
        uuid actor_id FK "null = system"
        text type "opened, pushed, renamed, closed, merged ..."
        jsonb metadata "old/new SHA, force, reviewer; no secret data"
        timestamptz created_at
    }
    reviews {
        uuid id PK
        uuid pull_request_id FK
        uuid reviewer_id FK
        enum state "APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED"
        text commit_sha "reviewed head"
        text body
        uuid dismissed_by_id FK "null = system (stale approval)"
        text dismiss_reason
        timestamptz dismissed_at
        timestamptz submitted_at
    }
    review_comments {
        uuid id PK
        uuid review_id FK
        uuid pull_request_id FK "for queries, same as the review"
        uuid author_id FK "same as the reviewer"
        uuid in_reply_to_id FK "root comment; replies are one level"
        text path
        enum side "OLD | NEW"
        int start_line "range start, null = single line (Phase 20)"
        int line
        text commit_sha "head it was written on"
        text base_sha "merge base it was written on"
        text diff_hunk "range + at most 3 lines before"
        text body
        timestamptz resolved_at "only on the root comment"
        uuid resolved_by_id FK
        timestamptz edited_at
        timestamptz deleted_at
        timestamptz created_at
        text suggestion_applied_commit_sha "Phase 20"
        uuid suggestion_applied_by_id FK
        timestamptz suggestion_applied_at
    }
    releases {
        uuid id PK
        uuid repository_id FK
        text tag_name "SemVer, vX.Y.Z"
        text target_sha
        text title
        text notes "markdown"
        bool is_prerelease
        bool is_draft
        uuid author_id FK
        timestamptz published_at "null for a draft"
        timestamptz created_at
        timestamptz updated_at
    }
```

- `pull_requests`: `UNIQUE (repository_id, number)`. A single open PR for the same source and target: instead of a partial unique index (§5, Prisma drift), the `open_source_branch` column is used. While the PR is open it is the same as `source_branch`; when it closes it becomes `NULL`; `UNIQUE (repository_id, open_source_branch, target_branch)` and the CHECK `pull_requests_open_source_branch` guarantee this (same as the `active_slug` pattern). Other CHECKs (Phase 6 migration): title 1–256, body ≤ 65 536, source ≠ target, SHA format (SHA-1 or SHA-256 hex), `closed_at` only on a closed/merged PR, merge fields only in the `MERGED` state (`merged_at` and `merged_by_id` required; `merge_method` empty for a merge detected through a direct push).
- `pull_request_events` ([ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) §5): the PR timeline; it does not replace the audit log. Index `(pull_request_id, created_at)`. Types (CHECK): `opened`, `pushed`, `title_changed`, `ready_for_review`, `converted_to_draft`, `review_requested`, `review_request_removed`, `closed`, `reopened`, `merged`, `branch_deleted`, `branch_restored`, `review_dismissed` (Phase 7), `suggestions_applied` (Phase 20, [ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)), `code_owners_requested` (Phase 21, [ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073); actor `null`, the platform itself); `metadata` is a JSON object.
- `pr_comments`: on soft delete, `deleted_at` is set and `body` is emptied (CHECK `pr_comments_body`: 1–65 536 characters if not deleted, empty if deleted).
- `releases` ([ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044)): `UNIQUE (repository_id, tag_name)`. CHECKs (Phase 8 migration): `tag_name` matches the `v` + SemVer 2.0.0 pattern and ≤ 255 characters, title 1–256, notes ≤ 65 536, `target_sha` SHA format, `published_at` set only and always on a published (`is_draft = false`) release. Index `(repository_id, published_at)`. `author_id → users` `RESTRICT` (users are not deleted, they are suspended).
- Line comments are anchored with `commit_sha + base_sha + path + side + line`. The position is not stored: on read it is shifted using the diff between the comment's commit and the current head; if the line changed, the comment counts as "outdated" ([ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) §11). Replies are written with their own `COMMENTED` reviews and `in_reply_to_id` points to the root comment (CHECK: the root comment itself is not a reply; resolution fields only on the root). Deletion is soft (same as `pr_comments`). CHECKs: `side`, `line ≥ 1`, SHA format, `diff_hunk` ≤ 65 536 (4 096 until Phase 20), body 1–65 536 (empty if deleted). Index `(pull_request_id, created_at)`. Phase 20 ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)): `start_line` is the first line of the range (CHECK: `1 ≤ start_line < line`, at most 50 lines, only on the root comment); the range is shifted line by line on read, and if a line inside it changed, the comment becomes "outdated". The `suggestion_applied_*` triple holds the commit in which the comment's suggestion was applied, who applied it and when (CHECK: all three together); `suggestion_applied_by_id → users` `RESTRICT`, indexed.
- `reviews` (ADR-043 §6–7): CHECK: if `DISMISSED`, `dismissed_at` is set; body ≤ 65 536; SHA format. Index `(pull_request_id, reviewer_id, submitted_at)`. The effective decision is the last review that is not `COMMENTED`.
- `protected_branches` (ADR-043 §1–3): CHECK: pattern 1–255 characters, `required_approvals` 0–10, roles `DEVELOPER | MAINTAINER | OWNER` (`push_min_role` and `merge_min_role`, text + CHECK rather than an enum). `UNIQUE (repository_id, pattern)`; at most 50 rules per repository, enforced in the application. Phase 21 ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)): if `require_code_owner_review` is on, every changed file needs an approval from one of its CODEOWNERS owners; if several rules match, one is enough. The CODEOWNERS file lives on the target branch, not in the database; `pull_request_reviewers.is_code_owner` only shows how the reviewer was added, and the file determines the approval condition every time.

### 2.4 Audit and notifications (Phase 2 / Phase 9)

```mermaid
erDiagram
    users ||--o{ notifications : "recipient"
    users ||--o{ audit_logs : "actor"

    audit_logs {
        bigint seq PK "identity, gapless sequence (for the chain)"
        uuid id UK
        timestamptz occurred_at
        uuid actor_id FK "null = system"
        text actor_username "snapshot copy, readable even if the name changes"
        enum actor_type "USER | SYSTEM | TOKEN | SSH_KEY"
        bool admin_override "administrator access to someone else's resource"
        text action "auth.login.succeeded, repo.created ..."
        text target_type
        uuid target_id
        uuid namespace_id "for filtering"
        uuid repository_id "for filtering"
        inet ip
        text user_agent
        text request_id
        jsonb metadata "contains no secret data"
        bytea chain_hash "filled by the sealing job (Phase 9)"
        timestamptz sealed_at
    }
    notifications {
        uuid id PK
        uuid user_id FK
        text type
        uuid repository_id FK "access filter, deleted by purge"
        uuid pull_request_id FK
        jsonb payload
        timestamptz read_at
        timestamptz created_at
    }
```

### 2.5 Issues (Phase 11, [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058))

```mermaid
erDiagram
    repositories ||--o{ issues : "issue"
    repositories ||--o{ labels : "label definition"
    issues ||--o{ issue_comments : "conversation"
    issues ||--o{ issue_events : "timeline"
    issues ||--o{ issue_labels : ""
    labels ||--o{ issue_labels : ""
    issues ||--o{ issue_assignees : "assigned"
    users ||--o{ issue_assignees : ""
    pull_requests ||--o{ pull_request_issue_links : "closes #N"
    issues ||--o{ pull_request_issue_links : ""
    issues ||--o{ notifications : "issue notification"

    issues {
        uuid id PK
        uuid repository_id FK
        int number "unique within the repository, counter shared with PRs"
        text title "1-256"
        text body "<= 65536"
        uuid author_id FK
        enum state "OPEN / CLOSED"
        enum close_reason "COMPLETED / NOT_PLANNED, set while closed"
        uuid closed_by_id FK
        timestamptz closed_at
        int comment_count "for list sorting"
    }
    labels {
        uuid id PK
        uuid repository_id FK
        text name "1-50, lower(name) unique within the repository"
        text color "#rrggbb"
        text description "<= 100"
    }
```

- Deletion: when a repository is deleted (purge), everything cascades; when a label is deleted, `issue_labels` cascades (the name stays as text in the timeline); users are `Restrict` (not deleted, suspended).
- `issue_events` is append-only (`tayyar_app`: `INSERT`, `SELECT`). `pull_request_issue_links` is rewritten every time the PR description is saved.
- Indexes: `issues (repository_id, state, number DESC)`, `issues (repository_id, updated_at)`, `issue_labels (label_id)`, `issue_assignees (user_id)`, `issue_comments (issue_id, created_at)`, `notifications (issue_id)`.

### 2.6 Built-in CI (Phase 12, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060))

```mermaid
erDiagram
    repositories ||--o{ ci_runs : "run"
    ci_runs ||--o{ ci_jobs : "job"
    ci_jobs ||--o{ ci_steps : "step"
    ci_jobs ||--o{ ci_log_chunks : "log chunk"
    repositories ||--o{ ci_secrets : "CI secret"
    repositories ||--o{ commit_statuses : "check"
    ci_jobs |o--o{ commit_statuses : "ci/<job>"
    ci_runs |o--o{ notifications : "ci_failed"

    ci_runs {
        uuid id PK
        uuid repository_id FK
        int number "unique within the repository (next_ci_run_number)"
        text sha "40/64 hex"
        text branch "branch name (source branch for a PR)"
        text title "commit subject, <= 200 (list without going to Git)"
        enum event "push / pull_request / rerun"
        enum state "queued / running / success / failure / error / cancelled"
        text config_error "configuration error (with its line)"
    }
    ci_jobs {
        uuid id PK
        uuid run_id FK
        text name "unique within the run"
        int position "ci.yml order, unique within the run"
        text image "on the allowlist"
        enum state "queued / running / success / failure / error / cancelled"
        text lease_token_hash "SHA-256 of the lease token"
        timestamptz leased_until "heartbeat"
    }
    ci_secrets {
        uuid id PK
        uuid repository_id FK
        text name "^[A-Z_][A-Z0-9_]{0,63}$, unique within the repository"
        bytea ciphertext "AES-256-GCM, HKDF(MFA key)"
        text key_id
    }
    commit_statuses {
        uuid id PK
        uuid repository_id FK
        text sha
        text context "ci/<job> (1-100)"
        enum state "pending / success / failure / error"
    }
```

- `ci_allowed_images` (the ADMIN allowlist) is independent of repositories. `protected_branches.required_status_checks` (text[], ≤ 20) holds the required contexts.
- Deletion: when a repository is deleted, everything cascades; when a run is deleted, its jobs, steps, log chunks, and the `ci_job_id` of the linked statuses (`SetNull`).
- Leasing with `FOR UPDATE SKIP LOCKED` (the ADR-048 §3 pattern); only the digest of the lease token is stored.
- Indexes: `ci_runs (repository_id, created_at DESC)`, `ci_runs (repository_id, sha)`, `ci_jobs (state, created_at)`, `ci_jobs (run_id, position)` (unique; since a run's jobs are written with the same `created_at`, the page and the queue sort by `position`), `commit_statuses (repository_id, sha, context, created_at DESC)`.

### 2.7 Pages (Phase 15, [ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066))

```mermaid
erDiagram
    repositories ||--o| pages_sites : "site"
    pages_sites ||--o{ pages_builds : "build"
    pages_sites ||--o{ pages_previews : "preview"
    pull_requests ||--o| pages_previews : "PR"
    pages_builds |o--o{ pages_previews : "displayed build"
    ci_jobs |o--o{ pages_builds : "CI-sourced"
    pages_sites ||--o{ pages_sessions : "site session"
    sessions ||--o{ pages_sessions : "main session"

    pages_sites {
        uuid id PK
        uuid repository_id FK "unique"
        text label "unique, ^[a-z0-9](-?[a-z0-9])*$, <= 40, no '--'"
        enum source "branch / ci"
        text branch "source branch"
        text folder "'' = root; normalized relative path"
        enum visibility "repository / internal"
        bool spa "path not found -> index.html"
        bool previews "PR previews on"
        uuid live_build_id FK "SetNull"
        timestamptz suspended_at "ADMIN suspension"
        text suspended_reason
    }
    pages_builds {
        uuid id PK
        uuid site_id FK
        text sha "40/64 hex"
        enum source "branch / ci"
        text folder "for the branch source"
        enum state "queued / running / ready / failed / expired"
        text error "reason in Turkish, <= 500"
        bigint bytes
        int files
        uuid ci_job_id FK "SetNull"
        timestamptz finished_at
    }
    pages_previews {
        uuid id PK
        uuid site_id FK
        uuid pull_request_id FK "unique"
        int number "PR number (for the address)"
        text head_sha
        uuid build_id FK "SetNull"
    }
    pages_auth_codes {
        uuid id PK
        text code_hash "SHA-256, unique"
        uuid site_id FK
        uuid user_id FK
        uuid session_id FK "main session, Cascade"
        int preview_number "null = site"
        timestamptz expires_at "60 s"
        timestamptz used_at
    }
    pages_sessions {
        uuid id PK
        text token_hash "SHA-256, unique"
        uuid site_id FK
        uuid user_id FK
        uuid session_id FK "main session, Cascade"
        timestamptz expires_at "<= 12 hours, cannot outlive the main session"
    }
```

- Deletion: when a repository is permanently deleted (purge), everything cascades, and the files are deleted from disk by the scheduler. When the main session is deleted/revoked, the site sessions and codes cascade.
- `pages_builds (site_id, sha, source, folder)` is unique for the same source of the same commit (a republish reuses the same build). Leasing with `FOR UPDATE SKIP LOCKED`.
- `pages_auth_codes` and `pages_sessions` hold only digests; the scheduler deletes expired ones.
- Indexes: `pages_builds (state, created_at)`, `pages_builds (site_id, created_at DESC)`, `pages_previews (site_id)`, `pages_sessions (session_id)`, `pages_auth_codes (expires_at)`.

### 2.8 Code search (Phase 17, [ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068))

```mermaid
erDiagram
    repositories ||--o| code_search_repos : "index state"
    repositories ||--o{ code_search_files : "indexed file"

    code_search_repos {
        uuid repository_id PK "FK cascade"
        text commit_sha "indexed commit, null = never"
        enum state "queued / running / ready / failed"
        timestamptz queued_at
        timestamptz leased_until
        timestamptz indexed_at
        int files
        bigint bytes
        bool partial "repository limit exceeded"
        text error "<= 500"
    }
    code_search_files {
        uuid repository_id PK "FK cascade"
        text path PK "path on the default branch"
        text blob_oid
        text ext "lowercase, without the dot"
        text language "from the extension"
        int size
        text content "UTF-8 text"
    }
```

- The `pg_trgm` extension is installed in the migration (`tayyar_migrator`); it ships with PostgreSQL and is a "trusted" extension.
- Indexes: `content gin_trgm_ops` and `path gin_trgm_ops` (GIN) on `code_search_files`, `(repository_id, language)`; `code_search_repos (state, queued_at)`. Leasing with `FOR UPDATE SKIP LOCKED`.
- The source is Git: the data of the two tables is not backed up (`pg_dump --exclude-table-data`), and after a restore the consistency job rebuilds the index from scratch.
- Permissions are not kept in the index; they are applied on every query by joining with `repositories`.

### 2.9 Mentions (Phase 19, [ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070))

```mermaid
erDiagram
    users ||--o{ mentions : "mentioned"
    repositories ||--o{ mentions : "repository"
    issues |o--o{ mentions : "issue text"
    pull_requests |o--o{ mentions : "PR text"

    mentions {
        uuid id PK
        uuid user_id FK "cascade"
        uuid repository_id FK "cascade"
        uuid issue_id FK "null, cascade"
        uuid pull_request_id FK "null, cascade"
        uuid issue_comment_id FK "null, cascade"
        uuid pr_comment_id FK "null, cascade"
        uuid review_id FK "null, cascade"
        uuid review_comment_id FK "null, cascade"
        uuid source_id "ID of the text"
        timestamptz created_at
    }
```

- One row = "this person was notified that they were mentioned in this text". When the text is edited, rows are not deleted: only names newly added to the text are notified; a name that was removed and added back is not notified a second time.
- `UNIQUE (source_id, user_id)`; an index for every FK. CHECKs: exactly one subject (`issue_id` or `pull_request_id`), at most one source (comment/review/line comment; if none, the body of the subject), an issue comment only with an issue, a PR comment/review/line comment only with a PR, `source_id = COALESCE(source, subject)`.
- `users.email_mentions` (default `true`): the mention email can be turned off separately; the bell notification is always written. `issue.mentioned` and `pull_request.mentioned` were added to the `notifications.type` CHECK.
- The text is not stored; the notification `payload` holds only the repository, number, title and the actor.

### 2.10 Dependency security alerts (Phase 22, [ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074))

```mermaid
erDiagram
    security_advisories ||--o{ security_advisory_packages : "affected package"
    users |o--o{ advisory_sources : "last uploader"
    repositories ||--o{ repository_dependencies : "package in the lock file"
    repositories ||--o| dependency_scan_repos : "scan state"
    repositories ||--o{ security_alerts : "alert"
    users |o--o{ security_alerts : "dismissed by"

    security_advisories {
        text ecosystem PK "npm / PyPI"
        text id PK "GHSA-, PYSEC-, MAL-..."
        text_arr aliases "<= 20"
        text summary "<= 500"
        text severity "critical / high / moderate / low / unknown"
        bool malicious
        timestamptz published_at
        timestamptz modified_at
    }
    security_advisory_packages {
        bigint id PK
        text ecosystem
        text advisory_id "FK (ecosystem, advisory_id) cascade"
        text name "normalized"
        jsonb ranges "SEMVER / ECOSYSTEM events"
        text_arr versions
    }
    advisory_sources {
        text ecosystem PK
        text source "online / upload / cli"
        text etag
        text last_modified
        timestamptz imported_at
        uuid imported_by_id FK "set null"
        int advisory_count
        timestamptz last_attempt_at
        text last_error "<= 500"
    }
    repository_dependencies {
        uuid id PK
        uuid repository_id FK "cascade"
        text manifest_path
        text ecosystem
        text name
        text version
    }
    dependency_scan_repos {
        uuid repository_id PK "FK cascade"
        enum state "queued / running / ready / failed"
        timestamptz queued_at
        timestamptz leased_until
        timestamptz scanned_at
        text commit_sha
        jsonb manifests "path, ecosystem, package count, error"
        text error "<= 500"
    }
    security_alerts {
        uuid id PK
        uuid repository_id FK "cascade"
        text ecosystem
        text advisory_id "no FK: the alert stays when the data is refreshed"
        text package_name
        text versions "comma-separated, at most 10"
        text fixed_version
        text manifest_path
        text severity
        text state "open / fixed / dismissed"
        text dismissed_reason
        text dismissed_note "<= 500"
        uuid dismissed_by_id FK "restrict"
        timestamptz dismissed_at
        timestamptz fixed_at
    }
```

- The vulnerability data can be rebuilt from the source; the import is a single transaction (with `pg_try_advisory_xact_lock`, the API and the command line do not run at the same time): the ecosystem's rows are deleted, the records in the archive are written in groups of 1 000, with a single JSON parameter per group (`jsonb_to_recordset`) (the npm archive in 2026-12: 233 623 records, ~16 s, peak heap ~330 MB), and finally `advisory_sources` is updated. On error the transaction is rolled back, and only `last_attempt_at`/`last_error` are written.
- `UNIQUE (repository_id, advisory_id, package_name, manifest_path)` for `security_alerts`; indexes `(repository_id, state)`, `(ecosystem, state)`. `security_advisory_packages (ecosystem, name)` is the matching index.
- CHECKs: ecosystem `npm | PyPI`, severity values, state values, dismissal reason (`not_used`, `risk_accepted`, `false_positive`, `no_fix`), note ≤ 500; `dismissed` ⇔ reason, dismisser and time set (note only when dismissed); `fixed` ⇔ `fixed_at` set; text lengths.
- `security_alerts.advisory_id` is deliberately not an FK: alerts and dismissal decisions are not lost when the data is reloaded; if the record no longer exists, the summary is shown empty, and since there is no match, the alert becomes `fixed` at the next matching run.
- `repository.security_alert` was added to the `notifications.type` CHECK (the subject is the repository; `payload.number` is the number of new alerts, `payload.title` the package names). The migration adds the `npm` and `PyPI` rows to `advisory_sources`.

## 3. Integrity and concurrency

| Situation | Solution |
|---|---|
| Assigning PR and issue numbers | `UPDATE repositories SET next_number = next_number + 1 WHERE id = $1 RETURNING next_number - 1`, in the same transaction as the PR or issue insert (the row lock guarantees the order; within a repository a number belongs either to a PR or to an issue, Phase 11, ADR-058 §2). |
| Concurrent merges / ref updates in the same repository | `pg_advisory_xact_lock(hashtextextended(repository_id::text, 0))` and, on the Git side, CAS for `update-ref` (old value check). |
| Repository creation (DB + disk) | 1) The DB record is created inside a transaction with `is_empty=true`. 2) `git init --bare` is run. 3) If the disk step fails, the DB record is rolled back. If the disk step succeeds but the commit fails, the orphan directory is deleted by a cleanup job ([GIT_ENGINE_DESIGN §3](GIT_ENGINE_DESIGN.md#3-storage-layout)). |
| Soft-deleted repository | The directory is moved under `trash/` and permanently deleted after N days (configurable). |
| Audit log immutability | The `tayyar_app` role has only `INSERT, SELECT` permission on this table (Phase 2). A `BEFORE UPDATE OR DELETE` trigger throws an exception; the only exception is the sealing job filling the `chain_hash`/`sealed_at` columns once (a separate `tayyar_audit_sealer` role, Phase 9). |
| Audit hash chain | **Not computed at insert time.** Concurrent inserts would race for the "previous hash" and all writes would be serialized into a single queue. Instead, a scheduled sealing job processes the unsealed records in `seq` order in a single transaction: `chain_hash = sha256(previous chain_hash ‖ canonical record)`. The last hash is periodically written to an external WORM store. A verification job recomputes the chain from the start. |
| Audit targets | The `target_id`, `repository_id` and `namespace_id` columns have **no FK**: the record stays even if the target is deleted. There is only the `actor_id → users` FK (users are not deleted anyway). |
| User deletion | [ADR-077](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-077): an administrator deletes. If there is no `RESTRICT` row pointing to the user (they left no trace, e.g. their invitation was never opened), the row is **deleted** together with their personal namespace, and the name and email become free. If there is one, it is **anonymized**: `status = DEACTIVATED`, username `silinmis-…`, email `…@deleted.invalid`, display name "Deleted user"; sessions and PATs are revoked, SSH keys and MFA are deleted. Authorship information (PRs, comments, issues, audit) is kept. A user with personal repositories is not deleted (transfer or delete them first). |
| Namespace reuse | The `namespaces.path` value of a deleted project or a deactivated user is **not released**. The remote URL of old clones does not point to someone else's repository. |
| Session `last_seen_at` | Updated not on every request but at most **once every 60 seconds**. No write load is created on read-heavy traffic. |

### 3.1 Foreign key delete policy

| Relation | `ON DELETE` | Reason |
|---|---|---|
| `* → users` (author, actor, granted_by, created_by, merged_by) | `RESTRICT` | A user who left a trace is not deleted but anonymized; this constraint answers the question "is there a trace" ([ADR-077](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-077)) |
| `sessions`, `mfa_factors`, `recovery_codes`, `personal_access_tokens`, `password_reset_tokens`, `ssh_keys` → `users` | `CASCADE` | Identity data belonging only to the user; it goes with a user who left no trace when that user is deleted (ADR-077). |
| `namespaces → users / projects` | `RESTRICT` | The namespace path is not released |
| `repositories → namespaces` | `RESTRICT` | A repository is first soft deleted, then purged. Ownership transfer updates `namespace_id`. |
| `project_members → projects`, `repository_members → repositories` | `CASCADE` | Membership disappears together with the resource (during purge) |
| `protected_branches`, `pull_requests`, `releases → repositories` | `CASCADE` | Only takes effect when the repository is **purged** (after 30 days). Nothing is deleted on soft delete. |
| `pull_request_reviewers`, `pr_comments`, `reviews → pull_requests`, `review_comments → reviews` | `CASCADE` | Same reason |
| `review_comments.in_reply_to_id → review_comments` | `SET NULL` | Thread integrity is not broken |

### 3.2 Database roles ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028))

| Role | Permissions | Used by |
|---|---|---|
| `postgres` (superuser, `POSTGRES_USER`) | Everything | Only the container's first setup and the init script. **The application does not connect with this role.** |
| `tayyar_migrator` | Owner of the `public` schema: DDL | `prisma migrate` (`MIGRATION_DATABASE_URL`) |
| `tayyar_app` | `SELECT, INSERT, UPDATE, DELETE` on tables, `USAGE` on sequences. Only `INSERT, SELECT` on `audit_logs`. No DDL or `CREATE` permission, no `SUPERUSER`/`CREATEROLE`/`CREATEDB`. | API (`DATABASE_URL`) |
| ~~`tayyar_audit_sealer`~~ | In Phase 9, instead of a separate role, an `audit_seal()` `SECURITY DEFINER` function (owned by `tayyar_migrator`); `tayyar_app` only gets `EXECUTE`, and the database computes the hash ([ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049)) | Sealing job (API scheduler) |
| ~~`tayyar_backup`~~ | In Phase 9, the backup is taken with `tayyar_migrator` (`BACKUP_DATABASE_URL`; `pg_dump` must read the sequences) ([ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050)) | Backup command |

`ALTER DEFAULT PRIVILEGES FOR ROLE tayyar_migrator ... GRANT ... TO tayyar_app` is used so that permissions on new tables are granted automatically.

> **Status (2026-12-03):** The review found that the application connected with `POSTGRES_USER`, i.e. as a **superuser** (AR-01). A superuser bypasses all permission restrictions and triggers, and on SQL injection can run commands with `COPY ... TO PROGRAM`. **Fixed in Phase 1 (P1-05):** the `tayyar_migrator` / `tayyar_app` roles are created by `infrastructure/docker/postgres/init/01-roles.sql`. The `_prisma_migrations` table is closed to `tayyar_app`. For `tayyar_app`: `statement_timeout = 30s`, `idle_in_transaction_session_timeout = 60s`. Verification: `apps/api/test/db-roles.e2e-spec.ts`.

### 3.3 Server settings

- `data_checksums = on`. On by default in PostgreSQL 18 and verified in the existing container. Detects silent disk corruption.
- `TimeZone = UTC` (verified).
- In production: `log_min_duration_statement`, `statement_timeout` (e.g. 30 s for the application role) and `idle_in_transaction_session_timeout` are set.

## 4. Index strategy (initial)

- All FK columns.
- `sessions (token_hash)`, `personal_access_tokens (token_hash)` and `ssh_keys (fingerprint_sha256)`: unique and the hot path of authentication.
- `sessions (user_id) WHERE revoked_at IS NULL`: for ending all of a user's sessions.
- `pull_requests (repository_id, state, updated_at DESC)`: the PR list.
- `audit_logs (occurred_at DESC)`, `(actor_id, occurred_at DESC)`, `(repository_id, occurred_at DESC)`. If the volume grows, monthly partitioning is considered.
- `notifications (user_id, read_at, created_at DESC)`; `(read_at)` for the cleanup job. `notifications.repository_id` and `pull_request_id` (Phase 6, ADR-042 §11): when the list is read, the user's continued access to the repository is checked; when the repository is purged, the notifications are deleted too (`CASCADE`). Types are fixed with a CHECK, `payload` is a JSON object and contains no secret data.

## 5. Migration policy

1. Schema changes are created only with `prisma migrate dev`. **`prisma db push` is not used.**
2. The generated `migration.sql` is read in code review. Parts Prisma cannot express, such as triggers, grants, `CHECK`s and partial indexes, are added manually to the same migration.
   - **Verified constraint (2026-12-03):** Prisma 7.10.1 has no partial index support (not even as a preview feature). Indexes without a counterpart in the schema **may be detected as drift and proposed for DROP** at the next `migrate dev`.
   - **Rule:** For every manually added object, `prisma migrate diff --from-migrations … --to-schema …` is run after the migration and empty output is expected. This check is added to CI (Phase 2).
   - If a drift problem arises, an equivalent structure that Prisma can express is used instead of a partial unique index. For example an `active_slug` column for active records (set to `NULL` on soft delete) with a normal `UNIQUE` on it; in PostgreSQL, `NULL` values do not count as a unique violation.
3. In production, `prisma migrate deploy` is run. Irreversible changes (dropping a column, narrowing a type) are split across several releases with **expand → migrate → contract** steps.
4. Migrations are separate from idempotent seeds. Seeds run only in the development environment and contain no real company data.

## 6. Phase 2 migration design

Phase 1's `users` table (migration `20261203141110_init`) was never used and is empty. The Phase 2 migration (`phase2_auth`) brings this table to the target conventions and adds the identity tables. The migration is applied by `tayyar_migrator`; the application runs as `tayyar_app` ([ADR-028](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-028)).

### 6.1 Steps

1. **Enums:** `SystemRole (ADMIN, AUDITOR, PROJECT_MANAGER, USER)`, `UserStatus`, `NamespaceKind`, `SessionState`, `MfaType`, `ResetTokenPurpose`, `AuditActorType`.
2. **`users` is converted:** with the `ALTER TABLE` generated by Prisma, `name` is dropped, `display_name` and the auth columns are added, the time columns become `timestamptz(6)` (the table is empty, no data loss). `id` is UUIDv7 (generated by the Prisma client). The generated SQL was not touched; this way the drift check compares against Prisma's own output.
3. **New tables:** `namespaces`, `sessions`, `mfa_factors`, `recovery_codes`, `password_reset_tokens`, `personal_access_tokens`, `audit_logs`. `ssh_keys` is added in Phase 5.
4. **Manually added SQL** (what Prisma cannot express):
   - `CHECK (username ~ '^[a-z0-9](?:[a-z0-9-]{1,30})[a-z0-9]$' AND position('--' in username) = 0)`, `CHECK (email = lower(email))`.
   - `namespaces`: `CHECK (path = lower(path))`, `CHECK (kind <> 'USER' OR user_id IS NOT NULL)` (extended with `project_id` in Phase 3).
   - `personal_access_tokens`: `CHECK (expires_at <= created_at + interval '366 days')`.
   - `audit_logs`: `REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM tayyar_app`; `BEFORE UPDATE OR DELETE` (row) and `BEFORE TRUNCATE` (statement) triggers throw an exception. The Phase 9 sealing exception is added in a separate migration.
5. **Drift check:** `prisma migrate diff --from-migrations prisma/migrations --to-schema prisma/schema.prisma --exit-code` runs in CI; since the manually added `CHECK`s and triggers are not part of Prisma's drift definition, an empty diff is expected. Partial indexes are not used ([§5](#5-migration-policy)).

### 6.2 Constraints and indexes

| Table | Constraint / index | Why |
|---|---|---|
| `users` | `UNIQUE(username)`, `UNIQUE(email)`, `CHECK` format | Canonical name ([ADR-024](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-024)) |
| `namespaces` | `UNIQUE(path)`, `UNIQUE(user_id)` | User and project names share a single name space ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)) |
| `sessions` | `UNIQUE(token_hash)`, `INDEX(user_id)`, `INDEX(absolute_expires_at)` | Hot path, bulk revocation, cleanup job |
| `mfa_factors` | `UNIQUE(user_id)` | One TOTP factor per user |
| `recovery_codes` | `UNIQUE(code_hash)`, `INDEX(user_id)` | Atomic single use |
| `password_reset_tokens` | `UNIQUE(token_hash)`, `INDEX(user_id)`, `INDEX(expires_at)` | Atomic single use, cleanup |
| `deploy_targets`, `deploy_link_codes` ([ADR-082](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-082)) | `UNIQUE(token_hash)` / `UNIQUE(code_hash)`, `INDEX(repository_id)`, `INDEX(expires_at)` | Deploy targets and setup codes: SHA-256 only; `repository_id → repositories` `CASCADE`; last status with a CHECK (`SUCCESS`/`FAILURE`, three fixed reasons) |
| `device_link_codes` ([ADR-080](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-080)) | `UNIQUE(code_hash)`, `INDEX(user_id)`, `INDEX(expires_at)` | "Connect your computer" codes: SHA-256 only, atomic single use; `user_id → users` `CASCADE` |
| `personal_access_tokens` | `UNIQUE(token_hash)`, `INDEX(user_id)` | Hot path, bulk revocation |
| `audit_logs` | `PK(seq)`, `UNIQUE(id)`, `INDEX(occurred_at)`, `INDEX(actor_id, occurred_at)`, `INDEX(action, occurred_at)` | Listing and filtering |

FK delete policies are as in [§3.1](#31-foreign-key-delete-policy): identity tables `CASCADE`, `created_by_id` and `audit_logs.actor_id` `RESTRICT`.

### 6.3 Atomic operations

| Operation | Implementation |
|---|---|
| User creation | `users` + `namespaces` (same `path`) + activation token + audit record in a single transaction. If `path` clashes (reserved, existing user/project), `409`. |
| Token consumption (reset, recovery code) | `UPDATE … SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()`; rejected if the affected row count is not 1. The same token passes only once even in two parallel requests. |
| TOTP replay | `UPDATE mfa_factors SET last_used_step = $step WHERE id = $1 AND (last_used_step IS NULL OR last_used_step < $step)`. |
| Suspension | `users.status`, all `sessions.revoked_at`, all `personal_access_tokens.revoked_at` and the audit record in a single transaction. |
| Failed login counter | `UPDATE users SET failed_login_count = failed_login_count + 1 … RETURNING failed_login_count` (race-free increment). |

## 6b. Phase 3 migration design

Migration names: `phase3_authorization` and its fix `phase3_active_slug_not_null`. Scope: [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038). It runs as `tayyar_migrator`; `tayyar_app` only gets row permissions.

### 6b.1 Steps

1. **Enums:** `ProjectRole (OWNER, MAINTAINER, DEVELOPER, REPORTER)`, `CollaboratorRole (MAINTAINER, DEVELOPER, REPORTER)`. A collaborator cannot be `OWNER`: the owner of a personal repository is `namespaces.user_id`.
2. **`projects`:** `id`, `name` (1–100), `description` (≤ 1000, default `''`), `created_by_id → users` (`RESTRICT`), `deleted_at`, `created_at`, `updated_at`. The slug is not a separate column; it is `namespaces.path`.
3. **`namespaces`:** `project_id → projects` (`UNIQUE`, `RESTRICT`) is added. The Phase 2 constraint `namespaces_user_kind` is dropped and replaced by the full constraint from §2.2: `namespaces_owner_xor CHECK ((kind = 'USER' AND user_id IS NOT NULL AND project_id IS NULL) OR (kind = 'PROJECT' AND project_id IS NOT NULL AND user_id IS NULL))`.
4. **`project_members`:** PK `(project_id, user_id)`, `role ProjectRole`, `granted_by_id → users`, `created_at`, `updated_at`. `project_id` `CASCADE`, `user_id` `RESTRICT`. Index: `(user_id)`.
5. **`repositories`:** all the columns from §2.2 (`namespace_id`, `slug`, `description`, `created_by_id`, `default_branch` = `main`, `next_pr_number` = 1, `size_bytes` = 0, `is_archived`, `is_empty` = true, `pushed_at`, `deleted_at`, timestamps) and **`active_slug`**. In Phase 3 there is only metadata; the repository on disk is created in Phase 4.
   - **Uniqueness compatible with soft delete:** since Prisma cannot express a partial index (§5), `active_slug` is used: equal to `slug` on an active record, `NULL` on a deleted record. `UNIQUE (namespace_id, active_slug)` is expressed in the Prisma schema, so no drift occurs.
   - `CHECK`s: `repositories_slug_format` (`^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$`, does not end with `.git`, does not contain `..`), `repositories_active_slug` (`(deleted_at IS NULL AND active_slug IS NOT DISTINCT FROM slug) OR (deleted_at IS NOT NULL AND active_slug IS NULL)`; `IS NOT DISTINCT FROM` instead of `=`, because `NULL = slug` yields `NULL` and a `CHECK` does not reject `NULL`), `next_pr_number >= 1`, `size_bytes >= 0`, `description` ≤ 1000.
6. **`repository_members`:** PK `(repository_id, user_id)`, `role CollaboratorRole`, `granted_by_id → users`, `created_at`, `updated_at`. `repository_id` `CASCADE`, `user_id` `RESTRICT`. Index: `(user_id)`.
7. **`admin_access_marks`:** so that an administrator's access to someone else's repository is written as an audit record "once per day for the same repository in the same session" ([SECURITY §4.1](SECURITY_ARCHITECTURE.md#41-model)). PK `(credential_id, repository_id, day)`; `credential_id` is the session or PAT ID (no FK), `day` is the UTC date. If `INSERT … ON CONFLICT DO NOTHING` added a row, the audit record is written. Marks older than 2 days are deleted by the hourly cleanup job. The audit record itself is in `audit_logs`; this table only prevents repetition.
8. **`CHECK`s (project):** `projects_name_length`, `projects_description_length`.

### 6b.2 Atomic operations

| Operation | Rule |
|---|---|
| Project creation | `projects` + `namespaces` (kind `PROJECT`, `path` = slug) + the first `OWNER` membership + audit in a single transaction. If `path` clashes (username, another project, reserved name), `409`. |
| Last `OWNER` protection | In the transaction that removes or demotes an `OWNER`, the project's `OWNER` rows are locked with `SELECT … FOR UPDATE`; if after the operation no `OWNER` belonging to an active user remains, `409 last_owner`. Of two concurrent operations only one passes (covered by an e2e test). |
| Membership change | Membership row + audit record in the same transaction. |

## 7. Data retention

| Data | Retention |
|---|---|
| Expired / revoked session | Deleted after 30 days |
| Used password reset token | Deleted after 7 days |
| Read notification | 180 days |
| CI log chunks | 30 days ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §12) |
| CI runs (jobs, steps) | 90 days; commit statuses do not live with the run but with the repository |
| Audit log | Indefinitely (or company policy). Archiving is done instead of deletion. |
| Soft-deleted repository | Permanently deleted from disk and DB after 30 days (the audit record stays) |
