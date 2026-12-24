# Phase 11 Test Report: Issue Tracking

> **Date:** 2026-12-08 · **Scope:** P11-01 – P11-12 ([plan](PHASE_11_IMPLEMENTATION_PLAN.md), [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058)) · **Status:** Approved by the product owner (2026-12-08: "you can continue with the development")

## 1. Summary

Every repository has issue tracking: opening issues, comments, labels, assignment, close reason ("completed" / "not planned"), reopening and a timeline.

- **Shared number:** Issues and pull requests in a repository get their numbers from a single counter (`#12` is either an issue or a PR). The address of the wrong type redirects to the right page.
- **Closing from a PR:** `closes #N` in the PR description (also `fixes`, `resolves`, `kapatır`; those inside code do not count) links the issue to the PR. When the PR is merged into the default branch (web merge or direct push), the issue is closed as "completed".
- **Permissions:**
  - `REPORTER` opens issues and comments, edits and closes their own issue.
  - `DEVELOPER` labels, assigns, closes anyone's issue.
  - `MAINTAINER` manages label definitions.
  - No writes in an archived repository.
- **Interface (the product owner's choice from the mockups):**
  - The term "Issues" (Turkish UI: "Issue'lar"); in the menu with the open count.
  - The list is a **split view (like an inbox)**: a narrow list on the left, the selected issue on the right. The product owner first chose the single list with a filter bar on top, and after seeing it switched to this option.
  - The issue page has the conversation on the left and a properties panel on the right.
  - Also a labels page, "Issues assigned to me" on the dashboard and `#N` links in Markdown.
- **Notification and email:** Go to the author, the assignees and earlier commenters; not to the person who performed the action; not to someone who can no longer read the repository. Email follows the preference and carries no text.
- **Audit and rate limit:** Audit records contain no body. There is a limit of 30 issues/comments per minute per user.

Migration: `20261208150000_phase11_issues` (the PR counter was renamed, not reset). No new npm dependency. Label colors are set via CSSOM instead of the `style` attribute; no `unsafe-inline` in the CSP.

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Phase 11: +25) | 212 | ✅ 212/212 |
| `apps/api` unit (Phase 11: +27; role × permission matrix, route coverage, email templates) | 476 | ✅ 476/476 |
| `apps/api` e2e (real PostgreSQL `tayyar_test`, real `git`; Phase 11: +34, 3 new files) | 602 | ✅ 602/602 (50 files) |
| `apps/web` (Phase 11: +19) | 343 | ✅ 343/343 |
| Browser smoke test (development, Chrome) | 31 steps | ✅ 31/31, 0 CSP violations, 0 unexpected console errors |
| Browser smoke test (HTTPS staging) | 32 steps | ✅ 32/32, 0 CSP violations, 0 unexpected console errors |
| Staging backup/restore (DR drill) | §4 | ✅ issue data the same, 27 s from restore to a working state |
| Demo data (`pnpm db:seed:demo`, empty database) | – | ✅ |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` ("No difference detected") and `pnpm build` are clean. CI is green on the latest commits.

## 2. Completion criteria (K1–K9)

| # | Criterion | Evidence | Result |
|---|---|---|---|
| K1 | Roles, `404`, `403` when archived | e2e "roles (K1)": REPORTER opens, cannot label/assign; only the author or `issue.triage` edits/closes/reopens; `404` on every endpoint for anyone who cannot see the repository; every write `403` in an archived repository, reads work. Label definitions only MAINTAINER. Unit: role × permission matrix (`issue.create` REPORTER, `issue.triage` DEVELOPER). Web: buttons by permission (component tests) | ✅ |
| K2 | Numbers unique, sequential; concurrency | e2e: issue and PR from the same counter, each detail redirects to the other (`is_issue` / `is_pull_request`); a number is not reused on concurrent creation. Schema e2e: unique number per repository, counter renamed (not reset). Smoke test: the issue address with a PR number goes to the PR, the PR address with an issue number goes to the issue | ✅ |
| K3 | Filters, counts, page size 25 | e2e "list (K3)": labels combined with AND and case-insensitive, unknown label gives an empty result; assignee (including `none`), author; `%`, `_`, `\` taken literally in text search; four sort orders; counts with the other filters; pages of 25; a one-letter search `400`. "Assigned to me" on the dashboard only from repositories that can still be read | ✅ |
| K4 | Closing with `closes #N` | e2e (issue-links, 4 tests): a web merge into the default branch closes the linked issues as "completed" in the name of the person who merged (event, audit, notification); links are rewritten when the description is edited; a merge into another branch closes nothing; a merge detected via direct push also closes; an issue closed by hand stays as it is. A number from another repository, a PR number and text inside code do not count as links. Unit: keyword parsing. Smoke test and demo data: the issue closed after the merge | ✅ |
| K5 | Timeline | e2e: events only when there is a change (label add/remove, assignment, title, close reason, reopen, reference, closing by PR) and in order; comments are interleaved; a deleted comment keeps its place. Schema: event types are a fixed list, the application cannot change/delete events | ✅ |
| K6 | Notification recipients, email | e2e: assignment to the newly assigned user; comment to the author, the assignees and earlier commenters; none to the person who performed the action; a suspended assignee stays marked but receives no notification. Email e2e (SMTP): assignment and comment emails go to those with the preference on, link to the issue page, no body or comment text; a user with the preference off only gets the in-app notification | ✅ |
| K7 | Audit | e2e: `issue.created/updated/closed/reopened/comment_deleted`, `label.created/updated/deleted`; no body in metadata (only number, field names, reason). The audit chain was verified in the smoke test (after the issue records) | ✅ |
| K8 | Interface matching the mockup, component tests, 0 CSP violations | The product owner's choices (term, split list, issue page with right panel) were implemented. 19 component tests (list, selection, narrow screen, new issue, issue page, close reason, label/assignment, redirect, labels page, dashboard, `#N`, menu counter). XSS: title, body, comment and events as text or sanitized Markdown. Smoke test: 0 CSP violations (development and staging) | ✅ |
| K9 | Phase 1–10 tests, CI, staging, backup/restore | All old tests pass; CI green. Staging: the stack started with the new migration (§3). Issue data the same after reinstalling from a backup (§4) | ✅ |

## 3. Smoke test

`apps/web/scripts/ui-smoke.mjs` was extended with the issue flow:

1. The repository owner adds the suggested labels.
2. Opens an issue with an XSS payload in its title and body, with the "bug" label. The title is shown as text; no `script`, `img` or `javascript:` link.
3. Assigns the new DEVELOPER from the side panel.
4. The split list opens the issue on the right; the label filter works; the menu shows "1 open".
5. `closes #N` is written in the PR description. The `#N` link in the PR goes to the issue, the issue shows the PR under "Linked pull requests", number redirects work in both directions.
6. The assigned DEVELOPER sees the issue on their dashboard.
7. The PR merged with an approval closes the issue as "completed" ("closed by PR" in the timeline).
8. The assignee comments (Markdown), reopens, closes by hand.

| Environment | Result |
|---|---|
| Development (`next start` + API, Mailpit) | 31/31 steps, 0 CSP violations, 0 unexpected console errors (two runs: first with layout A, then with the split view) |
| Staging (HTTPS, Git HTTPS and SSH) | 32/32 steps (including clone/push with Git HTTPS and SSH), 0 CSP violations, 0 unexpected console errors; images rebuilt from the new code |

On staging the `migrate` job applied `20261208150000_phase11_issues` ("All migrations have been successfully applied"). The stack started healthy.

## 4. Backup and restore (K9)

The Phase 10 DR drill ([DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) §4) was repeated on staging on the smoke test's issue data: a backup was taken, the stack, volumes and secrets (except the two kept keys) were deleted, a new installation was done, the backup was restored.

Before and after the drill, the row count and a content digest (md5) were taken for every issue table: `issues`, `labels`, `issue_labels`, `issue_assignees`, `issue_comments`, `issue_events` and the repositories' shared counter (`next_number`). All came out the same.

| Step | Result |
|---|---|
| Backup verification | database and 5 bundles verified |
| Restore | 5 repositories restored (4 empty), 0 fsck errors, reconciliation clean |
| Migration | "No pending migrations to apply." |
| Verification | sign-in + TOTP (the MFA key decrypts the stored secret), audit chain intact (101 records, 0 anchor findings), HTTPS clone and fsck, same SSH host key |
| Issue data | all 7 table/counter digests the same |
| Duration | 27 s from restore to a working state, 55 s in total |

## 5. Demo data

`pnpm db:seed:demo` ran on an empty database (in development mode, via the API). Result in the `musteri-portali/web` repository:

- The suggested labels and an "accessibility" label.
- 5 issues:
  - #1 closed as completed by the merge of the "Login screen" PR (`Fixes #1`).
  - #2 linked to the open "Dark theme" PR (`Closes #2`).
  - #3 closed by hand as "completed", #4 as "not planned".
  - #5 open and unassigned.
- Comments and assignments.

The PRs got the numbers #6 and #7 (shared counter).

## 6. Found and fixed

| Finding | Fix |
|---|---|
| The `reason` field in the close request collided with the permission guard's ADMIN justification field (`400 reason_not_applicable`) | The field became `closeReason` |
| PostgreSQL `lower('ACİL')` gives "acil"; the application-side comparison was different | The name comparison folds `İ` the same way; the unique index is the last line of defense (`409 label_exists`) |
| In title search `%1` matched other titles | `\`, `%`, `_` are escaped |
| The menu counter was read via `aria-label` on a `span` (screen readers do not read it reliably) | The visible number is `aria-hidden`, the screen reader gets "Issues, 3 open" |
| The local e2e database is never cleaned; because of 880 accumulated active ADMINs, the alert test exceeded 5 s (CI is not affected because it uses an empty database on every run) | The local test database was deleted; the e2e setup recreates it. No code change needed |

## 7. Known limitations

- Issues cannot be transferred between repositories; no templates, milestones or project boards (out of ADR-058 scope).
- On a narrow screen the split view works sequentially (list ↔ issue); the hidden right pane still loads the first issue (one request).
- Text search only in the title and with at least 2 characters; `pg_trgm` later in large repositories if needed (with an ADR).
