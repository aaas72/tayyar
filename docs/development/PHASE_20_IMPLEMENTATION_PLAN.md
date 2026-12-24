# Phase 20: Code Suggestions in PRs Implementation Plan

> **Status:** Complete and approved (2026-12-14: "approved, move on to the next one in #20"; [test report](PHASE_20_TEST_REPORT.md)); plan approved 2026-12-13: "approved, start" · **Date:** 2026-12-13 · **Approval:** Phase 19 approval and "move on to the next one in #20"; appearance ("diff in a box + buttons below"), line range ("a line range can be selected too") and on apply ("resolve it automatically") 2026-12-13

Source: GitHub issue #7, [ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072).

A reviewer writes in a line comment, with a ```` ```suggestion ```` block, how the line (or line range) should look. A person who can write to the source branch commits it with one click via "Apply suggestion"; several suggestions can be applied together in one commit.

## 1. Decisions

| # | Decision | ADR-072 |
|---|---|---|
| 1 | A line comment can be a range (`start_line`, at most 50 lines, same side and same hunk); replies use the root's range | §1 |
| 2 | Suggestion = a single ```` ```suggestion ```` block in the comment; new side only; more than one block cannot be applied | §2 |
| 3 | "Suggested change" box: old lines red, new lines green; "Apply suggestion" and "Add suggestion to batch" below; a bottom bar when batching | §3 |
| 4 | Applying: if the lines changed since the comment, `409 suggestion_outdated`; if not, it is applied at the shifted position; conflict `422`; line endings are preserved | §4 |
| 5 | A single commit via the ADR-067 path: branch protection, secret scanning, CAS, ref events; author is the applier, suggestion authors as `Co-authored-by` | §5 |
| 6 | Permission `repository.push`; open PR; `viewer.canApply` | §6 |
| 7 | When applied, the comment is marked, the thread is resolved automatically, an event goes to the timeline | §7 |
| 8 | `Suggestions` sublayer above WebEdit and PullRequests (no cycle) | §8 |
| 9 | Audit `pull_request.suggestions_applied` (paths, count, commit; no content) | §9 |
| 10 | At most 20 suggestions in a batch; each suggestion is one range of one file | §10 |

## 2. Database

Migration `phase20_suggestions`:

- `review_comments`:
  - `start_line integer NULL`; CHECK: `start_line IS NULL OR (start_line >= 1 AND start_line < line AND line - start_line < 50)`; empty in replies (the range is on the root).
  - `suggestion_applied_commit_sha text NULL`, `suggestion_applied_by_id uuid NULL REFERENCES users ON DELETE RESTRICT`, `suggestion_applied_at timestamptz NULL`; CHECK: all three set or all three empty.
- `suggestions_applied` in the `pull_request_events.type` CHECK list.

## 3. Work items

| ID | Work | Test |
|---|---|---|
| P20-01 | ADR-072, plan; DATABASE_DESIGN (columns), SYSTEM_ARCHITECTURE §5.2 (Suggestions), SECURITY (apply endpoint), roadmap, issue #7 | – |
| P20-02 | Shared: `extractSuggestion` (fence types and lengths, info string exactly `suggestion`, more than one block, empty block, CRLF), range and apply schemas, limits | unit |
| P20-03 | Migration; line comment range: creation validation (both ends in the same hunk and side, 50 lines), `diff_hunk` covers the range, `startLine` and the current range in the read response | e2e: range comment; different hunk, mixed old/new side, 51 lines, reversed order are refused; range shifted after a push |
| P20-04 | Apply core (pure function): applies range replacements to text, preserves LF/CRLF and the final newline, detects conflicts | unit (empty suggestion = deletion, last line, single-line file, CRLF, no trailing newline) |
| P20-05 | `Suggestions` module and endpoint: permission, open PR, CAS, freshness via line mapping, commit (internal entry into WebCommitService: changes + co-author), marking, thread resolution, event, audit; `suggestion` field in the read response (`applicable`, reason, `appliedCommit`, `viewer.canApply`) | e2e: single and batch apply, file content and commit author/co-author, shift on an advanced branch, `409` on a changed line, `409` the second time, conflict `422`, REPORTER `403`, outsider `404`, closed PR, protected branch rule, refusal of a suggestion containing a secret, `head_moved` |
| P20-06 | UI: range selection with Shift in the diff; "Add a suggestion" in the line comment form (opens a block with the content of the selected lines; also in the reply form) | component tests |
| P20-07 | UI: suggestion box (old/new lines as text), "Apply suggestion" (message editable), "Add suggestion to batch", bottom bar, states (applied, outdated, more than one suggestion), error messages; timeline event | component tests (XSS: `<img onerror>` and `</code>` in a suggestion) |
| P20-08 | Smoke test, test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 4. Exit criteria

| # | Criterion |
|---|---|
| K1 | "Add a suggestion" in a line comment opens a suggestion block with the content of the selected lines (including a range) |
| K2 | The suggestion is shown in the comment as a diff of old and new lines, as text only (XSS test) |
| K3 | "Apply suggestion" writes a single commit to the source branch; the message is editable, the default is "Apply suggestion"; the file content is as expected, line endings are preserved |
| K4 | Several suggestions are applied together in one commit |
| K5 | Only a user with write permission on the source branch can apply (REPORTER `403`, a user who cannot read `404`); branch protection and secret scanning also apply to this commit |
| K6 | The commit's author is the person who applied it; the person who wrote the suggestion is in the `Co-authored-by` line |
| K7 | If the lines changed after the suggestion, it shows as "outdated" and applying is refused; if the branch has moved but the lines did not change, it is applied |
| K8 | An applied suggestion shows "Applied · commit"; the thread is resolved; it cannot be applied twice; there is a timeline event and an audit record (without content) |
| K9 | Suggestion writing and applying flow in the smoke test; 0 CSP violations |

## 5. Risks

- **Position mapping cost:** each suggestion needs a diff from the comment's commit to head. The diff limit in ADR-043 §14 applies unchanged; identical file and commit pairs are computed with one diff.
- **Range selection UI:** Shift+click must also be possible with the keyboard (focus the line button and press Shift+Enter). Tried in the component test and the smoke test.
- **Line endings and encoding:** CRLF files, files without a trailing newline and non-UTF-8 files are covered by unit tests; suggestions are not applied to non-UTF-8 files.
- **Internal entry into WebCommitService:** existing web commit behavior must not change; the Phase 16 e2e tests run again in the full run.
