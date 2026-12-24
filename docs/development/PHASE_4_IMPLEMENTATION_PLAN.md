# Phase 4: Project and Repository Implementation Plan

> **Status:** Approved, in progress · **Date:** 2026-12-06 · **Approval:** product owner (Phase 3 approval and Phase 4 decisions 1–4)
> Related: [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §4, §6, §7](../architecture/SECURITY_ARCHITECTURE.md) · [DATABASE_DESIGN §2.2](../architecture/DATABASE_DESIGN.md#22-organization-repository-and-access-phase-35) · [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#phase-4-project-and-repository) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Phase 4 delivers repository creation on disk, the file browser, README and raw file serving, repository settings, archiving, deletion and restore, ownership transfer, and project settings and project deletion. Push, clone and branch operations are in Phase 5.

## 1. Final decisions (product owner, 2026-12-06)

| # | Decision | Record |
|---|---|---|
| 1 | A new repository is optionally initialized with a README (the platform writes the first commit) | [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) §1 |
| 2 | A deleted repository stays in `trash/` for 30 days; only `ADMIN` restores it, with a reason; afterwards it is deleted permanently | ADR-039 §2 |
| 3 | Ownership transfer: `OWNER` (to a target where it can create repositories) and `ADMIN` (with a reason, anywhere) | ADR-039 §3 |
| 4 | Q3 stays open; the initial limits are the GIT_ENGINE §10 values, set via environment variables | ADR-039 §8 |
| – | Disk path from the last 4 hex digits of the UUID (UUIDv7 fix); raw file serving; `upload-archive` disabled | [ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014), [ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020), [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) accepted |
| – | `repository.archive` permission (`OWNER`, `ADMIN` with a reason); a project is deleted only if it has no active repository | ADR-039 §4–5 |

## 2. Git layer (`GitModule`, pure infrastructure)

- **`GitRunner.run()`** (GIT_ENGINE §4): `spawn(GIT_BINARY, args, { shell: false })`, subcommand allowlist, environment built from scratch, `-c core.fsmonitor=false -c protocol.allow=never`, timeout (`SIGTERM`, `SIGKILL` 2 s later), output limit, read semaphore (`GIT_READ_CONCURRENCY`, `503 git_busy` if the queue overflows), stderr is logged only in truncated form. At startup `git --version` ≥ 2.45 is checked; otherwise the API does not start.
- **`GitInputValidator`** (GIT_ENGINE §5): branch/tag name, full OID, file path, ref + path parsing. That every accepted ref name is also valid for `git check-ref-format --branch` is tested with seeded random inputs.
- **`RepoStorage`**: UUID validation, `repositories/<h[-4:-2]>/<h[-2:]>/<uuid>.git`, `tmp/`, `trash/`, `home/`; it checks that the result of `path.resolve` stays under the root. Creation: in `tmp/`, `init --bare --template=` + the GIT_ENGINE §3.1 configs + (optionally) a README commit → `rename`.
- **`GitReader`**: ref list, ref resolution (`refs/heads/<name>` first, then `refs/tags/<name>`, full SHA), commit summary (`log -1 -z`), directory listing (`ls-tree -z --long`), blob size and content (`cat-file -s` / `cat-file blob`), README lookup.
- **Rule check:** a new rule is added to `scripts/check-forbidden-apis.mjs`: starting processes from `child_process` is allowed only in `apps/api/src/modules/git/git-runner.ts` and in test code.

Environment variables (`.env.example`): `GIT_STORAGE_ROOT` (required, absolute path), `GIT_BINARY` (`/usr/bin/git`), `GIT_READ_TIMEOUT_MS` (30000), `GIT_READ_CONCURRENCY` (8), `GIT_VIEW_MAX_BYTES` (1 MiB), `GIT_RAW_MAX_BYTES` (20 MiB), `GIT_COMMITTER_NAME` (`Tayyar`), `GIT_COMMITTER_EMAIL` (`noreply@tayyar.invalid`).

## 3. API surface (`/api/v1`, Phase 4 additions)

| Endpoint | Permission | Description |
|---|---|---|
| `GET /namespaces/creatable` | session | Namespaces where the caller can create repositories (own namespace + projects where they are `MAINTAINER`+) |
| `POST /repos/:namespace` | `repository.create` | `{ slug, description?, defaultBranch?, initReadme? }`; slug collision `409 slug_taken` |
| `GET /repos?namespace=` | session | Namespace filter on the Phase 3 list |
| `PATCH /repos/:ns/:repo` | `repository.settings` | `{ description }` |
| `POST /repos/:ns/:repo/archive`, `/unarchive` | `repository.archive` | `{ reason? }` |
| `POST /repos/:ns/:repo/transfer` | `repository.transfer` | `{ namespace, reason? }`; `repository.create` on the target (not required with an override) |
| `DELETE /repos/:ns/:repo` | `repository.delete` | `{ reason? }`; soft delete + `trash/` |
| `GET /repos/:ns/:repo/refs` | `repository.read` | Default branch, branches, tags |
| `GET /repos/:ns/:repo/tree?ref=&path=` | `repository.read` | Commit summary + directory entries (type, mode, size); at most 1000 entries per directory, beyond that `truncated: true` |
| `GET /repos/:ns/:repo/blob?ref=&path=` | `repository.read` | Text content (≤ `GIT_VIEW_MAX_BYTES`), binary/large marker |
| `GET /repos/:ns/:repo/readme?ref=&path=` | `repository.read` | README in the directory |
| `GET /repos/:ns/:repo/raw/<ref>/<yol>` | `repository.read` | Raw file ([ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020) headers); the ref is the longest matching branch prefix, then tag prefix; above `GIT_RAW_MAX_BYTES` `413`. Public address `/raw/<ns>/<repo>/<ref>/<yol>` (mapped by Next.js in development, by Nginx in production) |
| `GET /admin/repos/deleted` | `ADMIN` | Repositories in the trash and their permanent deletion dates |
| `POST /admin/repos/:id/restore` | `ADMIN` | `{ reason }`; `409` if the slug has been taken or the project has been deleted |
| `PATCH /projects/:slug` | `project.settings` | `{ name?, description? }` |
| `DELETE /projects/:slug` | `project.delete` | `{ reason? }`; `409 project_not_empty` if there is an active repository |

Read endpoints accept an `api:read` PAT; changing endpoints work only with a session. The administrator access audit (`admin.repository.accessed`) applies to all repository read endpoints through the Phase 3 guard.

Audit actions: `repository.created`, `repository.updated`, `repository.archived`, `repository.unarchived`, `repository.transferred`, `repository.deleted`, `repository.restored`, `repository.purged` (system), `project.updated`, `project.deleted`.

## 4. Web

- `/repos` (accessible repositories, filter, "New repository"), `/repos/new` (namespace selection, slug, description, default branch, README checkbox).
- `/<ns>/<repo>`, `/<ns>/<repo>/tree/<ref>/<yol>`, `/<ns>/<repo>/blob/<ref>/<yol>`: ref selector, directory listing, README (sanitized), text viewer (with line numbers, escaped), "download raw" for binary/large files, image preview, archive notice.
- `/<ns>/<repo>/settings`: description, collaborators, archive, transfer, deletion (confirmed by typing the repository name). Only the permitted sections are shown; the real check is in the API.
- A repository list, project settings and project deletion on the project page; `/admin/repos` (repositories in the trash, restore).

## 5. Work items

| ID | Work | Test |
|---|---|---|
| P4-01 | Recording the decisions in ADRs and docs, this plan, `PROJECT_STATUS.md` | Link check |
| P4-02 | `GitRunner`, `GitInputValidator`, `RepoStorage`, config, Git version check, forbidden-API rule | Unit + integration with real Git (allowlist, environment, timeout, output limit, injection, fuzz) |
| P4-03 | `GitReader` and initialization with a README (first commit) | Integration with real Git (fixture repositories: nested directories, binary, large, symlink, submodule, branch containing `/`, annotated tag, `.gitattributes` drivers) |
| P4-04 | Repository creation API, `NamespaceResolver`, `GET /namespaces/creatable` | e2e |
| P4-05 | Browsing API: refs, tree, blob, readme, raw | e2e (hidden repository `404`, administrator audit, injection set, raw headers) |
| P4-06 | Repository settings, archiving, ownership transfer | e2e |
| P4-07 | Deletion, `ADMIN` restore, trash and `tmp/` cleanup job | e2e (30 days with clock injection) |
| P4-08 | Project settings and deletion | e2e |
| P4-09 | Web: repository list, creation, code browser, README | Component tests (XSS payload set) |
| P4-10 | Web: repository settings, project settings, repositories in the trash | Component tests + browser smoke test |
| P4-11 | `git` in the `api` image, Git storage volume, Nginx `/raw/` mapping, Next.js `/raw` rewrite | Verification with `docker compose --profile full` |
| P4-12 | `PROJECT_STATUS.md`, README, Phase 4 test report | – |

No migration is expected: the Phase 3 tables cover Phase 4's needs (`tayyar_app` has `DELETE` privilege on `repositories`). New dependencies only in the web: `react-markdown`, `remark-gfm`, `rehype-sanitize` (README).

## 6. Completion criteria and test mapping

| # | Criterion | Expected |
|---|---|---|
| D1 | UUID path on disk | The created repository is at `repositories/<h[-4:-2]>/<h[-2:]>/<uuid>.git`, with the GIT_ENGINE §3.1 configs; no user input in the path; nothing is left behind in `tmp/` |
| D2 | Creation permission | Own namespace and a project where the user is `MAINTAINER`+: `201`; `DEVELOPER` `403`; a project the user is not a member of and another user's namespace `404`; PAT `401`; slug collision `409` and no leftover directory on disk |
| D3 | Initialization with a README | The first commit contains the README; author is the user, committer is the platform; `is_empty=false` |
| D4 | Hidden repository | A user who has not been added sees the repository as `404` in the list and on all endpoints (metadata, refs, tree, blob, readme, raw) |
| D5 | Administrator | `ADMIN`/`AUDITOR` see the content of all repositories; access is audited once per credential + repository + day |
| D6 | Git input security | The injection set (ref/path starting with `-`, `--output=`, `$(...)`, `;`, NUL, `..`, absolute path, overly long) returns `400` with no side effect; a subcommand outside the allowlist does not run; the environment is clean; timeout and output limit terminate the process |
| D7 | XSS | The README payload set produces no executable content; the file viewer shows HTML as text; raw responses come with the ADR-020 headers (HTML/SVG/JS `text/plain`, binary `attachment`, PNG/JPEG/GIF/WebP inline image) |
| D8 | Browser | Nested directories, text, binary, large file, symlink, submodule, empty repository, branch/tag/SHA refs and branch names containing `/` are shown correctly |
| D9 | Archive | `OWNER` and `ADMIN` with a reason archive/unarchive; `MAINTAINER` `403`; an archived repository is readable, no write permissions |
| D10 | Transfer | `OWNER` moves only to a target where it can create, `ADMIN` anywhere with a reason; slug collision on the target `409`; the disk path does not change; the old address `404`, the new address `200`; the new owner's collaborator row is deleted |
| D11 | Deletion and restore | A deleted repository is `404` for everyone, the directory is in `trash/`, the slug can be reused; only `ADMIN` restores, with a reason (`409` on collision); after 30 days the directory and the row are permanently deleted, the audit remains |
| D12 | Project settings and deletion | Only `OWNER` (for deletion also `ADMIN` with a reason); `409` while there is an active repository; a deleted project is `404` |
| D13 | Audit | Every lifecycle action is written to the audit log in the same transaction |
| D14 | Single decision point and existing tests | All new routes carry `@RequirePermission` or an explicit marker (route coverage test); Phase 1–3 tests pass; CI green |
