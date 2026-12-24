# Phase 3: Authorization Implementation Plan

> **Status:** Approved, in progress · **Date:** 2026-12-03 · **Approval:** product owner (Phase 2 approval and Phase 3 decisions 1–4)
> Related: [SECURITY_ARCHITECTURE §4](../architecture/SECURITY_ARCHITECTURE.md#4-authorization-rbac) · [DATABASE_DESIGN §2.2, §6b](../architecture/DATABASE_DESIGN.md#6b-phase-3-migration-design) · [SYSTEM_ARCHITECTURE §5](../architecture/SYSTEM_ARCHITECTURE.md#5-backend-module-architecture) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#phase-3-authorization) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Phase 3 delivers project and repository roles, the permission matrix, a single point of authorization decisions (`AccessPolicy`), administrators seeing all repositories (with this written to the audit log), and membership management. Creating and browsing repositories on disk is in Phase 4.

## 1. Final decisions (product owner, 2026-12-03)

| # | Decision | Record |
|---|---|---|
| 1 | Scope: tables (`projects`, `repositories` metadata, memberships) + authorization + membership APIs; repositories on disk in Phase 4 | [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038) |
| 2 | The first `OWNER` is the creator; `ADMIN`/`PROJECT_MANAGER` can choose another active user | ADR-038 |
| 3 | Multiple `OWNER`s; the last active `OWNER` is protected; `MAINTAINER` manages only roles lower than its own | ADR-038 |
| 4 | Minimal project screens in Phase 3 (list, create, members) | ADR-038 |
| – | Roles and permissions are fixed in code (previously Proposed, accepted with Phase 3) | [ADR-016](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-016) |

## 2. Authorization model (implementation)

- **Permissions** are defined in code with the names from the SECURITY §4.2 matrix, plus `project.read` (every project role). The matrix lives in the API (`RbacModule`), not in `@tayyar/shared`; the web only displays the `permissions` list returned by the API.
- **Effective role** = max(personal namespace ownership → `OWNER`, project role, collaborator role). If there is none, there is no access.
- **System roles:** `ADMIN` and `AUDITOR` have read permissions (`project.read`, `repository.read`) on every project and repository. On a resource where `ADMIN` is not a member, it uses only the management permissions (`member.manage`, in Phase 4 transfer/archive/delete) **with a reason**; it has no push, merge or settings permissions. `AUDITOR` cannot manage.
- **Archived repository:** reading and membership management are allowed, write permissions (`repository.push` etc.) are denied.
- **Hidden resource → `404`, visible but unauthorized → `403`.** If a user cannot see a repository/project, its existence is not leaked either.
- **Single decision point:** `AccessPolicy.can(actor, permission, ctx)` is a pure function. `PermissionGuard` (`@RequirePermission`) calls it at controller level, and services call the same function a second time (defense in depth). `RbacModule` does not read the `repositories` table; the `ResourceContext` is produced by `RepositoryResolver` / `ProjectResolver` (SYSTEM §5.3/5).
- **Administrator access audit:** an administrator's access to a repository where they are not a member is written as `admin.repository.accessed` once per session (or PAT) + repository + day (`admin_access_marks`). Management actions with a reason are written as `admin.override`, with `adminOverride = true`.
- **PAT:** Read endpoints accept an `api:read` PAT. Endpoints that change memberships work only with a session in Phase 3.

## 3. API surface (`/api/v1`)

| Endpoint | Permission | Description |
|---|---|---|
| `GET /projects` | session | Projects the caller is a member of; all for `ADMIN`/`AUDITOR` |
| `POST /projects` | `ADMIN`, `PROJECT_MANAGER` | `{ slug, name, description?, ownerUsername? }` (the first `OWNER` is chosen by username; the search screen returns usernames) → project + namespace + first `OWNER` |
| `GET /projects/:slug` | `project.read` | Project + the caller's role and permissions |
| `GET /projects/:slug/members` | `project.read` | Members (username, display name, role, status) |
| `POST /projects/:slug/members` | `member.manage` | `{ username, role, reason? }` |
| `POST /projects/:slug/members/:userId/role` | `member.manage` | `{ role, reason? }`; last `OWNER` protection |
| `DELETE /projects/:slug/members/:userId` | `member.manage` or self | `{ reason? }`; last `OWNER` protection |
| `GET /repos` | session | Accessible repositories (owner, collaborator, project member; all for `ADMIN`/`AUDITOR`) |
| `GET /repos/:namespace/:repo` | `repository.read` | Metadata + the caller's role and permissions; administrator access audit |
| `GET /repos/:namespace/:repo/collaborators` | `repository.read` | Collaborator list |
| `POST /repos/:namespace/:repo/collaborators` | `member.manage` | `{ username, role, reason? }`; the owner cannot be a collaborator |
| `POST /repos/:namespace/:repo/collaborators/:userId/role` | `member.manage` | `{ role, reason? }` |
| `DELETE /repos/:namespace/:repo/collaborators/:userId` | `member.manage` or self | `{ reason? }` |
| `GET /users?q=` | session | Active user search for adding members (username and display name only) |

`reason` is required only for a management action by `ADMIN` on a resource where it is not a member. Sending it in any other case is a `400` (so no false impression of an override is given).

Audit actions (SECURITY §8): `project.created`, `member.added`, `member.role_changed`, `member.removed`, `collaborator.added`, `collaborator.role_changed`, `collaborator.removed`, `admin.repository.accessed`, `admin.override`.

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P3-01 | Recording the decisions in ADRs and docs, this plan, `PROJECT_STATUS.md` | Link check |
| P3-02 | Prisma schema + `phase3_authorization` migration (DATABASE §6b), drift check | e2e: CHECKs, `active_slug` uniqueness, namespace XOR, `tayyar_app` privileges |
| P3-03 | Permissions, role ordering, matrix, `AccessPolicy` (pure) | Unit: every role × every permission, effective role, system roles, archive |
| P3-04 | `MembershipService`, `ProjectResolver`, `RepositoryResolver`, `PermissionGuard`, `@RequirePermission`, 404/403 distinction | Unit + e2e; a test that checks the permission marker exists on all `projects`/`repos` routes |
| P3-05 | Administrator visibility: `admin_access_marks`, `admin.repository.accessed`, `admin.override` with a reason | e2e |
| P3-06 | Project creation, listing, reading | e2e |
| P3-07 | Project members API (add, role, remove, last `OWNER`, concurrency) | e2e |
| P3-08 | Repository metadata reading and accessible repository list (fixture repositories) | e2e |
| P3-09 | Repository collaborator API | e2e |
| P3-10 | User search (`GET /users`) | e2e |
| P3-11 | Web: project list, project creation, project members | Component tests + browser smoke test |
| P3-12 | `admin_access_marks` in the cleanup job, `PROJECT_STATUS.md`, Phase 3 test report | – |

No new dependency is expected.

## 5. Completion criteria and test mapping

| # | Criterion | Expected |
|---|---|---|
| B1 | Role × permission matrix | Every role × every permission is compared in a unit test against an expected table copied from SECURITY §4.2 |
| B2 | Effective role | The highest of ownership / project / collaborator role; no access if there is none; a collaborator role does not lower the project role |
| B3 | Hidden resource | A non-member cannot see another user's personal repository or a project they are not a member of in lists, and gets `404` at the URL (including the members and collaborator endpoints) |
| B4 | IDOR | An action with a member ID from another project/repository is `404`; the `MAINTAINER` of P1 cannot manage P2; a mismatch between path and ID is rejected; users cannot add themselves |
| B5 | Add/remove | An added user gets access immediately, a removed user loses access immediately |
| B6 | Administrator | `ADMIN` and `AUDITOR` read all projects and repositories; access is audited once per day/session/repository; `AUDITOR` cannot manage (`403`); `ADMIN` cannot manage without a reason (`400`), manages with a reason (`admin.override`); `ADMIN` has no push/settings permission |
| B7 | Project creation | Only `ADMIN`/`PROJECT_MANAGER`; `409`/`400` if the slug collides with a username/project/reserved name; namespace in the same transaction; the first `OWNER` is the creator or the chosen active user |
| B8 | Membership rules | `MAINTAINER` grants and manages only `DEVELOPER`/`REPORTER`; `OWNER` can grant `OWNER`; the last active `OWNER` cannot be removed/demoted (including concurrent requests); only active users are added |
| B9 | Collaborator rules | On a personal repository the owner manages; the owner cannot be a collaborator; roles at most `MAINTAINER` |
| B10 | Single decision point | Every route in the `projects`/`repos` controllers carries `@RequirePermission` or an explicit marker (test); services call the same `AccessPolicy` |
| B11 | Audit | Every membership change and project creation is written to the audit log in the same transaction |
| B12 | PAT | Read endpoints work with `api:read`, endpoints that change memberships reject PATs |
| B13 | Existing tests | All Phase 1–2 tests pass, CI green |
