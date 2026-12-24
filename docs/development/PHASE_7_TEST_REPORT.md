# Phase 7 Test Report: Code Review and Branch Protection

> **Date:** 2026-12-06 · **Scope:** P7-01 – P7-10 ([plan](PHASE_7_IMPLEMENTATION_PLAN.md), [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043), [ADR-015](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-015)) · **Status:** Awaiting product owner approval. Phase 8 not started.

## 1. Summary

The entire Phase 7 scope was implemented and tested.

- **Branch protection rules (ADR-043 §1–5):** At most 50 rules per repository; the pattern is a branch name or uses `*` (except `/`) and `**` (everything). The rules that match a branch are combined, and the strictest value of each setting applies. Rule API and settings page (MAINTAINER and above), audit with old/new values. A "protected" label in the branch list.
- **Enforcement (ADR-015 accepted):** The same decision functions in three places: pre-receive (HTTPS and SSH; force detection in the quarantine environment), the branch API (creation/deletion) and the web merge. A direct push (if a PR is required), a force push, a deletion and a push by an insufficient role are rejected, with a message and a `git.push.rejected` audit entry. No bypass: including the repository owner and ADMIN.
- **Reviews (ADR-043 §6–8):** Comment, approve, request changes; approve and request changes need `review.approve`, the author cannot give them; a review is tied to the head that was seen (`expectedHeadOid`). Each reviewer's effective decision is their last approval, change request or dismissal. If the rule requires it, a source push dismisses stale approvals on behalf of the platform (change requests remain). `repository.settings` can dismiss a review with a justification. Required reviewer: marking needs DEVELOPER, removing needs MAINTAINER.
- **Line comments (ADR-043 §10–11):** Only on a line visible in the current diff; stored with commit, base, path, side and line, together with a 4-line diff hunk. The position is computed on every read with `git diff -U0`: an unchanged line shifts, a changed line becomes "outdated". Conversations: reply, resolution, editing, soft delete.
- **Merge conditions (ADR-043 §9):** Inside the merge lock: merge role, required number of approvals (only users who still have access and are not the author; if the rule requires it, only approvals on the current head), no blocking change request, required reviewers have approved. Otherwise `409 merge_blocked` + reasons or `403 merge_role_required`. The requirements are listed in the PR detail.
- **Web:** Rule management in the settings; in Files changed, a line "+" button, pending comments in the browser and "Finish your review"; review cards and conversations in Conversation; decision and "required" in the reviewer list; requirements in the merge box.
- **Notifications:** `pull_request.approved`, `pull_request.changes_requested`, `pull_request.reviewed` (to the author and reviewers; not to the person performing the action); conversation replies `pull_request.commented`.

A single migration: `20261206153627_phase7_review_protection` (`pnpm db:drift`: "No difference detected"). No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Phase 7: +49) | 145 | ✅ 145/145 |
| `apps/api` unit (Phase 7: +19) | 359 | ✅ 359/359 |
| `apps/api` e2e (real PostgreSQL, real `git`; Phase 7: +62) | 446 | ✅ 446/446 |
| `apps/web` (Phase 7: +13) | 217 | ✅ 217/217 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build) | 24 steps | ✅ (see §4) |
| Docker stack (`docker compose --profile full`, nginx and real `sshd`) | 34 steps | ✅ (see §5) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (G1–G10) and tests

New e2e files are under `apps/api/test/`: `schema-phase7` (26), `branch-protection` (14, real HTTPS push), `pull-reviews` (21, real HTTPS push), "branch protection over SSH" in `git-ssh` (1). Unit: `@tayyar/shared` `protection.spec` (pattern, combining, rejection reasons), `review-position.spec` (7).

| # | Criterion | Evidence | Result |
|---|---|---|---|
| G1 | Protection rules | `branch-protection`: create/change/delete only for MAINTAINER and above (DEVELOPER `403`, no ADMIN override, a request with a reason is also `403`), archived repository `403`; invalid pattern `400`, same pattern `409 pattern_exists`, 51st rule `422 too_many_rules`; audit with old and new values; list with the number of matching branches. `protection.spec`: `*`/`**` matching, invalid patterns, combining multiple rules with the strictest value. `schema-phase7`: pattern length, approvals 0–10, role CHECKs | ✅ |
| G2 | Bypass via Git | `branch-protection` (real HTTPS `git push`): with the default rule, a direct push, force push and deletion are rejected for OWNER too, the message carries the ref and reason, `git.push.rejected` audit entry with reason `branch_protection`; when a PR is not required the push role decides, a force push needs `allowForcePush`; unprotected branches are not affected; once the rule is deleted the push goes through; if a single ref is rejected the whole push is rejected. `git-ssh` e2e: the same rules through `tayyar-serve`. Docker stack: with the real `sshd`, a direct push, a history-rewriting force push, a deletion and a DEVELOPER push were rejected | ✅ |
| G3 | Bypass via web and API | `branch-protection`: deleting a protected branch and creation by an insufficient role through the branch API `403 branch_protected` + `reason` + `patterns`. `pull-reviews` › merge conditions: a merge without approval is `409 merge_blocked` (`approvals_required`) for OWNER too; a change request `changes_requested`; below `merge_min_role` `403 merge_role_required` and `canMerge: false` in the detail | ✅ |
| G4 | Reviews | `pull-reviews`: the author cannot approve `403 cannot_review_own` (can comment), REPORTER cannot approve but can submit a comment review, stranger `404`; old head `409 head_changed`; empty comment and empty change request `400`; closed PR `409`; the effective decision is the last review (approval → change request → comment: the decision is change request); `viewer.canReview/canApprove/canManageReviews` by role; the approval of a user who lost access does not count | ✅ |
| G5 | Stale approvals | `pull-reviews`: with the rule on, a source push dismisses the approval (`review_dismissed`, no actor, reason `stale`), a change request remains; merge `approvals_required`, unblocked once the new head is approved; with the rule off the approval stays on its commit and counts; if there is a push after the approval and then the rule is turned on, the approval on the old head does not count at merge. Dismissal with a justification (`repository.settings`), invalid/repeated dismissal `409 review_not_dismissable`, audit | ✅ |
| G6 | Required reviewer | `pull-reviews`: marking needs `pull_request.create`; removing a required reviewer or unmarking needs `repository.settings` (`403 required_reviewer_change`), audit `notRequired`; merge without the required reviewer's approval `409` (`required_reviewers`), another user's approval does not replace it, applies even without a rule | ✅ |
| G7 | Line comments | `pull-reviews`: a line not in the diff `422 line_not_in_diff` + `index`, a non-existent file `422`; `diff_hunk` is the correct 4 lines; after a real push adding two lines above, the position goes 5 → 7 and 9 → 11, and when the commented line changes it becomes `outdated`; reply (also on a closed PR), resolution (another REPORTER `403`; conversation author, PR author, DEVELOPER), editing only by the author, deletion by the author or `repository.settings` (soft, audit), reply to a deleted root `409`; 1 000 comments per PR (`422 too_many_comments`). `review-position.spec`: hunk mapping, `-U0` ranges, old/new side | ✅ |
| G8 | Notifications and timeline | `pull-reviews`: approval and change request go to the author and the other reviewers, none to the person performing the action; a conversation reply goes to the root author as `pull_request.commented`; the audit writes the decision and the comment count, not the text. In the timeline, review items with the conversations they started; reviews that contain only replies are not separate items; dismissals as events. Docker stack: `opened, review:changes_requested, pushed, review:approved, merged` | ✅ |
| G9 | Web | `branch-protection.test.tsx` (5), `history.test.tsx` (+1), `pulls.test.tsx` (+7): rule list, creation (defaults), editing, deletion, read-only view; the "protected" label and the Turkish rejection message; line "+", pending comments, review in a single request (seen head), approval disabled for the author, `line_not_in_diff` says which comment it is; review cards, dismissal, reply, resolution; reviewer decisions and required markers (PUT preserves the markers); requirements and merge role in the merge box. XSS: rule pattern, file path, line comment, review summary and diff hunk only as text or sanitized Markdown. Browser smoke test: 0 CSP violations | ✅ |
| G10 | Existing tests | All Phase 1–6 tests pass; `BranchProtectionController` and the new PR routes are in the route coverage test; CI green (see §7) | ✅ |

## 3. Mutation checks

Critical checks were broken on purpose, the related e2e file was run, and the code was reverted (with a temporary script; the script was not committed, and after the revert `src` is byte-for-byte identical):

| # | Broken check | Catching test |
|---|---|---|
| M1 | The author can approve their own PR | `pull-reviews` › who can approve |
| M2 | A force push counts as "advance" | `branch-protection` › defaults; push role and `allowForcePush` |
| M3 | Merge counts approvals on the old head | `pull-reviews` › an old approval does not count when the rule is turned on later |
| M4 | Merge ignores required reviewers | `pull-reviews` › required reviewers must approve |
| M5 | The approval of a user who lost access counts | `pull-reviews` › approver who lost access |
| M6 | A push does not dismiss stale approvals | `pull-reviews` › a push dismisses approvals |
| M7 | Anyone can remove the requirement | `pull-reviews` › required reviewer permissions |
| M8 | A comment on a line outside the diff is accepted | `pull-reviews` › only lines in the diff |
| M9 | The merge role is not checked | `pull-reviews` › `mergeMinRole` |

9/9 caught. M3 would not have been caught on the first attempt (the push already dismissed the approval); that is why the missing scenario (approval → push → rule turned on → merge) was added as a test.

## 4. Browser smoke test (P7-10)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), real nonce CSP. In addition to the Phase 2–6 steps:

1. ADMIN (project owner) adds a rule for `main` in the repository settings (defaults); in the branch list `main` is "protected", `feature/smoke` is not; a direct push to `main` with real `git push` is rejected with the rule's message.
2. A PR is opened; the merge box shows "0/1 approvals", no merge form. The author writes a comment with the line "+" in Files changed (XSS payload and Markdown); in "Finish your review" the Approve option is disabled, a comment review is submitted; the conversation is under the line, the payload as text, Markdown rendered; in Conversation the review card with its conversation.
3. The reviewer (DEVELOPER) opens the PR from the notification: no merge form; writes a reply in the conversation; approves from Files changed; in Conversation the approval card, an approval icon in the reviewer list, "1/1 approvals" and the merge form in the merge box; merges and deletes the source branch.

Result: all 24 steps passed, **0 CSP violations, 0 unexpected console errors**. With `UI_SMOKE_SHOTS`, full-page light/dark screenshots of the rule settings, Files changed (with the conversation) and the approved PR page were taken and checked by eye. During this check it was seen that the PR author appeared in the reviewer list because of their own comment review; this was fixed (the author is not listed, an e2e test was added).

The smoke test users and temporary ADMINs were suspended at the end of the test; the test API (3021) and web (3020) processes were stopped by PID. The development servers were not touched.

## 5. Docker stack (P7-10)

`pnpm stack:up` (`docker compose --profile full`, with the dev override, `127.0.0.1:8080` and `127.0.0.1:2222`), real `git` and `ssh` clients, two temporary USERs (suspended at the end of the test, the test repository moved to the trash):

| Check | Result |
|---|---|
| DEVELOPER cannot create a rule (`403`); OWNER adds the `main` (defaults) and `release/*` (PR not required, no force push or deletion) rules | ✅ |
| Real `sshd`: a direct push to `main` was rejected for OWNER too ("changes must go through a pull request.") | ✅ |
| Real `sshd`: a history-rewriting force push to `main` was rejected ("force push is not allowed."); `main` did not move | ✅ |
| `release/1` was created by OWNER over SSH; force push and deletion were rejected; DEVELOPER's HTTPS push was rejected ("pushing needs the Maintainer role."); deletion via the branch API `403 branch_protected` | ✅ |
| `main` and `release/1` protected in the branch list; the unprotected `feature/x` was pushed over SSH | ✅ |
| PR `blocked` (`requirements`); OWNER merge without approval `409 merge_blocked`; the author cannot approve `403` | ✅ |
| DEVELOPER requested changes with a line comment; after an SSH push the conversation shifted from line 2 to line 3 | ✅ |
| Approval on the old head `409 head_changed`; the new head was approved; `mergeable`; OWNER squash merged | ✅ |
| Timeline: `opened, review:changes_requested, pushed, review:approved, merged` | ✅ |
| Settings, branches, PR page and Files changed are served through nginx with the nonce CSP | ✅ |
| `pnpm stack:down` | ✅ |

## 6. Known limitations

1. **No rule bypass, and no emergency switch either.** For an exception, the repository owner or ADMIN has to change or delete the rule; the change is audited (ADR-043 §5).
2. **Draft reviews are not kept on the server** (ADR-043 §12). Pending line comments are in browser memory; they are lost if the page is reloaded.
3. **The line position is computed on every read.** The conversation list runs at most 50 different `git diff -U0` per request; on large PRs with comments written on many different commits the page may slow down. No cache.
4. **Line comments can only be made on lines visible in the diff of changed files** (including context lines, excluding the rest of the file). No multi-line selection and no suggestions.
5. **Conversations on a renamed or deleted file become "outdated";** they are not moved to the new path.
6. **Dismissal of stale approvals depends on the rule that matches the target.** Without a rule, the approval stays on its commit and counts; if the rule is turned on later, the merge counts only approvals on the current head (even if they were not dismissed on push).
7. **Force push message:** a fast-forward push to a branch that requires a PR gets "changes must go through a pull request", a history-rewriting push gets "force push is not allowed"; both are rejected.
8. **The review dismissal justification is in the `message` field** (because the permission guard reads the `reason` field as the administrator override justification; the plan was updated).
9. **No CODEOWNERS, status checks (CI) or required signed commits** (outside the Phase 7 scope).
10. **The browser smoke test and the Docker stack verification do not run in CI** (they need Chrome and a running stack); they were run manually.
11. **A hang was found in the test infrastructure and contained.** In the final verification, the API unit tests hung for 25 minutes in the `gitSync` helper that sets up the fixture repository (`spawnSync` + `input`, `git hash-object --stdin`): the git process was waiting for EOF on stdin. Product code does not use this path (`GitRunner` is asynchronous with a timeout). A 30 s timeout and a single retry were added to the helper; if it happens again, the test does not hang but fails with a clear error. In the same run, while the machine was under load, the `ssh-keygen` RSA 3072 test exceeded its 5 s limit once; in a rerun without load all unit tests passed.

## 7. CI

The GitHub Actions `CI` workflow runs on every commit: lint, typecheck, unit, e2e (PostgreSQL service, real `git`), migration drift, build, Docker images and image checks, real `sshd` smoke test, gitleaks.

Of the Phase 7 commits, `9f6ecb5` (P7-03/04) broke in CI at typecheck: a helper in an e2e test returned `string | null`. Locally only the `src` tsconfig had been run; the root `pnpm typecheck`, which also covers the tests, is now run before every commit. Fixed in `f07089c`. The `f1be393` and `c2d0a8b` runs were cancelled by CI's concurrency rule because of the pushes that followed right after; their content was tested in later runs. The `85b2536` (P7-08) and `acce282` (P7-09) runs succeeded. Run 47674634925 for the last code commit `ade8acb` (P7-10): **all three jobs succeeded** (lint/typecheck/test/build; Docker images and image checks; gitleaks).
