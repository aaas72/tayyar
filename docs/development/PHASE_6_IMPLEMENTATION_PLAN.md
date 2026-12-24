# Phase 6: Interface Design and Pull Request Implementation Plan

> **Status:** Approved, in progress · **Date:** 2026-12-06 · **Approval:** product owner (Phase 5 approval: "we should slowly move on to the interface designs too")
> Related: [ADR-041](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-041) · [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) · [ADR-021](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-021) · [DATABASE_DESIGN §2.3–2.4, §3](../architecture/DATABASE_DESIGN.md) · [GIT_ENGINE_DESIGN §7, §9](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §4.2](../architecture/SECURITY_ARCHITECTURE.md) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#phase-6-pull-request) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Phase 6 has two parts. First a shared interface design system is built and the existing screens are moved to it. Then the pull request flow (creation, review request, conversation, merge) and in-app notifications are written on top of this design. Line comments, approve / request changes and branch protection are in Phase 7.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Dependency-free, token-based design system; our own icon set; light/dark theme following the system preference | ADR-041 §1–4 |
| 2 | Information architecture similar to GitHub (top bar, repository header and tabs, boxed lists), with its own visual identity | ADR-041 §5 |
| 3 | WCAG 2.2 AA contrast, keyboard, `:focus-visible`; CSP unchanged, no inline style | ADR-041 §7–8 |
| 4 | Branch → branch PRs within the same repository; drafts; a single open PR per (source, target) | ADR-042 §1–2 |
| 5 | `refs/pull/N/head`; ref updates in a single service (push, branch API, merge) | ADR-042 §3–4 |
| 6 | Mergeability computed on the fly with `merge-tree`; merge commit and squash; CAS for head and target | ADR-042 §6–7 |
| 7 | A PR that reaches the target through a direct push becomes "merged" | ADR-042 §4 |
| 8 | Permissions from the SECURITY §4.2 matrix; no writes on an archived repository | ADR-042 §8 |
| 9 | Reviewers are DEVELOPER and above, at most 10; conversation comments are Markdown | ADR-042 §9–10 |
| 10 | Notifications in the business transaction; access check on read; 180-day retention | ADR-042 §11 |

## 2. Flows

**PR creation:** The compare screen (`/compare/<hedef>...<kaynak>`) shows a "Create pull request" button. The API resolves the source and target, checks that there are commits ahead and that there is no open PR for the same pair, locks the repository row, increments the number, writes the PR, the `opened` event, the reviewers and the notifications, creates `refs/pull/N/head` with CAS, audit `pull_request.created`.

**Update by push:** post-receive → `RefUpdates.applied(repo, updates, actor)` → for open PRs whose source branch changed: `head_sha`, `base_sha`, `refs/pull/N/head` and a `pushed` event; PRs whose head is contained by a direct push to the target become `MERGED`; an event for a deleted source/target.

**Merge:** The merge box on the PR detail page: method selection, editable commit message, displayed head SHA. The API takes an advisory lock, runs the checks, `merge-tree` → `commit-tree` → `update-ref` (CAS), then in a single transaction PR state, event, notification, audit and `RefUpdates` (for the other PRs).

## 3. API surface

| Endpoint | Authorization | Description |
|---|---|---|
| `GET /api/v1/repos/:ns/:repo/pulls?state=open\|closed\|all&page=` | `repository.read` | List (pages of 25, newest first) and open/closed counts; the same `page` pagination as the other lists |
| `POST /api/v1/repos/:ns/:repo/pulls` | `pull_request.create` | `{title, body, source, target, draft}`; reviewers after creation via `PUT …/reviewers`. Errors: `409 pull_request_exists`, `422 source_not_found` / `target_not_found` / `no_new_commits` / `no_common_history` |
| `GET /api/v1/repos/:ns/:repo/pulls/:number` | `repository.read` | Detail, mergeability, what the user can do |
| `PATCH /api/v1/repos/:ns/:repo/pulls/:number` | author (if they still hold `pull_request.create`) or `repository.settings` | Title, description, draft/ready; the audit writes only the names of the changed fields |
| `POST …/pulls/:number/close`, `…/reopen` | author (if they still hold `pull_request.create`) or `pull_request.merge` | Close; reopen (both branches exist, the source is still ahead, no open PR for the same pair; the head is moved to the source branch) |
| `POST …/pulls/:number/merge` | `pull_request.merge` | `{method: merge\|squash, expectedHeadOid, message?}` (`message` is the full commit message, the first line is the title; if empty, the ADR-042 §7 default). Errors: `409 head_changed`, `target_changed`, `merge_conflict` (+ `conflicts`), `pull_request_draft`, `pull_request_not_open`, `pull_request_merged`; `403` archived; `503` write freeze. `mergeability` in the detail response (`mergeable` / `conflict` / `blocked` + reason). After a merge, the source branch is deleted and restored with the existing branch API (`DELETE …/branches/<ad>?expectedOid=<head>`); `branch_deleted` / `branch_restored` is written to the PR timeline |
| `GET …/pulls/:number/commits`, `…/files` | `repository.read` | Commit list, diff (from the merge base) |
| `GET …/pulls/:number/timeline` | `repository.read` | Events and comments, in chronological order |
| `PUT …/pulls/:number/reviewers` | `pull_request.create` | `{usernames}`: the complete reviewer list. Errors: `422 reviewer_not_found` / `reviewer_not_allowed` (+ `usernames`), `reviewer_is_author`; `409 pull_request_not_open` |
| `POST …/pulls/:number/comments`; `PATCH`, `DELETE …/comments/:id` | `comment.create`; editing only by the author, deletion by the author or `repository.settings` | Conversation comments (`{body}`); editing/deleting a deleted comment `409 comment_deleted` |
| `GET /api/v1/notifications?filter=unread\|all&page=`, `GET /api/v1/notifications/count` | session (no PAT) | Notifications (pages of 25), unread count; only repositories that can still be read |
| `POST /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all` | session | Mark as read |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P6-01 | ADR-041, ADR-042, plan, DATABASE_DESIGN and roadmap update | – |
| P6-02 | Design tokens, icon set, base components, top bar (user menu, "+" menu), layouts | Component tests (accessible name, keyboard, menu), contrast check (token pairs) |
| P6-03 | Moving the existing screens: sign-in/MFA, repositories, projects, repository pages, settings, administration | Existing web tests pass; smoke test screenshots (light/dark) |
| P6-04 | Migration: `pull_requests`, `pull_request_reviewers`, `pr_comments`, `pull_request_events`, `notifications` | `db:drift`, CHECK and unique tests |
| P6-05 | PR core: create, list, detail, edit, close, reopen, `refs/pull/N/head`, commits, files | e2e: permissions (REPORTER, DEVELOPER, stranger `404`), second open PR for the same pair `409`, no commits ahead `422`, archived `403` |
| P6-06 | `RefUpdates`: update by push, force push event, merge detection by direct push, branch deletion | e2e: PR head and events after a real `git push` |
| P6-07 | Mergeability and merge (merge commit, squash), CAS | e2e: conflicting file list, `head_changed`, concurrent merge and push (`target_changed`), merge commit parents, squash single parent, audit |
| P6-08 | Reviewers, comments, timeline, notifications API, cleanup job | e2e: notification recipients, no notification to oneself, not shown to a user who lost access, comment edit/delete permissions |
| P6-09 | Web: PR list, new PR (from compare), PR detail (Conversation / Commits / Files changed), merge box, reviewer sidebar, notification bell and page | Component tests; XSS (title, comment, commit message) |
| P6-10 | Browser smoke test, Docker stack, test report, docs | Smoke test: open PR → comment → reviewer notification → merge → delete branch |

## 5. Completion criteria

| # | Criterion | Expected |
|---|---|---|
| F1 | Design system | All screens use the shared components and tokens; token pairs meet AA contrast in the light and dark theme; menus work with the keyboard; 0 CSP violations |
| F2 | PR creation | The number sequence does not collide under concurrent creation; a second open PR for the same pair `409`; `refs/pull/N/head` at the right commit |
| F3 | Update by push | A push to the source branch updates the PR head and its ref, a force push is flagged; a PR contained by a direct push to the target becomes `MERGED` |
| F4 | Merge | Merge commit (2 parents) and squash (1 parent) with the correct tree; author is the person merging, committer is the platform; audit and `pushed_at` the same as for a push |
| F5 | Concurrency (roadmap exit criterion) | Push to the target during a merge → `409 target_changed`, the ref does not change; if the head changed `409 head_changed`; of two concurrent merges only one succeeds |
| F6 | Conflict | `409 merge_conflict` and the list of conflicting files; `conflict` state in the detail |
| F7 | Permissions | REPORTER cannot open/merge PRs but can comment; stranger `404`; archived repository `403`; a DEVELOPER who is not the author cannot change the title |
| F8 | Notifications | Review request, comment and merge go to the right recipients; none to the person performing the action; a user who lost access does not see them; mark as read |
| F9 | Web | PR list, creation, detail tabs, merge box, notifications; user content only as text or sanitized Markdown |
| F10 | Existing tests | Phase 1–5 tests pass; new routes in the route coverage test; CI green |
