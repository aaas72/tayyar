# Phase 16: Editing Files in the Browser Implementation Plan

> **Status:** Complete, approved by the product owner (2026-12-13) ([test report](PHASE_16_TEST_REPORT.md)); plan approved 2026-12-13: "approved, you can start coding" · **Date:** 2026-12-13 · **Approval:** Phase 15 approval and "let's continue with whatever is next"; page layout, editor and default commit target 2026-12-13
> Related: [ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067) · GitHub issue #2 · [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) · [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064) · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §7

With Phase 16, users with DEVELOPER or higher create, edit, rename, delete and upload files from the browser without using git commands. Every change becomes a commit in the user's name. Commits can go directly to an unprotected branch; on a protected branch the change goes to a new branch and a pull request is opened. All push rules (permission, branch protection, secret scanning, limits) also apply to web commits.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Edit/Delete in the file view; New file / Upload files in a folder (including an empty repository); moving by changing the path; a multi-file upload is one commit | ADR-067 §1 |
| 2 | Permission `repository.push` (DEVELOPER+); archived, maintenance and disk-full states are refused as for push | §2 |
| 3 | On an unprotected branch the default is a direct commit; on a protected branch only new branch + PR | §3, product owner decision |
| 4 | Commit via `hash-object` + `ls-tree`/`mktree` + `commit-tree` + CAS `update-ref`; no new git subcommand | §4 |
| 5 | If the branch has moved, `409 file_changed` only if the same files changed; otherwise the commit is built on top of the current tree | §5 |
| 6 | Branch rules, protection and secret scanning with the same functions as push, before `update-ref` | §6 |
| 7 | 10 MB per file, 25 MB and 100 files per commit; JSON + base64, endpoint-specific body limit | §8 |
| 8 | Plain editor (no new dependency); "Commit changes…" at the top → `<dialog>` window | §11, product owner decision |

## 2. Data model

No new table. Commits live in Git; audit records in the existing table (`repository.file_committed`, `repository.file_commit_refused`).

## 3. API

| Endpoint | Job | Permission |
|---|---|---|
| `POST /v1/repos/:ns/:repo/commits` | change list (`put` text/base64, `delete`, `move`), `branch`, `baseOid`, message, description, target (`direct` or `{ newBranch, pullRequest }`); response: commit, branch, PR number if any | `repository.push` |
| `GET /v1/repos/:ns/:repo/edit-context?ref=&path=` | for editing: is it a branch, branch tip, is a direct commit allowed (because of protection), suggested branch name, is the file text and its size, line ending | `repository.read` (permissions inside the response) |

Error codes: `file_changed` (409, with the file list), `path_conflict` (409), `path_exists` (409), `path_not_found` (404), `branch_protected` (403, with reason), `branch_exists` (409), `secret_detected` (422, masked findings), `too_large` (413/422), `not_a_branch` (422), `unsupported_entry` (422, symlink/submodule), `repository_archived` (403), `write_freeze` / `storage_full` (503).

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P16-01 | ADR-067, plan; GIT_ENGINE §7, SECURITY (web commit controls), SYSTEM_ARCHITECTURE flow, roadmap, issue #2 | – |
| P16-02 | Shared schemas: path validation, change list, target, limits, edit-context response | schema unit tests (path attack samples) |
| P16-03 | `GitWriter.commitChanges`: writing blobs, building trees bottom-up, mode preservation, symlink/submodule refusal, empty repository, CAS | unit: create/edit/delete/move/multiple/deep folder/empty repository with real `git`; `fsck --strict` |
| P16-04 | Web commit service: permission, archive, write gate, branch rules, protection, concurrency (`baseOid`), secret scanning, new branch + PR, `RefUpdatesService.applied`, audit; body limit | e2e: all acceptance criteria, the same refusal cases as push |
| P16-05 | `edit-context` endpoint and suggested branch name | e2e |
| P16-06 | UI: buttons in the file and folder views, edit page (path, tabs, plain editor, line diff), `<dialog>` commit window, unsaved-changes warning | component tests |
| P16-07 | UI: upload page (drag and drop, folders, list, limit warnings), delete flow, empty repository entry | component tests |
| P16-08 | Smoke test (edit, move, delete, upload, PR on a protected branch, secret refusal, concurrent edit warning, unauthorized user), README, test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 5. Exit criteria

| # | Criterion |
|---|---|
| P1 | A DEVELOPER edits a file and commits it to an unprotected branch; the commit's author is the user, its message is the entered text; only that file changes, the modes of other files are preserved |
| P2 | New file, rename/move, delete and multi-file upload (with folder structure) work as a single commit; the first file can be created in an empty repository |
| P3 | On a protected branch there is no direct commit option and the API refuses it; the new branch + PR flow works |
| P4 | REPORTER/GUEST do not see the buttons and get 403 if they call the API; a user who cannot see the repository gets 404 |
| P5 | A change containing a secret is refused (push rules and marker); the value is in no record; the ref does not change |
| P6 | No editing in an archived repository or during a write freeze |
| P7 | If two people edit the same file, the second does not overwrite but gets a warning; a change to another file does not block saving |
| P8 | A web commit triggers CI and Pages like a push; an open PR's tip is updated |
| P9 | Path attacks (`..`, `.git`, absolute path, NUL, conflict) and limit overruns are refused; the repository is `fsck --strict` clean |
| P10 | Edit, upload, PR and refusal flows in the smoke test; 0 CSP violations; no content in the audit log |

## 6. Risks

| Risk | Mitigation |
|---|---|
| Web commits bypass push rules | The same functions; in e2e each push refusal case is also run against the web endpoint |
| Large requests strain memory | Endpoint-specific stream limit, file and total limits, write pool |
| Line endings or encoding get corrupted | Line endings, BOM and final newline are preserved; invalid UTF-8 does not open in the editor; unit tests |
| Data loss during concurrent edits | File-level comparison with `baseOid` and CAS; e2e |
| Orphaned objects from refused commits | Not attached to a ref; `git maintenance`/`gc` cleans them up |
