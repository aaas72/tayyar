# Phase 20 Test Report: Code suggestions in PRs

> **Date:** 2026-12-13 · **Scope:** P20-01 – P20-08 ([plan](PHASE_20_IMPLEMENTATION_PLAN.md), [ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072), GitHub issue #7) · **Status:** Approved by the product owner (2026-12-14: "approved, move on to the next one in #20")

## 1. Summary

A reviewer can write a code suggestion in a line comment. A person with write permission can apply this suggestion to the source branch as a commit with one click. Several suggestions can be applied together in one commit.

- **Line range:**
  - In the diff, after pressing a line's `+` button, Shift-clicking another line's `+` button (Shift+Enter on the keyboard) spreads the comment over a range.
  - The range must be in the same section (hunk) and on the same side, at most 50 lines.
  - The server validates this:
    - a different section or side `422 line_range_not_in_diff`;
    - reversed order, a single line or 51 lines `400`.
  - `review_comments.start_line` holds the first line of the range. Replies use the root comment's range.
  - The stored diff fragment (`diff_hunk`) now contains the whole range and at most 3 lines before it. The limit went up from 4,096 to 65,536 characters.
- **Suggestion block:**
  - A single ```` ```suggestion ```` (or `~~~suggestion`) block in the comment counts as a suggestion.
  - The parser is in `@tayyar/shared` (`extractSuggestion`, `splitSuggestion`); the API and the web use the same code.
  - It follows CommonMark fence rules: a `suggestion` inside another code block does not count.
  - If there is more than one block, the suggestion cannot be applied ("many").
  - Only a suggestion written on new-side lines can be applied.
- **"Add a suggestion":** available in the line comment form and the reply form. It puts the current content of the selected lines into a suggestion block. If the content contains three backticks, the fence is opened longer.
- **Display:**
  - The suggestion shows inside the comment as a small diff: changed lines "−", new lines "+".
  - The text before and after the block stays Markdown. All of it is text only.
  - States: open, applied (commit link and applier), outdated (lines changed), on the old side, PR closed, more than one block.
- **Applying:**
  - Endpoint: `POST /api/v1/repos/:ns/:repo/pulls/:number/suggestions/apply` `{comments[1..20], message?, expectedHeadOid}`. Requires `repository.push`; the PR must be open.
  - Freshness of the lines: each suggestion is mapped line by line from the commit it was written on to the PR's head.
    - If a line in the range has changed, `409 suggestion_outdated` (which comments, in the response).
    - If the branch has moved but the lines have not changed, the suggestion is applied at its shifted position.
  - Two suggestions touching the same lines cannot be applied together: `422 suggestions_overlap`.
  - If the file is not UTF-8 text or is too large, `422 suggestion_not_text`.
  - Line endings (LF/CRLF), the newline at the end of the file and the BOM are preserved.
- **Commit:**
  - Written through the same path as browser editing (`WebCommitService`): branch protection, secret scanning, write freeze, CAS with `expectedHeadOid`, post-push jobs (CI, notification, PR event).
  - The author is the person applying. The other people who wrote suggestions are in `Co-authored-by` lines, each once.
  - The default message is "Apply suggestion" or "Apply n suggestions"; the message can be changed.
- **Afterwards (in the same database transaction):**
  - The comment is marked "applied" (`suggestion_applied_*`).
  - The thread is resolved.
  - A `suggestions_applied` event is added to the timeline.
  - The audit record `pull_request.suggestions_applied` is written: paths (at most 20), count, commit. The suggestion content is not in the audit log.
  - The same suggestion a second time is `409 suggestion_applied`.
- **Batch:** "Add suggestion to batch" puts the suggestion into the selected list. The bar at the bottom of the page shows "n selected · Cancel · Commit suggestions (n)"; all of them are applied in one commit.
- **Module:** the new `Suggestions` sublayer is above WebEdit. Since WebEdit already depends on the PullRequests module, this work was not put inside PullRequests. No cycle.
- **Database:**
  - The columns `start_line` and `suggestion_applied_commit_sha`, `suggestion_applied_by_id`, `suggestion_applied_at` were added to the `review_comments` table.
  - CHECKs:
    - range 1 ≤ start < line, at most 50 lines, only on the root;
    - the apply fields all three together.
  - `suggestions_applied` added to the `pull_request_events.type` CHECK. `diff_hunk` limit 65,536.
  - Two migrations.
- **Docs:** DATABASE_DESIGN, SYSTEM_ARCHITECTURE §5.2 (Suggestions sublayer), SECURITY_ARCHITECTURE (code suggestions).

No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 20: parser 7 tests) | 388 | ✅ 388/388 |
| `apps/api` unit (Phase 20: text application 6, range mapping and fragment 2) | 634 | ✅ 634/634 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 20: `suggestions` 6 tests, schema 3 tests, old limit test updated) | 733 | ✅ 731/731, 2 skipped (66 files), second run (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Phase 20: helpers 4, PR page 5) | 449 | ✅ 449/449 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Browser smoke test (development, Chrome; Phase 20 steps added) | 47 steps | ✅ 47/47, 0 CSP violations, fourth run (§4) |
| Browser smoke test (HTTPS staging) | 48 steps | ✅ 48/48, 0 CSP violations, first run |
| `pnpm db:drift`, `pnpm build` | – | ✅ no drift, clean build |
| gitleaks (Phase 20 commits) | – | ✅ no findings |

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| K1 | "Add a suggestion" in a line comment opens a suggestion block with the content of the selected lines (including a range) | Web: ranges 1–3 and 2–3 were selected with Shift+click and Shift+Enter, the lines were highlighted, "Add a suggestion" put the three lines into the block, the review sent `startLine: 1, line: 3`. On the old side Shift does not extend the selection and "Add a suggestion" does not appear. In the reply form, the thread's lines. e2e: different section `422`, reversed, single line and 51 lines `400`; the range and the 3 lines before it were stored. Smoke test: a two-line range, two lines in the block |
| K2 | The suggestion is shown in the comment as a diff of old and new lines, as text only (XSS test) | Web: "−" lines from the thread fragment, "+" lines from the block. `<img onerror>`, `<script>` and `</code>` show as text; no `script` or `img[onerror]` element. The text before the block is Markdown. Smoke test: the `xss.html` lines are text on the "−" side, `window.__xss3` undefined |
| K3 | "Apply suggestion" writes a single commit to the source branch; the message is editable, the default is "Apply suggestion"; the file content is as expected, line endings are preserved | e2e: a single commit, its parent the previous head, message "Apply suggestion", the file's 40 lines in place, only the suggested line changed. The edited message ("Review suggestions") is in the commit. Unit: a CRLF file stays CRLF, a missing newline at the end of the file is not added, mixed line endings are preserved, the BOM is preserved, an empty suggestion deletes the line. Web: default message, request body with head |
| K4 | Several suggestions are applied together in one commit | e2e: two suggestions (one a range reducing three lines to two) in one commit, `applied: 2`. Web: two suggestions added to the batch, bar "2 selected", message "Apply 2 suggestions". Smoke test: the reviewer's two suggestions in one commit from the bar |
| K5 | Only a user with write permission on the source branch can apply (REPORTER `403`, a user who cannot read `404`); branch protection and secret scanning also apply to this commit | e2e: REPORTER `403` (and `canApply: false`), outsider `404`. With a MAINTAINER rule on the source branch, DEVELOPER `403 branch_protected`. A suggestion containing an AWS key `422 secret_detected`, the value not in the response. In both cases head did not change |
| K6 | The commit's author is the person who applied it; the person who wrote the suggestion is in the `Co-authored-by` line | e2e (with `git log`): author DEVELOPER, `Co-authored-by: <owner> <email>` in the body. If a person applies their own suggestion, there is no line |
| K7 | If the lines changed after the suggestion, it shows as "outdated" and applying is refused; if the branch has moved but the lines did not change, it is applied | e2e: a line was added at the top and line 9 changed. Range 5–7 shifted to 6–8 and was applied. The suggestion on line 9 `outdated`, applying together `409 suggestion_outdated` with only that comment's ID; head did not change. A suggestion written as a reply on line 35 was applied shifted to line 36 |
| K8 | An applied suggestion shows "Applied · commit"; the thread is resolved; it cannot be applied twice; there is a timeline event and an audit record (without content) | e2e: `state: applied`, commit and applier; thread resolved, resolver is the applier; second apply `409 suggestion_applied`; event in the timeline; the audit record has repository, number, commit, count and path, no content. Web: "applied · short commit · person", commit link; no apply buttons. Smoke test: two events, threads "resolved", when opened the box shows "applied · commit" |
| K9 | Suggestion writing and applying flow in the smoke test; 0 CSP violations | 47/47 in development, 48/48 on HTTPS staging; 0 CSP violations |

Additional e2e checks: on a closed PR the suggestion is "closed" and applying is `409 pull_request_not_open`; if head differs `409 head_moved`; the same ID twice `400`; non-existent comment `404`; a comment without a suggestion `422 suggestion_missing`; old side `422 suggestion_old_side`; two blocks `422 suggestion_many`; two overlapping suggestions `422 suggestions_overlap`.

## 3. Smoke test steps

ADMIN (the PR's author) writes a suggestion on the PR opened in Phase 6; DEVELOPER is the reviewer.

1. On the Files changed tab, ADMIN pressed the `+` button of line 1 of `xss.html` and Shift-clicked the `+` button of line 2. The form showed "New lines 1–2", and the two lines were highlighted.
2. "Add a suggestion" put the two lines (`<img onerror>` and `<script>`) into the block. The text was replaced with two safe lines and the review was submitted.
3. The suggestion box is below the line: "−" lines as text, "+" lines the new content. The HTML was not rendered.
4. After replying to the thread, DEVELOPER committed with "Apply suggestion" using the default message ("Apply suggestion"). The diff showed the new lines.
5. DEVELOPER wrote one suggestion each on the new lines 1 and 2 and selected both with "Add suggestion to batch". The bar showed "2 selected". A single commit was written with "Commit suggestions (2)" and the message "Apply 2 suggestions".
6. The Conversation tab has two `suggestions_applied` events and three threads resolved by DEVELOPER. When one is opened, the box shows "applied · commit".
7. DEVELOPER approved and merged the PR (the steps of earlier phases passed unchanged).

Screenshots (light and dark theme) were checked: the box, buttons and bottom bar look right.

## 4. Failed runs

**Full e2e:**

1. **First run: 1 failure** (727 passed). The `schema-phase7` test "rejects a long diff fragment" expected a 4,097-character fragment to be refused. Phase 20 deliberately raised this limit to 65,536 (ADR-072). The test was updated to the new limit (65,537). Three tests were added for the range and apply CHECKs.
2. **Second run: 731/731**, 2 skipped.

**Development smoke test:**

1. **First run:** stopped before the batch step. The commit form's label was `Öneri commit'i` ("Suggestion commit"); because the script's `submit` helper put the label into a single-quoted string, the apostrophe broke the selector. The label became "Suggestion commit message" (component, test, script).
2. **Second run:** the batch commit succeeded but the check was wrong. The diff cell's text also includes the `+` sign; the check was fixed.
3. **Third run:** stopped while waiting for the applied suggestion box. Applying resolves the thread; resolved threads start collapsed, so the box was not visible. This is the expected behavior. The script now checks that the threads are resolved, opens one and looks at the box.
4. **Fourth run:** got `429` at the step reusing the activation link. Back-to-back runs hit the authentication rate limit; part of the limit is kept in memory. The API container was restarted.
5. **Fifth run:** 47/47, CSP 0, 0 unexpected console errors.

The two Phase 20 migrations were applied to the smoke database (`tayyar_smoke`). Then the development stack was returned to its normal state.

**HTTPS staging:** during deployment the `migrate` service applied the migrations. In the first run 48/48, 0 CSP violations, 0 unexpected console errors.

## 5. Known limitations and findings

- **No "Add a suggestion" in the comment edit form.** The button is in a new line comment and in a reply. When editing an existing comment, the block can be written by hand.
- **An applied suggestion shows collapsed.** Since applying resolves the thread, the box shows when opened with "Show".
- **Old side.** Suggestions can be written on deleted lines but cannot be applied ("on the old side").
- **The batch list is tied to the page.** The selection resets when the tab changes or the page reloads. At most 20 suggestions can be selected; a 21st is silently not added.
- **Editing after applying.** If an applied suggestion is edited, the "applied" mark remains; the commit does not change.
- **Pre-existing finding (not fixed, from Phase 19):** PR comment email recipients are not filtered by read permission ([PROJECT_STATUS](../PROJECT_STATUS.md) "Open issues").
