# Phase 16 Test Report: Editing and uploading files in the browser

> **Date:** 2026-12-13 · **Scope:** P16-01 – P16-08 ([plan](PHASE_16_IMPLEMENTATION_PLAN.md), [ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067), GitHub issue #2) · **Status:** Approved by the product owner (2026-12-13)

## 1. Summary

A person with push permission can make small changes in the browser without cloning. Every save becomes a single commit in the user's name.

- **In the file view:**
  - **Edit** (pencil): a plain editor with line numbers (no dependency added), **Preview** for Markdown, a **Changes** tab with its own line diff. This diff is drawn with the existing diff view.
  - Changing the path at the top renames or moves the file.
  - **Delete** (trash can).
- **In the folder view:** *Create new file* and *Upload files* in the **Add file ▾** menu.
  - Uploading works by drag and drop or by choosing files or a folder; the folder structure is preserved.
  - The list comes with limit warnings.
  - An empty repository offers both buttons on its first page.
- **Commit window:** the **Commit changes…** button opens the browser's own `<dialog>` element.
  - Fields: message (with a suggestion), description, target.
  - Target options: the branch directly, or a new branch (`<user>-patch-<n>`) + pull request.
  - On a protected branch the direct option is disabled and the reason is shown.
  - With unsaved changes, the user is asked before leaving the page.
- **API:**
  - `POST /api/v1/repos/:ns/:repo/commits` and `GET …/edit-context`.
  - Checks use the same functions as push: `repository.push`, archive, write freeze and disk full, branch protection (`protectionRefusal`), secret scanning (before the ref changes).
  - Writing: `GitWriter.commitChanges` (`hash-object`, bottom-up `ls-tree`/`mktree` only for changed directories, `commit-tree`). Then `update-ref` with CAS.
  - After the commit `RefUpdatesService.applied` runs: CI, Pages, open PR tip, notification.
  - Audit `repository.file_committed` / `repository.file_commit_refused`: paths are recorded, content is not.
  - No new git subcommand was added.
- **Concurrency:** the request carries the branch tip from when the editor was opened (`baseOid`).
  - If the branch has moved, only the paths this commit touches (including the source in a move) are checked.
  - If those changed, `409 file_changed` is returned, the paths are listed and nothing is overwritten.
  - Changes to other files are not an obstacle.
- **Limits:**
  - 10 MB per file, 25 MB and 100 files per commit (`WEB_COMMIT_*`).
  - Only the commit endpoint reads a body of up to 40 MB, with its own stream-counted body limit (Nginx is also 40 MB on this path). A request without a session or token stays at the default 100 KB limit.
  - CRLF and BOM are preserved in text files. Binary files, symlinks and submodules cannot be edited; a binary file can be replaced by upload.

No migration. No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 16: writable path rules and attack samples, commit request, line endings/BOM, message suggestions) | 366 | ✅ 366/366 |
| `apps/api` unit (Phase 16: `commitChanges` with real `git`: edit, create, deep folder, binary, delete, emptied folder, move and mode, refusal cases, no changes, empty repository; `fsck --strict`) | 609 | ✅ 609/609 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 16: `web-edit` 11 tests, publishing to Pages 1 test in a separate serial file) | 704 | ✅ 702/702, 2 skipped (62 files) |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/web` (Phase 16: editor, commit window, upload, delete 12; buttons in the repository view 1; line diff, URLs, error messages, base64 5) | 407 | ✅ 407/407 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Nginx configuration (`nginx -t`, the 40 MB limit of the commit path) | – | ✅ |
| Browser smoke test (development, Chrome; Phase 16 steps added) | 39 steps | ✅ 39/39, 0 CSP violations |
| Browser smoke test (HTTPS staging) | 40 steps | ✅ 40/40, 0 CSP violations |
| `pnpm db:drift`, `pnpm build` | – | ✅ no drift, clean build |
| gitleaks (Phase 16 commits) | – | ✅ no findings |

**Smoke test notes:**

- The development stack (`localhost:8080`) was run connected to the smoke test's own database (`tayyar_smoke`). Development data was not touched.
- Phase 16 steps:
  - A new file was opened in a folder that did not exist yet; the XSS attempt inside it stayed as text.
  - The line diff showed during editing.
  - While editing was in progress, someone else pushed the same file: the save was refused and the other change was kept. After reloading, the save went through.
  - A binary file was uploaded; `/raw` returned the same bytes. The file was deleted from its own page.
  - A file containing a key was refused with `anahtar.js:1 · AWS access key · AKIA…`. The value appeared nowhere on the page except in the user's own text box.
  - On protected `main` only the new branch option was available; saving led to the PR page.
  - The audit log had paths, no content.
  - A DEVELOPER who cannot read the repository saw "not found" in the editor; the commit endpoint returned 404 to them.
- **Two product bugs found by the smoke test** (both fixed and pinned with tests):
  1. Opening "New file" in a non-existent folder made `edit-context` return `404 path_not_found`; a new file must be able to create a new folder. It now returns `file: null` and the editor for a non-existent file says so.
  2. Next.js (`cacheComponents`) keeps visited pages hidden in the DOM. An editor returned to could show the old form even if the branch had moved. The editor and upload page are now keyed by branch tip and path; if the branch has moved, the form starts over.
- Issues with the script itself:
  - It was typing into the editor on the hidden page; the Phase 16 steps now only look at elements visible on screen.
  - The 409/422 responses of deliberately refused commits, and the browser blocking the "unsaved changes" prompt during scripted navigation, were separated out as expected errors.
  - A headless Chrome process left over from an earlier run was closed.
- The first full e2e run ran at the same time as a Docker image build. Five tests hit the 5 s timeout (alerts, ci-trigger, pages-build). On their own they passed 29/29.
- A full run without load produced one test failure: `web-edit`'s Pages check ran the build queue at the same time as the `pages-build` test, and the queue is global. This check was moved to a serial file that runs on its own (`web-edit-pages.serial.e2e-spec.ts`); the count above is from the next clean full run.

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| P1 | A DEVELOPER edits a file and commits it to an unprotected branch; the commit's author is the user, its message is the entered text; only that file changes, the modes of other files are preserved | e2e `web-edit` P1 (author, parent commit, message and description; other entries unchanged, `run.sh` 100755); unit `commitChanges` (symlink, submodule, subdirectories unchanged); web component test (CRLF and BOM written back); smoke test |
| P2 | New file, rename/move, delete and multi-file upload (with folder structure) work as a single commit; the first file can be created in an empty repository | e2e P2 (all four in one commit; binary content byte-identical; first commit and `HEAD` in an empty repository); unit (emptied folder is removed, mode preserved on move); web component tests (upload base64, folder prefix); smoke test (file in a new folder, upload, delete) |
| P3 | On a protected branch there is no direct commit option and the API refuses it; the new branch + PR flow works | e2e P3 (`edit-context` `directBlocked: pull_request_required`; direct `403 branch_protected`, branch unchanged; new branch and PR; taken name `409`; new branch with a protected name `push_role`); web component test (option disabled, reason shown, goes to the PR); smoke test |
| P4 | REPORTER/GUEST do not see the buttons and get 403 if they call the API; a user who cannot see the repository gets 404 | e2e P4 (REPORTER `403`, outsider `404`, `api:read` token `403`, `api:write` token works); web component test (no button for a reader, on a tag or in an archived repository); smoke test (DEVELOPER sees "not found" in the editor of a repository they cannot see, API `404`) |
| P5 | A change containing a secret is refused (push rules and marker); the value is in no record; the ref does not change | e2e P5 (`422 secret_detected`, masked preview; no value in the response or audit; branch unchanged; `tayyar:allow-secret` passes); web component test (findings list); smoke test |
| P6 | No editing in an archived repository or during a write freeze | e2e P6 (`403` and `canCommit: false` when archived; `503 write_freeze` during a freeze); web component test (no button in an archived repository) |
| P7 | If two people edit the same file, the second does not overwrite but gets a warning; a change to another file does not block saving | e2e P7 (`409 file_changed` and paths; the source counts in a move; saving another file goes through and both changes remain); web component test (warning, text is not lost); smoke test (a real push in between) |
| P8 | A web commit triggers CI and Pages like a push; an open PR's tip is updated | e2e P8 (a commit of `.tayyar/ci.yml` started a `PUSH` run; in the serial e2e a browser commit queued a Pages build and the published `index.html` had the new content; the open PR's `headSha` and `refs/pull/<n>/head` are the new commit) |
| P9 | Path attacks (`..`, `.git`, absolute path, NUL, conflict) and limit overruns are refused; the repository is `fsck --strict` clean | shared unit (attack samples); e2e P9 (`400` paths, two changes to the same path, invalid `baseOid`; `path_conflict`, `path_not_found`, `path_exists`, `unsupported_entry`, `invalid_content`, `no_changes`; file/total/count and request body `413`; branch unchanged; `fsck --strict`); unit `commitChanges` `fsck --strict` in every test |
| P10 | Edit, upload, PR and refusal flows in the smoke test; 0 CSP violations; no content in the audit log | smoke test 39/39 in development, 40/40 on HTTPS staging; 0 CSP violations; the audit log has paths, no content |

## 3. Known limitations

- **The editor is plain:** no syntax highlighting, search/replace or auto-indent. The Tab key moves focus (accessibility); indentation is typed with spaces.
- **The concurrency warning does not merge.** If the same file changed, the user must copy their text and reload the page. This was chosen deliberately in ADR-067 §5.
- **Mixed line endings:** a file containing both CRLF and LF becomes all CRLF when saved.
- **Large jobs should be done with a clone:** anything above the limits, editing binary files, symlinks and submodules cannot be done in the browser.
- **A commit is at most 25 MB and 100 files.** The Nginx limit (40 MB) and `WEB_COMMIT_MAX_BYTES` must be raised together (documented in the README).
