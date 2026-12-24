# Phase 3 Test Report: Authorization

> **Date:** 2026-12-03 · **Scope:** P3-01 – P3-12 ([plan](PHASE_3_IMPLEMENTATION_PLAN.md), [ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)) · **Status:** Awaiting product owner approval. Phase 4 not started.

## 1. Summary

The entire Phase 3 scope was implemented and tested:
- Project, repository (metadata only), project membership and repository collaborator tables
- The role × permission matrix kept in code and the pure `AccessPolicy`
- `PermissionGuard` as the single decision point (`404` for a hidden resource, `403` for a visible but unauthorized resource)
- Administrator visibility and access audit
- Project creation and listing
- Member and collaborator management (including last active `OWNER` protection)
- Accessible repository list
- User search
- Minimal project screens
- `admin_access_marks` cleanup

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 4 | ✅ 4/4 |
| `packages/shared` | 27 | ✅ 27/27 |
| `apps/api` unit (Phase 3: +109) | 176 | ✅ 176/176 |
| `apps/api` e2e (real PostgreSQL 18, with the `tayyar_app` role; Phase 3: +57) | 181 | ✅ 181/181 |
| `apps/web` (Phase 3: +11) | 66 | ✅ 66/66 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 14 steps | ✅ (see §4) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (B1–B13) and tests

Unit tests are under `apps/api/src/modules/rbac/`, e2e tests under `apps/api/test/`. `access` = `access.e2e-spec.ts`.

| # | Criterion | Tests | Result |
|---|---|---|---|
| B1 | Role × permission matrix | `rbac.spec.ts` › *permission matrix (B1)*: the SECURITY §4.2 table is written out cell by cell in the test. Each of the 18 permissions × 4 roles = 72 cells is compared with both `roleHas` and the full `resolveAccess`. That the permission list is identical to the document is tested separately. | ✅ |
| B2 | Effective role | `rbac.spec.ts` › *effective role (B2)*: personal owner = `OWNER`, the highest of project and collaborator role is taken, a project role does not leak into a personal repository. `access` › *a collaborator role never lowers a project role* | ✅ |
| B3 | Hidden resource | `access` › *a stranger gets 404 on every project route…* (5 routes; the response is the same as for a non-existent project), *a stranger gets 404 for a personal repository and its collaborators*, *malformed paths are simply not found*; not visible in lists | ✅ |
| B4 | IDOR | `access` › *IDOR: a MAINTAINER of one project cannot reach another…* (member of another project `404 not_a_member`), *self-escalation* (adding oneself with an override `403`); unit: *nobody adds themselves* | ✅ |
| B5 | Add/remove | `access` › *an added member gets access at once and loses it at once when removed* (project + project repository + lists), *soft-deleted projects and repositories disappear* | ✅ |
| B6 | Administrator | `access` › *ADMIN and AUDITOR read every project and repository; access is audited once per day*: a single record per credential + repository + day; a new day and a new session create a new record; the owner's own access is not recorded. *AUDITOR never manages (403); ADMIN needs a reason (400)…*: `reason_required`, short reason `400`, `adminOverride=true` and the reason in metadata, unnecessary reason `400 reason_not_applicable`. *an ADMIN has no push or settings permission…*. Unit: *ADMIN and AUDITOR read everything*, *only ADMIN may manage without membership, and only with a reason* | ✅ |
| B7 | Project creation | `access` › *ADMIN and PROJECT_MANAGER create a project…* (namespace, first `OWNER`, audit in the same transaction), *USER and AUDITOR cannot create projects (403)*, *another active user may be named as the first OWNER*, *refuses unknown or inactive owners and leaves nothing behind*, *slugs share the URL space with usernames and reserved names* (`409 slug_taken`, 7 invalid slugs `400`) | ✅ |
| B8 | Membership rules | `access` › *MAINTAINER manages only DEVELOPER and REPORTER*, *DEVELOPER and REPORTER manage nobody (403) but may leave*, *OWNER grants OWNER; the last active OWNER cannot be removed or demoted* (a suspended second `OWNER` does not count), *two OWNERs removing each other at the same time leave exactly one* (5 rounds, concurrent), *only active users are added…*; unit: *membership change rules (B8)* | ✅ |
| B9 | Collaborator rules | `access` › *the owner of a personal repository manages its collaborators* (add, role, leaving oneself, audit), *the owner cannot be a collaborator; OWNER is not a collaborator role*, *an archived repository is readable but refuses write permissions* | ✅ |
| B10 | Single decision point | `route-coverage.spec.ts`: each of the 13 routes in `ProjectsController` and `RepositoriesController` carries `@RequirePermission` or an explicit `@NoResourcePermission`, never both. `membership.service.spec.ts`: even when called without the guard, the service returns `403`/`404` without touching the database | ✅ |
| B11 | Audit | `access`: `project.created`, `member.added`, `member.role_changed`, `member.removed`, `collaborator.added`, `collaborator.role_changed`, `collaborator.removed`, `admin.repository.accessed`; each is written inside the business transaction with `AuditService.record(tx, …)` (`namespace_id`, `repository_id` filled) | ✅ |
| B12 | PAT | `access` › *read routes accept api:read; membership changes refuse any PAT*: even a PAT with `api:write` scope gets `401 pat_not_allowed` on membership and project creation endpoints, 7 read endpoints return `200` | ✅ |
| B13 | Existing tests | All Phase 1–2 tests pass (table above); CI green (§5) | ✅ |

In addition:
- `schema-phase3.e2e-spec.ts` (31 tests): exercises the CHECK, FK and uniqueness rules directly in the database.
- `scheduler.e2e-spec.ts` › *deletes admin access marks older than 2 days*.
- `access` › *user directory (P3-10)*: only active users are returned, no email is returned, an empty query is `400`, a request without a session is `401`.

## 3. Mutation checks

To see that the tests really protect the code, I broke the code on purpose and ran the tests. Every change was reverted.

| Breakage | Catching test |
|---|---|
| Lowest role for `member.manage` set to `DEVELOPER` | B1 matrix |
| Write block on archived repositories removed | *archived repositories* |
| `repository.push` added to the `ADMIN` override set | B6 unit |
| `OWNER` row lock (`FOR UPDATE`) removed from member removal | *two OWNERs removing each other at the same time* |
| Suspended user also counted in the last `OWNER` count | *the last active OWNER cannot be removed* |
| Inactive user can be added | *only active users are added* |
| `reason_not_applicable` check removed | B6 e2e |
| Deduplication removed from the administrator access audit | B6 e2e (4+ records instead of 3) |
| Membership filter removed from the project list | B3 |
| Visibility filter removed from the repository list | B3 |
| Self-escalation with an override allowed | B4 |
| Second authorization check in the service removed | `membership.service.spec.ts` (e2e cannot see this, because the guard stops it first) |

One breakage was not caught, and this is expected: removing the `deletedAt` check in the resolver failed no test. This check cannot be reached anyway: the `repositories_active_slug` CHECK rule forces the `active_slug` field to be `NULL` on a deleted repository, and a lookup by active slug never finds the deleted repository. The check still stays in the code as a second line of defense.

## 4. Browser smoke test (P3-11)

I ran the test on `next start` (production build), the local API and headless Chrome, under the real CSP:

```bash
node apps/web/scripts/ui-smoke.mjs http://127.0.0.1:3000 <admin> <parola>
```

All 14 steps passed. The Phase 3 steps are:
- `ADMIN` creates a project via `/projects/new` and goes to the project page as `OWNER`.
- Adds the new user as `DEVELOPER`; the member row appears.
- The new user sees the project with their own role on the `/projects` page and does not see the "New project" link.
- The same user does not see the add and remove member controls on the project page.
- A non-existent project shows the neutral "not found, or you do not have access" message.

No CSP violation and no unexpected console error occurred (0). The temporary `ADMIN` account created for the test was suspended after the test and its sessions were closed.

## 5. CI

The GitHub Actions `CI` workflow ran on every commit of this phase: lint, unit, e2e (with a PostgreSQL service), build, gitleaks.
- The P3-03 and P3-04…P3-10 commits are green.
- The P3-02 run was cancelled by the next push (`cancelled`), not because of an error. The same code passed in later runs.
- The last code commit of Phase 3, `1014ea1` (P3-11), is green in CI: lint, unit, e2e, build and gitleaks passed.

## 6. Known limitations and items left for later phases

- **Repositories are metadata only:** The repository creation API and screen, repositories on disk, the file browser, ownership transfer, archiving, deletion and project settings are in Phase 4 ([ADR-038 §1](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)). Phase 3 tests create repositories as database fixtures.
- **Collaborator screen:** The API is ready and tested. The web screen will come in Phase 4 together with the repository pages (ADR-038 §7).
- **`pull_request.merge` and `branch.protected.push`:** The base roles in the matrix are implemented. Narrowing these permissions with protected branch rules is in Phase 5/7.
- **`ADMIN` who is a member:** An `ADMIN` who is, for example, `MAINTAINER` in a project acts with that role in the project. The override can only be used on a resource where they are not a member at all. For an action their role does not allow (for example granting `OWNER`), they must first leave the membership. This is consistent with the "override is the exception" principle in ADR-026.
- **Administrator access audit:** A record is written only on repository access (SECURITY §4.1). The project page and lists are not recorded. Opening a repository creates one record for `ADMIN`/`AUDITOR` per day and credential.
- **User search:** Every signed-in user can search the usernames and display names of active users (at most 20 results). Email, role and status are not returned (plan P3-10).
- **Formatting:** `prettier` is installed in `apps/api` but not enforced in CI, and the existing files are not formatted. Phase 3 did not change this.
