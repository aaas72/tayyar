# Phase 21: CODEOWNERS Implementation Plan

> **Status:** Implemented and approved (2026-12-14: "approved, move on to the next one in #20"; [test report](PHASE_21_TEST_REPORT.md)); plan approved 2026-12-14: "approved, start" · **Date:** 2026-12-14 · **Approval:** Phase 20 approval and "move on to the next one in #20"; approval rule ("one of its owners for each file"), if the author is the only owner ("don't require owner approval for that file"), display ("label in the file header", "warning box above the file") 2026-12-14

Source: GitHub issue #8, [ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073).

The `CODEOWNERS` file in a repository says "these people own this folder". The owners are added automatically as reviewers to PRs that touch these files. On a protected branch, approval from one of the owners of every changed file can optionally be required.

## 1. Decisions

| # | Decision | ADR-073 |
|---|---|---|
| 1 | File: `.tayyar/CODEOWNERS`, `.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS` (the first found); at most 64 KiB and 2,000 lines | §1 |
| 2 | GitHub-compatible patterns, the last matching line wins; usernames only; `!`, `[ ]`, teams and email are line errors | §2 |
| 3 | The target branch's `CODEOWNERS` is authoritative; a PR cannot loosen its own rule; for a moved file both paths count | §3 |
| 4 | Valid owner: active and with the `review.approve` permission; others are not added, their approval is not required, they are shown as errors | §4 |
| 5 | When a PR is opened, on a new commit and on "ready for review", the owners become reviewers (except the author, `is_code_owner`); they are not removed | §5 |
| 6 | Rule "Require approval from code owners": one of its owners for each file; not required if there is no owner other than the author; if missing `409 merge_blocked` (`code_owners`) | §6 |
| 7 | "Code owners: …" in the changed files header; "code owner" in the reviewer list; a warning box at the top of the `CODEOWNERS` view; an option in the protection form | §7 |
| 8 | `GET …/pulls/:number/code-owners`, `GET …/code-owners?ref=`; `PullRequirements.codeOwners` | §8 |
| 9 | Audit `pull_request.code_owners_requested`; the protection rule record with the new field | §9 |
| 10 | Cache (LRU); at most 3,000 changed files, more blocks the merge with the reason | §10 |

## 2. Database

Migration `phase21_code_owners`:

- `protected_branches.require_code_owner_review boolean NOT NULL DEFAULT false`.
- `pull_request_reviewers.is_code_owner boolean NOT NULL DEFAULT false`.
- `code_owners_requested` in the `pull_request_events.type` CHECK list.

## 3. Work items

| ID | Work | Test |
|---|---|---|
| P21-01 | ADR-073, plan; DATABASE_DESIGN (columns, event), SYSTEM_ARCHITECTURE (code ownership flow), SECURITY (target branch version, access), GIT_ENGINE (reading changed paths), roadmap, issue #8 | – |
| P21-02 | Shared: `parseCodeOwners` (line errors, limits), `ownersOf(path)` (gitignore rules, last match); schemas (`PullCodeOwners`, `CodeOwnersFile`, protection field, `PullRequirements.codeOwners`) | unit: table tests with the examples in the GitHub docs (root anchoring, folder, `*`, `**`, `?`, depth, last match, line without owners, `\#`, invalid ones) |
| P21-03 | Migration; `GitReader.changedPaths` (merge base → head, `-z`, both paths for moved files); `CodeOwnersService`: finding and reading the file from the target branch, cache, valid owners | unit; e2e: file locations and priority, size limit |
| P21-04 | Automatic reviewer: PR opened, push (ref events), "ready for review"; notification, event, audit; people without access and the author are not added; limit | e2e: added on open and on push, not added on a draft, user without access, author, no duplicates, whether a removed person is added back (on the same head) |
| P21-05 | Required owner approval: protection rule field (API and validation), merge condition, `409 merge_blocked` `code_owners` and the missing groups; `GET …/pulls/:number/code-owners`; `GET …/code-owners?ref=` | e2e: without approval `409` and missing names, one owner's approval is enough, a stale approval does not count, author the only owner → not required, a `CODEOWNERS` change in the PR cannot loosen the rule, a user who cannot read `404` |
| P21-06 | UI: owner label in the changed files header, "code owner" in the reviewer list, missing owners in the merge box, option in the protection form, timeline event | component tests |
| P21-07 | UI: warning box in the `CODEOWNERS` file view (link to the line number) | component tests (XSS: `<img onerror>` in a pattern and a username) |
| P21-08 | Smoke test, test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 4. Exit criteria

| # | Criterion |
|---|---|
| T1 | Pattern matching gives the same result as the GitHub rules (the last matching line wins); table-based unit tests |
| T2 | When a PR is opened and when a new commit arrives, the owners of the changed files are added as reviewers; the author and users without access to the repository are not added |
| T3 | With the rule on, a merge without code owner approval is refused with `409 merge_blocked` and the missing owners are listed by name; approval from one of the owners of each file is enough |
| T4 | `CODEOWNERS` is read from the version on the target branch; a `CODEOWNERS` changed by the PR cannot loosen the rule |
| T5 | For a file whose only owner is the author, owner approval is not required; the general approval rule still applies |
| T6 | The file's owners and approval status are visible on the Files changed tab |
| T7 | In the `CODEOWNERS` view, invalid lines and users are listed with line numbers; as text (XSS test) |
| T8 | Permission: a user who cannot read gets `404`; there is an audit record, with no file content in the metadata |
| T9 | Code owner flow in the smoke test; 0 CSP violations |

## 5. Out of scope

- Team/group ownership (`@project/team`) and ownership by email.
- Showing owners in the file list (on the code page).
- Automatic review requests on a draft PR (requested when it is ready).
