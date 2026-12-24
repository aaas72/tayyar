# Phase 18 Test Report: Blame view

> **Date:** 2026-12-13 · **Scope:** P18-01 – P18-06 ([plan](PHASE_18_IMPLEMENTATION_PLAN.md), [ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069), GitHub issue #4) · **Status:** Approved by the product owner (2026-12-13: "approved, move on to #5")

## 1. Summary

For each line of a file, the commit that last changed it can be seen: who, when, with which commit message.

- **UI:**
  - URL: `/<ns>/<repo>/blame/<ref>/<path>`.
  - Text files have a **Code | Blame** switcher in their header. The active segment is bold and outlined.
  - Consecutive lines from the same commit form one block. On the left of the block are the relative date, author, commit subject and short SHA; the subject and SHA go to the commit page.
  - 5-shade age strip: the file's oldest commit is the palest, the newest the darkest.
  - The ↺ link opens the blame of the version before that commit, at the line (`#L<n>`). If the file was renamed it uses the old path; no link on the first commit.
  - `#L<n>` marks the line and scrolls to it. The same hook as the code view is used (`useLineTarget`).
  - On narrow screens the author is hidden and the info column narrows; the page does not overflow sideways.
  - There are Turkish messages for binary, large, timed-out and empty files.
- **API:** `GET /api/v1/repos/:ns/:repo/blame?ref=&path=`.
  - Access: requires `repository.read`; a user who cannot read gets `404`. Also works with an `api:read` token. No audit record (read).
  - Response: `commit`, `path`, `lines`, `commits` (author, time, subject, `previous`, `boundary`), `ranges`. No email address in the response.
  - Limits are checked before git runs. Text files only; binary files `422 blame_binary`, files over 1 MiB or 5000 lines `422 blame_too_large`.
  - Time limit 10 s. If exceeded, the git process is stopped and `503 blame_timeout` is returned.
  - Results are kept in memory (LRU, 64 results / 32 MB). Git runs once for the same commit and path.
- **Git:**
  - Command: `blame --porcelain --no-textconv --ignore-revs-file= <commit-oid> -- <path>`. The revision is always a resolved commit OID; the ref the user typed does not reach git.
  - `GitRunner` disables ignored-line markers for `blame` (`BLAME_HARDENING`).
  - Code that parses the porcelain output was written. It also decodes git's C-quoted paths (`"…\303\274…"`).

**Correction recorded in the ADR:** the `-c blame.ignoreRevsFile=` setting I wrote in ADR-069 does not reset the ignore list in the repository's own configuration. A unit test with real git showed this. The command was changed to `--ignore-revs-file=`. ADR-069, GIT_ENGINE_DESIGN §6 and the plan were updated; the test verifies that the result does not change when a list is defined in the repository.

No migration. No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 18: schema, age shade) | 376 | ✅ 376/376 |
| `apps/api` unit (Phase 18: blame with real git 6 tests) | 626 | ✅ 626/626 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 18: `blame` 4 tests) | 718 | ✅ 716/716, 2 skipped (64 files), third run (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Phase 18: blame view 6; blame URL 1 check) | 433 | ✅ 433/433 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Browser smoke test (development, Chrome; Phase 18 steps added) | 43 steps | ✅ 43/43, 0 CSP violations, fourth run (§4) |
| Browser smoke test (HTTPS staging) | 44 steps | ✅ 44/44, 0 CSP violations, first run |
| `pnpm db:drift`, `pnpm build` | – | ✅ no drift, clean build |
| gitleaks (Phase 18 commits) | – | ✅ no findings |

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| B1 | The blame result is identical to the `git blame` output (unit test in a real git repository) | `git-reader.blame.spec.ts`: in a three-commit repository, for every line the commit, original line number, author, time, subject, `previous` and `boundary` fields and the line content are compared with the `git blame --line-porcelain` output. Rename, BOM, CRLF, tab, emoji, empty line, `<img onerror>` line and quoted path cases are covered. An empty file, an ignore list defined in the repository, timeout and refusal of a non-OID revision are also tested |
| B2 | Consecutive lines from the same commit are in one block; the block has the author, short SHA (link to the commit page), subject, relative date; age strip | Web tests: adjacent ranges merge into one block; subject and short SHA go to the commit page; shades from oldest to newest 0, 2, 4. Smoke test: three blocks from two commits, subjects, and the same shade for the same commit |
| B3 | "Version before this commit" opens the blame of the previous revision (also on a renamed path); no link on the first commit | Unit test: `previous` gives the old path and the quoted path correctly. Web test: the link is `/blame/<previous>/<old path>#L<n>`. Smoke test: ↺ opened the previous version with the line marked; no link on the first commit |
| B4 | Switching from the file view with the Code \| Blame switcher; `#L<n>` marks the line in blame | Web tests: both directions of the switcher, active segment marked, the Code view does not request blame, `#L3` is marked. Smoke test: switched with the switcher; `#L2` marked on a narrow screen |
| B5 | A clear message for binary files and files over the limit; time limit overrun `503 blame_timeout`, the server does not hang | e2e: PNG and a file containing NUL `blame_binary`; 5001 lines and 1 MiB + 1 byte `blame_too_large`; exactly 5000 lines works; directory `not_a_file`; non-existent path and ref `404`; `../` `400`; timeout `503 blame_timeout`, the next request works. Unit: git is stopped at a 1 ms limit (`GitTimeoutError`). Web: messages, no switcher and no blame request for a binary file |
| B6 | A user without read permission gets `404`; an `api:read` token works | e2e: outsider `404`, no session `401`, `api:read` token `200`. Smoke test: DEVELOPER was refused on ADMIN's repository on the page and in the API |
| B7 | Author name, commit subject and lines are shown only as text (XSS test) | Web test: `<img onerror>` in the subject and in a line stays as text, no `img`/`script` in the DOM. Smoke test: the `<img onerror>` line in the previous version is text, `window.__xss17` undefined. e2e: subject and line are returned as is, no `@` in the response |
| B8 | Blame flow in the smoke test; 0 CSP violations | 43/43 in development, 44/44 on HTTPS staging; 0 CSP violations |

## 3. Smoke test steps

The blame steps use Phase 17's search repository. After two pushes, lines 1 and 3 of the file `useOturum.ts` come from the commit `Oturum kancası` ("Session hook"), line 2 from the commit `Kanca değişti` ("Hook changed").

1. The Code | Blame switcher showed on the file page; "Blame" was clicked.
2. Three blocks came from two commits: subjects correct, blocks of the same commit in the same shade, ↺ only on the later commit.
3. The previous version opened with ↺: line marked, `<img onerror>` line as text, a single block, no ↺ on the first commit.
4. `#L2` was marked on a narrow screen, the page did not overflow sideways.
5. DEVELOPER saw "Repository not found, or you do not have access to it." on the same blame page; the API returned `404`.

Screenshots (light and dark theme, desktop and narrow screen) showed two visual bugs. The tests did not catch them; both were fixed:

1. The oldest shade was `--heat-0`. This color is the calendar's "no contributions" color and almost the same as the page background, so the strip was not visible on old lines. The oldest shade is now a pale `--heat-1`.
2. On the blame page the gray "Code" segment looked pressed. The active segment is now bold and outlined.

## 4. Failed runs

**Full e2e:** the counts are from the third run.

1. **First run: 4 failures** (712 passed). The `alerts` (3) and `pages-build` (1) tests exceeded the 5 s limit. The two files passed 20/20 on their own; the blame tests also passed in this run.
2. **Second run: 1 failure** (715 passed). `alerts` again.
   - **Cause:** every alert change queues an email to every active ADMIN in the test database. e2e users are never deleted and 1,048 active ADMINs had piled up in the database. Even on its own the slowest test takes 3.3 s; under the load of the full suite it exceeds 5 s. The number grows with every run.
   - **Fix:** the test limit of the `alerts` file was set to 30 s, with the reason in a comment. None of the checks changed.
   - **The root cause remains an open issue:** growth of the test database ([PROJECT_STATUS](../PROJECT_STATUS.md) "Open issues").
3. **Third run: 716/716**, 2 skipped.

`pages-build` timed out only once, in the first run; it was not touched.

**Development smoke test:** the counts are from the fourth run.

1. **First run:** stopped after 3 steps. The screenshot folder did not exist and the script does not create it; not a product bug.
2. **Second run:** stopped at step 4 while waiting for the invitation email.
   - **Cause:** the sender in the API runs every 15 s; the script also waited exactly 15 s for the email. In this run the invitation entered the queue 0.9 s after one sender round and waited a full round (entered the queue at 18:00:40.9, reached Mailpit at 18:00:55.9). This race existed in the script before Phase 18 too.
   - **Fix:** the script now waits 30 s.
3. **Third run:** 43/43, CSP 0. The screenshots showed the two visual bugs in §3.
4. **Fourth run:** after the fixes 43/43, CSP 0, 0 unexpected console errors. Screenshots were checked.

**HTTPS staging:** deployed after the fixes. No migration. In the first run 44/44, 0 CSP violations, 0 unexpected console errors.

## 5. Known limitations

- **Text files only.** No blame for binary files and files over 1 MiB or 5000 lines; a message is shown.
- **Line tracking is git's default.** Moving lines between files (`-C`, `-M`) is not tracked. File renames are tracked.
- **The line of the ↺ link is approximate.** The link uses the line's number in that commit; in the previous version the line may be elsewhere.
- **The cache is in process memory.** It is emptied when the API restarts. Since the result does not change for a commit and path, it never goes stale.
- **Mailmap.** Author names are mapped with `.mailmap` like git's default; they are not linked to a Tayyar user account.
