# Phase 6 Test Report: Interface Design and Pull Request

> **Date:** 2026-12-06 · **Scope:** P6-01 – P6-10 ([plan](PHASE_6_IMPLEMENTATION_PLAN.md), [ADR-041](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-041), [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042), [ADR-021](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-021)) · **Status:** Awaiting product owner approval. Phase 7 not started.

## 1. Summary

The entire Phase 6 scope was implemented and tested.

- **Design system (ADR-041):** Dependency-free tokens based on CSS variables (light/dark theme), our own SVG icon set, `components/ui/` components, top bar, repository header and tabs. All Phase 2–5 screens were moved to these components; no raw color classes, `style` or `dangerouslySetInnerHTML`.
- **Pull request (ADR-042):** Branch-to-branch PRs within the same repository: creation, list, detail, title/description editing, draft and "ready for review", closing and reopening, `refs/pull/N/head`.
- **Update by push:** Post-receive, the branch API and the web merge call the same `RefUpdates` service. A push to the source branch updates the PR (a force push is flagged). If a direct push to the target contains the PR's head, the PR becomes "merged". Branch deletion and restoration are written to the timeline.
- **Merge (ADR-021):** Merge commit or squash, without a worktree (`merge-tree --write-tree` → `commit-tree` → `update-ref` with CAS), under the repository advisory lock and a row lock. The author is the user merging, the committer is the platform. A file list on conflict. `409` if the head or target changed. Audit in the same format as a push.
- **Conversation:** Reviewers (at most 10; active users with review permission on the repository), Markdown comments (editing only by the author, deletion by the author or `repository.settings`, soft delete), a timeline made of events and comments.
- **Notifications:** Review request, comment, close, merge. Written in the business transaction; the person performing the action does not receive one. The list and the counter re-check repository access on every read. Read notifications are deleted after 180 days. A bell in the top bar, the `/notifications` page.
- **Web:** PR list, opening a PR from the compare page, PR page (Conversation / Commits / Files changed), merge box, reviewer sidebar, branch deletion and restore after a merge.

A single migration: `20261206144300_phase6_pull_requests` (`pnpm db:drift`: "No difference detected"). No new npm dependency. `notifications` was added to the reserved names list (so it does not collide with the `/notifications` page).

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Phase 6: +14) | 96 | ✅ 96/96 |
| `apps/api` unit (Phase 6: +34) | 340 | ✅ 340/340 |
| `apps/api` e2e (real PostgreSQL 18, real `git`; Phase 6: +76) | 384 | ✅ 384/384 |
| `apps/web` (Phase 6: +96) | 204 | ✅ 204/204 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build) | 23 steps | ✅ (see §4) |
| Docker stack (`docker compose --profile full`, nginx and real `sshd`) | 24 steps | ✅ (see §5) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (F1–F10) and tests

New e2e files are under `apps/api/test/`: `schema-phase6` (32), `pulls` (16), `pull-ref-updates` (7, real HTTPS push), `pull-merge` (11), `pull-conversation` (9), `scheduler` (+1).

| # | Criterion | Evidence | Result |
|---|---|---|---|
| F1 | Design system | `apps/web`: 48 contrast tests (23 text/background pairs × light/dark, WCAG AA), 24 component tests (menu Escape and focus return, click outside, `aria-current`, Alert roles…), 7 top bar tests. All screens use `components/ui`; the scan for raw palette classes and inline styles is empty. 0 CSP violations in the browser smoke test, light/dark screenshots | ✅ |
| F2 | PR creation | `pulls`: with 5 concurrent creations the numbers are 2–6, no collision; a second open PR for the same pair `409 pull_request_exists`; `refs/pull/N/head` at the head commit; `422` for no source/target, no common history, no new commits. `schema-phase6`: single open PR unique constraint, number and SHA CHECKs | ✅ |
| F3 | Update by push | `pull-ref-updates` (real `git push`): head, merge base, `refs/pull/N/head` and the `pushed` event; force push `forced: true`; `MERGED` by a direct push to the target (method empty, merger = pusher, audit `via: push`); source and target together in the same push → update first, then merge; a source deleted and pushed again; source/target deleted via the branch API. Docker stack: an SSH push updates the PR | ✅ |
| F4 | Merge | `pull-merge`: merge commit parents (target, head), combined tree, author = merger, committer = `Tayyar <noreply@…>`, default message; squash single parent, same tree as the head, message with the commit list; an edited message is preserved; audit `pull_request.merged` + `git.push` (transport `web`, ref and old/new oid), `pushed_at` | ✅ |
| F5 | Concurrency | `pull-merge`: a commit written to the target during a merge → `409 target_changed`, the intervening commit stays in place, a retry succeeds; old head → `409 head_changed`; a source movement the PR does not know about → `409 head_changed`; of two concurrent merges one `200`, the other `409`, a single audit record | ✅ |
| F6 | Conflict | `pull-merge`: `conflict` and `["shared.txt"]` in the detail; merge `409 merge_conflict` + `conflicts`, the target does not change, the PR stays open. `git-writer.spec`: file names containing spaces and line breaks (`-z`) | ✅ |
| F7 | Permissions | `pulls`: REPORTER cannot open a PR (`403`), a DEVELOPER who is not the author cannot change the title, a stranger gets `404` on every endpoint, ADMIN reads with the system role but cannot write, archived repository `403`, PAT scopes. `pull-merge`: REPORTER cannot merge, stranger `404`, archive `403`, draft/closed/merged `409`. `pull-conversation`: REPORTER comments; only the author edits a comment; the author or `repository.settings` deletes it; REPORTER, a stranger, ADMIN (does not count as an override) and the author are rejected as reviewers | ✅ |
| F8 | Notifications | `pull-conversation`: a review request only to the added reviewer; a comment to the author, the reviewers and previous commenters; close and merge to the author and reviewers; the person performing the action receives none of them; for a user who lost access the list and the counter are empty, and they come back when access returns; a deleted repository is hidden; read, read all, another user's notification `404`; no access with a PAT. `scheduler`: read notifications older than 180 days are deleted, unread ones remain | ✅ |
| F9 | Web | `pulls.test.tsx` (13) and `notifications.test.tsx` (4): list, creation form (only between two branches and with permission), detail tabs, merge box (method, message, `expectedHeadOid`, `head_changed` message, conflicting files), marking a draft as ready, controls hidden by permission, comment deletion with confirmation, removing a reviewer, branch deletion (`expectedOid`) and restore, bell and notification page. XSS: title, description (raw HTML, `javascript:` link), comment, event text, commit message, notification title, conflicting file name only as text or sanitized Markdown. Browser smoke test: the same flow under the real CSP | ✅ |
| F10 | Existing tests | All Phase 1–5 tests pass; the 14 routes of `PullRequestsController` are in the route coverage test (B10); CI green (see §7) | ✅ |

## 3. Mutation checks

Critical checks were broken on purpose, the related e2e file was run, and the code was reverted (with a temporary script; the script was not committed):

| # | Broken check | Catching test |
|---|---|---|
| M1 | Expected head comparison removed from merge | `pull-merge` › head_changed |
| M2 | The `update-ref` CAS result ignored in merge, the current value used | `pull-merge` › target_changed |
| M3 | The person performing the action receives a notification themselves | `pull-conversation` › comment notifications; close and merge notifications |
| M4 | Access filter removed from the notification list | `pull-conversation` › user who lost access; deleted repository |
| M5 | Force push flag always `false` | `pull-ref-updates` › force push |
| M6 | Anyone can edit a comment | `pull-conversation` › edit and delete permissions |
| M7 | Review permission not required for reviewers | `pull-conversation` › reviewer rejection |

7/7 caught.

## 4. Browser smoke test (P6-10)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), real nonce CSP. In addition to the Phase 2–5 steps:

1. ADMIN opens a PR from the compare page; the XSS payload in the title and description (`<img onerror>`, `<script>`, `javascript:` link) appears as text and does not run.
2. The new user (project DEVELOPER) is added as a reviewer; a Markdown comment (bold text) is rendered; the review request is in the timeline; it appears in the PR list.
3. When the reviewer signs in, the bell shows an unread marker; `/notifications` shows the review request and comment notifications; clicking a notification opens the PR and the notification becomes read.
4. The reviewer merges (merge commit), the merge event is in the timeline; the source branch is deleted with "Delete branch" and the event is written.

Result: all 23 steps passed, **0 CSP violations, 0 unexpected console errors**. With `UI_SMOKE_SHOTS`, light/dark screenshots of the PR list, the PR page (open and merged) and the notification page were taken and checked by eye.

The smoke test users and temporary ADMINs were suspended at the end of the test; the test API and web processes were stopped by PID.

## 5. Docker stack (P6-10)

`pnpm stack:up` (`docker compose --profile full`, with the dev override, `127.0.0.1:8080` and `127.0.0.1:2222`), real `git` and `ssh` clients, two temporary USERs (suspended at the end of the test, the test repository moved to the trash):

| Check | Result |
|---|---|
| Repository, collaborator, HTTPS clone and feature branch push through Nginx | ✅ |
| PR opened (`mergeable`), reviewer requested, comment made; 2 unread notifications for the reviewer | ✅ |
| Push to the source branch through the real `sshd`: the pusher sees "pull request #1 updated.", the PR head and commit count are up to date | ✅ |
| `refs/pull/1/head` can be fetched over HTTPS and is at the new head; a push to `refs/pull/*` is rejected | ✅ |
| Merge with the old head `409 head_changed`; the reviewer merged; looking from SSH, `main` is at the merge commit | ✅ |
| The author received the merge notification; the source branch was deleted at the merged head | ✅ |
| Timeline: `opened, review_requested, comment, pushed, merged, branch_deleted` | ✅ |
| PR list, PR page, Files changed and `/notifications` are served through nginx with the nonce CSP | ✅ |
| `pnpm stack:down` | ✅ |

## 6. Known limitations

1. **Left for Phase 7:** line comments, approve / request changes, required reviewers and branch protection (`is_required` is always `false` for now).
2. **No email notifications (Phase 9).** Notifications are in-app only; the bell refreshes once a minute, on navigation and when the tab becomes visible (no push/websocket).
3. **Mergeability is not cached.** On every detail request for an open PR, `merge-tree` runs in the read pool (ADR-042 §6). On very large repositories the detail page may slow down; the Git timeout is bounded.
4. **A merge holds the repository lock for its duration (ADR-021).** Another PR write in the same repository at that time (comment, reviewer, close, update after a push) waits. The transaction timeout is 60 s.
5. **If the transaction fails after a merge, the ref is rolled back with CAS.** If the rollback also fails (another push in the meantime), the error is logged; the target branch stays at the merge commit but the PR appears open. The window is very narrow, but not zero.
6. **No fast-forward or rebase merge** (ADR-042 §7).
7. **The access check in the notification list is done separately for each repository the user has notifications from.** At the expected scale this is not a problem; for a user who receives notifications from many repositories the list slows down.
8. **The timeline shows the newest 500 items**; a note appears for older ones, there is no pagination.
9. **No external images in comments:** the page CSP (`img-src 'self'`) blocks external images. No `@mention`.
10. **The username in a notification is the value at that time;** the repository path and PR title are read from the current value.
11. **The browser smoke test and the Docker stack verification do not run in CI** (they need Chrome and a running stack); they were run manually.

## 7. CI

The GitHub Actions `CI` workflow runs on every commit: lint, typecheck, unit, e2e (PostgreSQL service, real `git`), migration drift, build, Docker images and image checks, real `sshd` smoke test, gitleaks.

Of the Phase 6 commits, `6c5bf56` (P6-06) broke in CI at typecheck: the type of the event rows had been narrowed in an e2e test (the `role` field). tsc had not been run locally before the commit. Fixed in `29cb4c1`. In the same run, the step that stops PostgreSQL also gave a second error because there was no `.env` (the database had never been started); the step is now skipped if there is no `.env`.

CI succeeded on all of the P6-07, P6-08, P6-09 and P6-10 commits. Run 47666815262 for the last code commit `5b4ca67`: **all three jobs succeeded** (lint/typecheck/test/build; Docker images and image checks; gitleaks).
