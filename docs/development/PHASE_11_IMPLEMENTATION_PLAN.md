# Phase 11: Issue Tracking Implementation Plan

> **Status:** In progress · **Date:** 2026-12-08 · **Approval:** the product owner chose the direction (question after Phase 10: "Issue tracking") and approved the plan with the ADR ("approved, I think the issues part is very important")
> Related: [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058) · [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) (PR patterns) · [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) (email) · [ADR-055](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-055) (interface) · [SECURITY §4.2](../architecture/SECURITY_ARCHITECTURE.md)

Phase 11 adds an issue list like GitHub's to every repository: bugs and requests are opened, labeled, assigned to someone, discussed, and close automatically when a PR is merged. The number, conversation, timeline, notification and email infrastructure of pull requests is reused. No new service or dependency.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Scope: issue, comment, label, assignee, close reason, timeline, notification, filtered list, closing from a PR. No milestones, templates, boards, transfer, reactions or deletion | ADR-058 §1 |
| 2 | Numbers shared with PRs (`#12` points to one thing); counter `next_number` | §2 |
| 3 | `issue.create` REPORTER, `issue.triage` DEVELOPER, label definitions MAINTAINER; the author edits and closes their own issue | §3 |
| 4 | Labels at repository level; suggested label set with one click | §4 |
| 5 | Assignee: an active user who can read the repository, at most 10 | §5 |
| 6 | When a PR containing `closes/fixes/resolves/kapatır #N` is merged into the default branch, the issue closes; `#N` turns into a link | §6 |
| 7 | Timeline `issue_events`; audit only for creation/closing/editing/comment deletion/label definition | §7–8 |
| 8 | Notifications: assigned, comment, closed, reopened; email follows the preference | §9 |
| 9 | The interface term and layout are asked with visual mockups. **Choice (2026-12-08):** the term "Issues" (Turkish UI: "Issue'lar"); the issue page has the conversation on the left and a properties panel on the right (assignees, labels, linked PRs). For the list, a single list with a filter bar on top was chosen first; the same day the product owner switched to the **split view (like an inbox)** option: a narrow list on the left, the selected issue on the right (properties in a strip above the conversation); on a narrow screen the list and the issue are shown one after the other, and the issue also opens on its own page | §12 |

## 2. Data model (new migration `phase11_issues`)

| Table | Columns (summary) | Constraints |
|---|---|---|
| `issues` | `id`, `repository_id`, `number`, `title`, `body`, `author_id`, `state` (`OPEN`/`CLOSED`), `close_reason` (`COMPLETED`/`NOT_PLANNED`), `closed_by_id`, `closed_at`, `comment_count`, `created_at`, `updated_at` | `(repository_id, number)` unique; title 1–256, body ≤ 65 536; if closed, reason and time are set, if open, empty |
| `issue_comments` | `id`, `issue_id`, `author_id`, `body`, `edited_at`, `deleted_at`, `created_at` | body ≤ 65 536; content is emptied on deletion |
| `issue_events` | `id`, `issue_id`, `actor_id`, `type`, `payload` (jsonb: label name, old/new title, PR number), `created_at` | `type` fixed list |
| `labels` | `id`, `repository_id`, `name`, `color`, `description`, `created_at` | `(repository_id, lower(name))` unique; color `^#[0-9a-f]{6}$` |
| `issue_labels` | `issue_id`, `label_id` | PK both; reverse index |
| `issue_assignees` | `issue_id`, `user_id`, `created_at` | PK both; reverse index |
| `pull_request_issue_links` | `pull_request_id`, `issue_id` | PK both; rewritten whenever the PR description is saved |
| `notifications` | + `issue_id` (nullable FK, cascade) | 4 issue types added to the type list |
| `repositories` | `next_pr_number` → `next_number` | – |

`tayyar_app` privileges as on the existing tables (`SELECT/INSERT/UPDATE/DELETE` only where needed; `issue_events` only `INSERT/SELECT`). Deletion policy: when a repository is deleted, everything cascades; user `Restrict` (users are not deleted, they are suspended).

## 3. API (summary)

| Endpoint | Permission |
|---|---|
| `GET …/issues?state=&labels=&assignee=&author=&q=&sort=&page=` | `repository.read` |
| `POST …/issues` | `issue.create` |
| `GET …/issues/:number` (if it is a PR, `{ redirect: "pull" }`) | `repository.read` |
| `PATCH …/issues/:number` (title, description) | author or `issue.triage` |
| `POST …/issues/:number/close` `{reason}`, `…/reopen` | author or `issue.triage` |
| `PUT …/issues/:number/labels`, `PUT …/issues/:number/assignees` | `issue.triage` |
| `GET/POST …/issues/:number/comments`, `PATCH/DELETE …/comments/:id` | `repository.read` / `comment.create` / author / `repository.settings` |
| `GET/POST/PATCH/DELETE …/labels`, `POST …/labels/suggested` | read `repository.read`, write `repository.settings` |
| `GET /api/v1/user/issues?filter=assigned\|created` | session (only repositories the user can access) |

Schemas are in `@tayyar/shared` (zod), route coverage tests are extended.

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P11-01 | ADR-058, plan, roadmap (Phase 11), SYSTEM_ARCHITECTURE scope, DATABASE_DESIGN, SECURITY §4.2 | – |
| P11-02 | Migration and schema; counter rename; `tayyar_app` privileges | e2e schema: constraints, uniqueness, shared counter (issue and PR get numbers in sequence in the same transaction), privileges |
| P11-03 | Permissions (`issue.create`, `issue.triage`), matrix test | Unit: role × permission matrix; no writes in an archived repository |
| P11-04 | Issue core: create, list (filters, counts, sorting), detail, edit, close (reason)/reopen, redirect to a PR number | e2e: permissions for every role, `404` hiding, filter combinations, pagination, shared number |
| P11-05 | Comments and timeline | e2e: comment, edit, soft delete, permission to delete someone else's comment, event order |
| P11-06 | Labels (definition CRUD, suggested set) and labels/assignees on an issue | e2e: uniqueness (case-insensitive), at most 20/10, the assignee's access, a deleted label is removed from issues |
| P11-07 | Closing from a PR and `#N` links | Unit: keyword parsing (`closes #1, fixes #2`, those inside code blocks do not count); e2e: closing on a web merge and on a merge via direct push, no closing on a merge outside the default branch, `#N` in another repository is ignored |
| P11-08 | Notifications and email | e2e: recipients, none to the person who performed the action, none to a suspended user/user without access, no comment text in the email |
| P11-09 | Audit and rate limit | e2e: audit records and no body in metadata; limit of 30 per minute |
| P11-10 | Interface: mockups → product owner's choice; repository tab, list, new issue, detail, side panel, label settings, "Assigned to me" on the dashboard | Component tests; accessibility (keyboard, contrast); CSP |
| P11-11 | Issue flow in the smoke test; sample issues in the demo data | Browser smoke test (development and staging HTTPS), 0 CSP violations |
| P11-12 | Test report, PROJECT_STATUS, README | – |

## 5. Completion criteria

| # | Criterion |
|---|---|
| K1 | REPORTER opens issues and comments; DEVELOPER labels, assigns, closes; MAINTAINER manages label definitions; `404` on every endpoint for anyone who cannot see the repository; writes in an archived repository `403` |
| K2 | Issue and PR numbers are unique and sequential within a repository; no collision on concurrent creation |
| K3 | List filters (state, label, assignee, author, text) and counts are correct; page size 25 |
| K4 | When a PR containing `closes #N` is merged into the default branch, the issue is closed as "completed" (web merge and direct push); it does not close in other cases |
| K5 | The timeline shows all changes in the correct order |
| K6 | Notifications go to the right recipients; email follows the preference and does not leak content |
| K7 | Audit records are written and contain no body; audit chain intact |
| K8 | The interface matches the mockup the product owner chose; component tests; 0 CSP violations in the smoke test |
| K9 | Phase 1–10 tests pass; CI green; on staging the stack starts with the new migration, backup/restore carries the issues |

## 6. Risks

| Risk | Mitigation |
|---|---|
| The counter rename breaks PR creation | Migration and PR service in the same commit; existing PR e2e tests and the shared counter test |
| List queries become slow in large repositories | Indexes (§2), page size 25, at least 2 characters for `ILIKE`; `pg_trgm` later if needed (with an ADR) |
| Wrong closing via `closes #N` | Same repository only, default branch only, merge only; text in code blocks does not count; the closing shows the PR in the timeline and can be reopened |
