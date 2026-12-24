# Phase 7: Code Review and Branch Protection Implementation Plan

> **Status:** Implemented, awaiting product owner approval ([PHASE_7_TEST_REPORT](PHASE_7_TEST_REPORT.md)) · **Date:** 2026-12-06 · **Approval:** product owner (Phase 6 approval: "approved, you can move to phase 7")
> Related: [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) · [ADR-015](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-015) · [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042) · [DATABASE_DESIGN §2.2–2.3](../architecture/DATABASE_DESIGN.md) · [GIT_ENGINE_DESIGN §9](../architecture/GIT_ENGINE_DESIGN.md#9-hook-mechanism) · [SECURITY_ARCHITECTURE §4.2](../architecture/SECURITY_ARCHITECTURE.md#42-permission-matrix-initial)

Phase 7 adds review and protection to the Phase 6 pull request flow: branch protection rules (with the same decision in Git push, the branch API and the web merge), reviews (approve, request changes, comment), dismissal of stale approvals, required reviewers, line comments and a block on merging without approval.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | At most 50 protection rules per repository; patterns with `*` and `**` wildcards; matching rules are combined, the strictest value applies | ADR-043 §1–3 |
| 2 | Deletion, force push, advance and creation rules in pre-receive (HTTPS, SSH) and in the branch API with the same service | ADR-043 §4, ADR-015 |
| 3 | No bypass (including OWNER and ADMIN); to relax, the rule is changed and this is audited | ADR-043 §5 |
| 4 | Approve and request changes need `review.approve`, the author cannot approve; the effective decision is the last review; the review of someone who lost access does not count | ADR-043 §6 |
| 5 | Stale approvals are dismissed on push; at merge only approvals on the current head count | ADR-043 §7 |
| 6 | Required reviewer: adding needs `pull_request.create`, removing needs `repository.settings` | ADR-043 §8 |
| 7 | Merge conditions inside the lock: role, approval count, change request, required reviewers | ADR-043 §9 |
| 8 | Line comments on a line in the current diff; position computed on read with `git diff -U0`; a changed line becomes "outdated" | ADR-043 §10–11 |
| 9 | No draft reviews; the browser collects the drafts | ADR-043 §12 |

## 2. Flows

**Push (pre-receive):** The hook sends the ref updates → the API computes the force flag for each ref in the quarantine environment → `BranchProtectionService.evaluate(rules, ref, operation, role)` → on rejection, a message for each ref, a `git.push.rejected` audit entry (reason `branch_protection`).

**Review:** "+" on a line in the Files tab → draft comment (in the browser) → "Finish your review": text, Comment / Approve / Request changes → `POST …/reviews {state, body, expectedHeadOid, comments[]}` → review and comments under a row lock, audit, notification.

**Source push:** `RefUpdates` updates the PR → if the rules that match the target require `dismiss_stale_approvals`, stale approvals become `DISMISSED`, `review_dismissed` event.

**Merge:** Phase 6 flow + rule and review check inside the lock (`409 merge_blocked` + reasons, `403 merge_role_required`).

## 3. API surface

| Endpoint | Authorization | Description |
|---|---|---|
| `GET /api/v1/repos/:ns/:repo/branch-protections` | `repository.read` | Rules and the number of existing branches each rule matches |
| `POST …/branch-protections`; `PATCH`, `DELETE …/branch-protections/:id` | `branch_protection.manage` | Create/change/delete a rule. Errors: `409 pattern_exists`, `422 too_many_rules`, `400` invalid pattern; archived `403` |
| `GET …/branches` | `repository.read` | `protected` is added to each branch |
| `POST …/pulls/:number/reviews` | state `comment`: `comment.create`; `approve` / `request_changes`: `review.approve`, not the author | `{state, body, expectedHeadOid, comments: [{path, side, line, body}]}` (≤ 50). Errors: `409 head_changed`, `pull_request_not_open`; `422 line_not_in_diff`, `review_empty`; `403 cannot_review_own` |
| `POST …/pulls/:number/reviews/:id/dismiss` | `repository.settings` | `{message}` (justification; the `reason` field is reserved for the administrator override); only an effective approval or change request |
| `GET …/pulls/:number/threads` | `repository.read` | Line comment conversations, with their current positions and the `outdated` flag |
| `POST …/pulls/:number/threads/:id/replies` | `comment.create` | `{body}` |
| `PUT …/pulls/:number/threads/:id/resolution` | PR author, author of the root comment or `pull_request.create` | `{resolved}` |
| `PATCH`, `DELETE …/pulls/:number/review-comments/:id` | editing by the author; deletion by the author or `repository.settings` | Line comment editing, soft delete |
| `PUT …/pulls/:number/reviewers` | `pull_request.create`; removing the requirement needs `repository.settings` | `{usernames, required}` (`required` ⊆ `usernames`) |
| `GET …/pulls/:number`, `…/timeline` | `repository.read` | Review states and merge requirements in the detail; review items and conversations in the timeline |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P7-01 | ADR-043, plan, DATABASE_DESIGN, GIT_ENGINE and roadmap update | – |
| P7-02 | Migration: `protected_branches`, `reviews`, `review_comments`; event and notification types | `db:drift`, CHECK and unique tests |
| P7-03 | `BranchProtectionService`: pattern matching, combining, rule API, audit; `protected` in the branch list | Unit: pattern and combining; e2e: permissions, limits, audit |
| P7-04 | Enforcement: pre-receive (HTTPS, SSH) and the branch API | e2e: direct push, force push, deletion, creation, role with real `git push`; unprotected branches are not affected |
| P7-05 | Reviews: submission, effective decision, dismissal, stale approvals, required reviewers, notifications, timeline | e2e: the author cannot approve, `head_changed`, dismissal after a push, reviewer who lost access, notification recipients |
| P7-06 | Line comments: validation, conversations, replies, resolution, editing/deletion, position and outdated | Unit: position mapping; e2e: line outside the diff `422`, shift and outdated after a push |
| P7-07 | Merge conditions and mergeability requirements | e2e: merge without approval `409`, change request, required reviewer, `merge_min_role`, stale approval |
| P7-08 | Web: branch protection settings, marker in the branch list | Component tests |
| P7-09 | Web: line comments and review submission in Files changed; reviews and conversations in Conversation; reviewer states; requirements in the merge box | Component tests; XSS (review, line comment, path) |
| P7-10 | Browser smoke test, Docker stack, test report, docs | Smoke test: rule → rejected push → review → approval → merge; a force push over SSH rejected on the stack |

## 5. Completion criteria

| # | Criterion | Expected |
|---|---|---|
| G1 | Protection rules | Create/change/delete only for MAINTAINER and above; pattern validation; combining gives the strictest value; audit with old/new values |
| G2 | Bypass via Git | Over HTTPS and SSH, a direct push, force push, deletion and a push by an insufficient role to a protected branch are rejected, with a message and an audit entry; unprotected branches are not affected |
| G3 | Bypass via web and API | Deleting/creating a protected branch through the branch API follows the rule; a merge without approval, with requested changes or by an insufficient role is rejected; OWNER cannot bypass either |
| G4 | Reviews | Approve and request changes only for holders of `review.approve`, not for the author; old head `409`; the effective decision is the last review; the review of a user who lost access does not count |
| G5 | Stale approvals | With the rule on, a source push dismisses approvals and blocks the merge; with the rule off, the approval stays |
| G6 | Required reviewer | No merge until the required reviewer approves; removing the requirement needs `repository.settings` |
| G7 | Line comments | Only on a line in the diff; reply, resolution, edit/delete permissions; after a push, a shift on an unchanged line, outdated on a changed line |
| G8 | Notifications and timeline | Approve, request changes and comment reviews go to the right recipients; none to the person performing the action; reviews and dismissals in the timeline |
| G9 | Web | Protection settings, line comment and review flow, requirements in the merge box; user content only as text or sanitized Markdown; 0 CSP violations |
| G10 | Existing tests | Phase 1–6 tests pass; new routes in the route coverage test; CI green |
