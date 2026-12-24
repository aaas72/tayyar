# Phase 21 Test Report: CODEOWNERS

> **Date:** 2026-12-14 · **Scope:** P21-01 – P21-08 ([plan](PHASE_21_IMPLEMENTATION_PLAN.md), [ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073), GitHub issue #8) · **Status:** Approved by the product owner (2026-12-14: "approved, move on to the next one in #20")

## 1. Summary

The `CODEOWNERS` file in a repository defines the owners of files. Owners are added to PRs automatically as reviewers. A rule that can be turned on in branch protection makes approval from one of the owners of every changed file a condition for merge.

- **File:**
  - Locations searched, in order: `.tayyar/CODEOWNERS`, `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`; the first found wins.
  - At most 64 KiB and 2,000 lines. For a file over the limit no rule is applied and this is shown as a problem.
  - Always read from the PR's **target branch**. A PR cannot loosen the rule with a `CODEOWNERS` it changed itself.
- **Patterns:** the same rules as GitHub; the last matching line wins.
  - `*`, `**`, `?`, a leading `/` (anchored to the root), a trailing `/` (directory), `dir/*` (direct children only).
  - `\` escaping and `#` comments are supported.
  - `!` and `[ ]` are not supported: the line is skipped and shown as a problem.
  - The parser is in `@tayyar/shared` (`parseCodeOwners`, `ruleFor`).
- **Owners:**
  - Only `@username` is accepted. Email and `@team/name` count as an "unsupported owner".
  - An owner is valid only if they are an active user with the `review.approve` permission in this repository. A user without permission or a non-existent user is not added as a reviewer and their approval does not count.
- **Automatic reviewer:** when a PR is opened (if not a draft), when it leaves draft and when a push arrives on the source branch, the owners of the changed files are added.
  - The author and people already on the list are not added. Nobody is removed from the list. The reviewer limit (`PULL_REVIEWER_MAX`) is respected.
  - Marker: `pull_request_reviewers.is_code_owner`.
  - Timeline: `code_owners_requested` event. Its actor is the platform: "Tayyar requested a review from code owners: …".
  - Audit record `pull_request.code_owners_requested`: repository, PR number, usernames. No file content.
  - Notification: review request (in-app and email).
- **Merge rule (`require_code_owner_review`):** for every changed file, a valid approval from one of its owners other than the author is required.
  - Approval validity follows the branch protection rules: including dismissal of stale approvals, active user, `review.approve` permission.
  - Files with the same owners form one group; one approval from the group is enough.
  - For a file with no owner other than the author, approval is not required.
  - If missing, `409 merge_blocked` with reason `code_owners`. The requirements list the pending groups: owners, file count, first 5 files.
  - If the number of changed files exceeds 3,000, the check cannot be done (`too_many_files`) and the merge is blocked.
  - If several rules match, it is enough for one of them to require it.
- **Endpoints (both `repository.read`; a user who cannot read gets `404`):**
  - `GET /api/v1/repos/:ns/:repo/pulls/:number/code-owners`: files, their owners and approval status.
  - `GET /api/v1/repos/:ns/:repo/code-owners?ref=`: the file's path and its problems, with line numbers.
- **Git:** `diff --name-only -z --no-renames --no-ext-diff --no-textconv --end-of-options <base> <head>`.
  - A moved file counts with its old and new path.
  - The parsed file is cached in memory by commit OID, changed paths by base/head pair (200 entries).
- **UI:**
  - **Protection form:** a "Require approval from code owners" checkbox, "Code owner approval" in the rule summary.
  - **Merge box:** "Waiting for code owner approval: a or b (n files: …)", "Code owners approved" or "could not be checked".
  - **Reviewer list:** "code owner" label.
  - **Files changed:** "Code owners: …" in the file header; a tick next to the approver.
  - **`CODEOWNERS` view:** problems with line numbers in a warning box. If another file comes first, "This file is not used".
  - Usernames and paths are text only everywhere.
- **Module:** the new `CodeOwners` sublayer is below PullRequest and RefUpdates; both call it. Since the check endpoint depends on the Repositories module, it is in a separate module (`CodeOwnersApiModule`). No cycle.
- **Database:**
  - The columns `protected_branches.require_code_owner_review` and `pull_request_reviewers.is_code_owner` were added.
  - `code_owners_requested` was added to the `pull_request_events.type` CHECK.
  - A single migration.
- **Docs:** DATABASE_DESIGN, SYSTEM_ARCHITECTURE §5.2 (CodeOwners sublayer), SECURITY_ARCHITECTURE (code owners), GIT_ENGINE_DESIGN (command table).

No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 21: parser and patterns 19 tests, protection merge test updated) | 407 | ✅ 407/407 |
| `apps/api` unit | 635 | ✅ 635/635 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 21: `code-owners` 7 tests) | 740 | ✅ 738/738, 2 skipped (67 files), second run (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Phase 21: PR page 4, warning box 4, protection form 2 tests updated) | 457 | ✅ 457/457 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Browser smoke test (development, Chrome; Phase 21 steps added) | 49 steps | ✅ 49/49, 0 CSP violations, second run (§4) |
| Browser smoke test (HTTPS staging) | 50 steps | ✅ 50/50, 0 CSP violations, first run |
| `pnpm db:drift`, `pnpm build` | – | ✅ no drift, clean build |
| gitleaks (Phase 21 commits and files) | – | ✅ no findings |

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| T1 | Pattern matching gives the same result as the GitHub rules (the last matching line wins); table-based unit tests | Shared: a table of the example file in the GitHub docs (`*`, `*.js`, `*.go`, `/build/logs/`, `docs/*`, `apps/`, `/docs/`, `/scripts/`, `**/logs`, a line with empty owners), the last match winning, `\` escaping, `#` comments, skipping `!` and `[ ]`, case, size limit. 19 tests |
| T2 | When a PR is opened and when a new commit arrives, the owners of the changed files are added as reviewers; the author and users without access to the repository are not added | e2e: two owners added on open (`codeOwner: true`, requester the author). REPORTER, a user without access, a non-existent name and the author were not added. Event actor `null`, notification only to the two owners, audit record present. Nobody added on a draft; added when "ready". After manual removal, a new push added the owners again; a second push to the same files added nobody (two events). Smoke test: when the PR was opened, DEVELOPER was added with the "code owner" label and the event showed |
| T3 | With the rule on, a merge without code owner approval is refused with `409 merge_blocked` and the missing owners are listed by name; approval from one of the owners of each file is enough | e2e: `reasons: ['code_owners']`, two groups (one `.ts` and two `.css` files). After the first owner's approval only the other group remained. After both approved, a new commit dismissed the approvals and the groups came back. After re-approval, merge `200`. Web and smoke test: "Waiting for code owner approval: <name> (1 file: xss.html)", after approval "Code owners approved" |
| T4 | `CODEOWNERS` is read from the version on the target branch; a `CODEOWNERS` changed by the PR cannot loosen the rule | e2e: the PR changed the file to `* @author`. The merge is still `409`, the target branch's owner is awaited |
| T5 | For a file whose only owner is the author, owner approval is not required; the general approval rule still applies | e2e: files owned by the author, without owners and with invalid owners: `codeOwners: { pending: [], unavailable: null }`, merge `200`. The required approval count works as a separate condition ("1/1 approval" and code owner together in the smoke test) |
| T6 | The file's owners and approval status are visible on the Files changed tab | e2e: owners and `approved` on the files endpoint. Web: "Code owners:" in the header and the approver with a tick, no label if there is no `CODEOWNERS`. Smoke test: DEVELOPER in the `xss.html` header |
| T7 | In the `CODEOWNERS` view, invalid lines and users are listed with line numbers; as text (XSS test) | e2e: four problems (three invalid owners, one `!` pattern) with line numbers. A file over 64 KiB is a single problem. Web: the text of five problem types, `<img onerror>` and `<script>` as text, the precedence file warning, no box for a clean file. Smoke test: "Line 3: Unsupported pattern !gizli", "Line 4: @yok-boyle-biri …", the valid line 2 is not in the list |
| T8 | Permission: a user who cannot read gets `404`; there is an audit record, with no file content in the metadata | e2e: outsider `404` on both endpoints, non-existent ref `404`, invalid ref `400`. The audit metadata has the repository, number and names; no file content. The protection rule audit has the new field |
| T9 | Code owner flow in the smoke test; 0 CSP violations | 49/49 in development, 50/50 on HTTPS staging; 0 CSP violations |

## 3. Smoke test steps

ADMIN is the PR's author, a new DEVELOPER is the code owner.

1. ADMIN pushed `.tayyar/CODEOWNERS` to the `main` branch: `*.html @<DEVELOPER>`, an unsupported `!gizli` line and a non-existent `@yok-boyle-biri`.
2. "Require approval from code owners" was checked in the branch protection form. "Code owner approval" showed in the rule summary.
3. The `CODEOWNERS` file was opened. The warning box at the top has lines 3 and 4, not DEVELOPER's line.
4. A PR was opened (`xss.html`). DEVELOPER was added to the reviewer list automatically with the "code owner" label. The timeline has "Tayyar requested a review from code owners: <DEVELOPER>". The merge box showed both "0/1 approvals" and the pending code owner.
5. DEVELOPER opened the PR from the notification. The merge box is waiting for them as code owner; the file header shows "Code owners: <DEVELOPER>".
6. DEVELOPER applied the suggestions (Phase 20 steps) and approved. The merge box shows "1/1 approval" and "Code owners approved". They merged.

Screenshots (light and dark theme) were checked: the warning box, merge box, reviewer label and file header look right.

## 4. Failed runs

**Full e2e:**

1. **First run: 2 failures** (736 passed), both in the `notification-email` file. The email queue is shared by all e2e files; the test sent from the queue once (the oldest 20 rows).
   - The new `code-owners` test, running at the same time, left unsent review request emails. These rows got ahead of the notification test's rows; the test could not find its own email.
   - The file passed three times on its own.
   - Fix: the test now sends until the queue is empty (`drain`). Product code did not change.
2. **Second run: 738/738**, 2 skipped.

**Development smoke test:**

1. **First run:** stopped at the third step because the screenshot folder did not exist. Not a script bug; the folder was created.
2. **Second run:** 49/49, CSP 0, 0 unexpected console errors.

The Phase 21 migration was applied to the smoke database (`tayyar_smoke`). Then the development stack was returned to its normal state.

**HTTPS staging:** during deployment the `migrate` service applied the migration. In the first run 50/50, 0 CSP violations, 0 unexpected console errors.

## 5. Known limitations and findings

- **No manual reviewer step in the smoke test.** Since the new user is active from the start, they are added as code owner when the PR is opened. So the earlier "Add reviewer" step became a check of automatic adding. Manual adding is covered in e2e and component tests.
- **No team owners.** `@org/team` and email owners are not supported and are shown as warnings (ADR-073).
- **A manually removed owner comes back.** The owner is added again on the next push; GitHub behaves the same way.
- **Owners are added even when the rule is off.** The automatic reviewer does not need a protection rule; the rule only affects merging.
- **Changed file limit.** In a PR with more than 3,000 changed files the owners cannot be checked, and if the rule is on the merge is blocked. In this case only the owners of the first 3,000 files are added as reviewers.
- **The cache is in memory.** Enough for a single API process; with several processes each keeps its own cache. Since the content is tied to a commit, there is no risk of stale data.
- **Pre-existing finding (not fixed, from Phase 19):** PR comment email recipients are not filtered by read permission ([PROJECT_STATUS](../PROJECT_STATUS.md) "Open issues").
