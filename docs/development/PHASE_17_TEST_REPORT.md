# Phase 17 Test Report: Code search

> **Date:** 2026-12-13 · **Scope:** P17-01 – P17-10 ([plan](PHASE_17_IMPLEMENTATION_PLAN.md), [ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068), GitHub issue #3) · **Status:** Approved by the product owner (2026-12-13: "approved, move on to #4")

## 1. Summary

Users can search the code on the default branch of the repositories they can access. Search works inside one repository or across all repositories they are a member of; results show the file, line and highlighted match.

- **UI:**
  - **Search box in the top bar:** opened with the `/` key.
    - Inside a repository the list order is: "<term> — in this repository", "<term> — all repositories", the first 5 files whose names match.
    - On screens narrower than 768 pixels there is a magnifier instead of the box. The `/` key opens the search page with the repository scope.
  - **Results page `/search`:**
    - Repository and language filters on the left, with counts. Clicking one adds or removes a `repo:` or `lang:` qualifier.
    - File cards on the right: matching lines are shown with the line before and after, the match is highlighted with `<mark>`. Content is always rendered as text.
    - The line number goes to that line in the file; the line is highlighted and scrolled into view.
    - **Aa** button (`case:yes`), pagination, "indexing" and "partial index" notes, Turkish error messages.
  - **Go to file:** a button and the `t` shortcut on the repository code page. It filters the paths of the shown branch, tag or commit as you type; independent of the index.
  - **Administrator system page:** "Code search" card.
    - Counts of indexed, queued and failed repositories, file count, disk space used, failure reasons.
    - The **Rebuild index** button only for ADMIN.
    - If search is off, the card says so; the search box is hidden too. The UI learns this from the `features.codeSearch` field in the session response.
- **API:**
  - `GET /api/v1/search/code`: global search. Also works with an `api:read` token.
  - `GET /api/v1/repos/:ns/:repo/search/code` and `…/paths?ref=`: require `repository.read`.
  - `GET /api/v1/admin/code-search` (ADMIN, AUDITOR) and `POST …/rebuild` (ADMIN, audit `code_search.rebuild_requested`).
  - **Access:** the repository IDs in scope are found with a Prisma filter on every query. In global search these are the memberships (including ADMIN/AUDITOR); inside a repository `repository.read`. There is no other copy of permissions in the index.
  - **Query:** a single, parameterized SQL. Terms are escaped for `LIKE`. If the `statement_timeout` limit (5 s) is exceeded, `503 search_timeout` is returned.
- **Index:**
  - `code_search_files` and the queue table `code_search_repos` on PostgreSQL `pg_trgm` (GIN).
  - The indexer lists the default branch with `ls-tree`, compares blob OIDs with those in the index and reads only changed files with `cat-file --batch`.
  - Push, web commit, merge, repository creation and default branch change queue the repository. The job runs every few seconds; it also scans for gaps every 10 minutes.
  - Not indexed: binary, large, minified, vendor, lock, `.env` and key files. If the repository limits are exceeded, the index is marked "partial".
  - Index data is not backed up; it is rebuilt from scratch after a restore.
- **Measurement script `scripts/code-search-bench.mjs`:** generates synthetic code from a fixed seed, pushes it via the API and git, waits for the index, measures p50/p95 per query. No real data; runs only on a local installation.

Migration: `20261213160000_phase17_code_search` (`pg_trgm` extension, two tables, CHECK constraints). No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 17: query language, excluded paths, languages, schemas) | 374 | ✅ 374/374 |
| `apps/api` unit (Phase 17: indexable text, highlight fragments, timeout → `503`, administrator endpoint scope) | 619 | ✅ 619/619 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 17: `code-search` 10 tests) | 714 | ✅ 712/712, 2 skipped (63 files) |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/web` (Phase 17: URLs, qualifiers, highlighting, file filtering 5; results page 6; search box 4; go to file 2; line marker 1; administrator card 1; top bar 1) | 427 | ✅ 427/427 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Browser smoke test (development, Chrome; Phase 17 steps added) | 41 steps | ✅ 41/41, 0 CSP violations |
| Browser smoke test (HTTPS staging) | 42 steps | ✅ 42/42, 0 CSP violations |
| Performance (staging, 100 repositories / 1 GB synthetic code) | 320 requests | ✅ p95 972 ms (target < 2000 ms) |
| `pnpm db:drift`, `pnpm build` | – | ✅ no drift, clean build |
| gitleaks (Phase 17 commits) | – | ✅ no findings |

## 2. Performance measurement (S9)

Measured on staging (HTTPS, through Nginx):

- **Data:** 100 repositories owned by ADMIN, each ~10 MB and ~1270 files. In total 126,960 files, 1000 MB of text. The code was generated from a fixed seed: TypeScript, Python, Go, Java, Markdown and SQL patterns, made-up words.
- **Indexing:** kept pace with pushing. 10 s after the last push all 123 repositories were ready (the 100 measurement repositories and the older repositories on staging).
- **On disk:** 669 MB in total.
  - TOAST-compressed content ~500 MB.
  - Indexes 146 MB: content trigram index 121 MB, path trigram index 15 MB.
- **Queries:** each was run 20 times in sequence; times were measured from the client.

| Query | Results | p50 | p95 |
|---|---|---|---|
| frequent word (in every file) | 1000+ | 165 ms | 195 ms |
| medium frequency | 1000+ | 189 ms | 202 ms |
| infrequent word | 1000+ | 998 ms | 1083 ms |
| rare (3 files per repository) | 294 | 28 ms | 31 ms |
| very rare | 3 | 6 ms | 9 ms |
| in a single file | 1 | 5 ms | 5 ms |
| two words | 1000+ | 782 ms | 907 ms |
| exact phrase (`"return false"`) | 1000+ | 80 ms | 85 ms |
| frequent + `ext:py` | 1000+ | 563 ms | 608 ms |
| medium + `lang:go` | 1000+ | 172 ms | 178 ms |
| frequent + `path:docs/` | 1000+ | 143 ms | 146 ms |
| `case:yes` | 1000+ | 154 ms | 156 ms |
| `repo:` qualifier | 1000+ | 148 ms | 152 ms |
| short term inside a repository (2 letters) | 1000+ | 141 ms | 150 ms |
| no results | 0 | 4 ms | 8 ms |
| page 2 | 1000+ | 139 ms | 141 ms |
| **Total (320 requests)** | | **147 ms** | **972 ms** |

**Bug found by the measurement and its fix:** in the first measurement a frequent word exceeded the 5 s limit and returned `503`.

- **Cause:** the page query sorted all 127 thousand matching files; to do so it read the whole index.
- **Fix:** the page is now sorted among the first 1001 matches found. If the count exceeds 1000, the first 1001 matches with the term in their path are also added to this set and come first. Content is read only for the 20 files shown.
- **Visible effect:** the count and facet filters were already computed from the first 1001 matches and showed "1000+"; no difference in the UI.
- **Record:** written to ADR-068 §7. An e2e test verifies that a file outside the first 1001 but with the term in its path comes first.

**Limits of the measurement:**

- **Narrow synthetic vocabulary:** the words were generated from 24 syllables. Real code has many more distinct trigrams. So the trigram index is probably larger (ADR risk: 2–3 times the code), and "infrequent word" type queries are probably faster.
- **Single user:** requests were sent in sequence. Concurrent user load was not measured.

## 3. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| S1 | Search inside a repository and across all repositories shows the file, line and highlighted match; the line number goes to that line in the file | e2e S1 (path, lines 3–5, highlight range, language, facet counts, file with the term in its path first); web component tests (card, `<mark>`, line link `#L4`, line marker and scrolling); smoke test (result, line link marked the line) |
| S2 | A user sees results only from repositories they are a member of (global) or can read (in this repository); ADMIN/AUDITOR see only their memberships in global search; `404` on a repository they cannot see; results disappear immediately when membership is removed | e2e S2 (no foreign repository; `repo:` does not widen the scope; ADMIN/AUDITOR empty globally, see results inside a repository; adding and removing a collaborator changes results immediately; `404`); smoke test (DEVELOPER does not see ADMIN's repository in the results; search and file list `404`) |
| S3 | A deleted repository and the repositories of a deleted project are in no results; an archived repository is searched | e2e S3 (archived is searched; deleted is gone immediately; the scan deletes its rows; the deleted project's repository is not in global or in-repository search) |
| S4 | After a push, web commit and merge, content is searchable within 1 min; a deleted file drops out of the results; a force push is indexed correctly | e2e S4 (web commit, deletion, force push with unrelated history, merged PR, default branch change queue the repository and the index follows the new tree; a feature branch push does not touch the index); smoke test (the second push was searchable within seconds, old content dropped out); in the staging measurement the index kept pace with pushing |
| S5 | Binary, large, minified, `node_modules`, lock and `.env`/key files are not indexed; a partial index is indicated when the repository limit is exceeded | e2e S5; shared unit (`excludedByPath`); API unit (NUL, invalid UTF-8, long line, BOM) |
| S6 | Quotes, `-`, `*`, `%`, `_`, `\`, `;` and SQL/command-like terms are searched as text; no raw SQL (lint), time limit overrun `503` | e2e S6 (`100%`, `a_b`, `C:\temp\…`, `'; DROP TABLE users; --` as text; short term `400` globally, works inside a repository); the `statement_timeout` error is recognized on real PostgreSQL (e2e); unit (timeout `503 search_timeout`); `pnpm lint` (`$queryRawUnsafe` forbidden) |
| S7 | Qualifiers (`repo:`, `path:`, `ext:`, `lang:`, `case:yes`), pagination, the 1000 limit and facet counts are correct | e2e S7 (every qualifier; `case:yes`; `1000+` on 1006 rows, page 2, page 51 `400`, facet 1001; a file with the term in its path comes first even if it is outside the first 1001); web component tests (filter links add and remove the qualifier, Aa) |
| S8 | Go to file works on every branch; the `t` shortcut opens it | e2e S8 (branch, commit OID, non-existent ref `404`, `ref:path` `404`, outsider `404`); web component test (`t`, filtering, Enter, error); smoke test |
| S9 | Global search p95 < 2 s on 100 repositories / 1 GB of synthetic code (staging measurement) | §2: p95 972 ms, p50 147 ms, 320 requests |
| S10 | Search flows in the smoke test; 0 CSP violations; searches are not in the audit log or the logs, rebuilds are in the audit log | smoke test 41/41 in development, 42/42 on HTTPS staging; 0 CSP violations; e2e S10 (search terms not in the audit log, `code_search.rebuild_requested` recorded with scope, AUDITOR reads but cannot rebuild) |

## 4. Smoke test notes

- The development stack (`localhost:8080`) was run connected to the smoke test's own database (`tayyar_smoke`). The Phase 17 migration had not been applied to this database; it was applied on the first attempt.
- Phase 17 steps:
  1. ADMIN created a repository in their own namespace and pushed a file containing a made-up word with git.
  2. On a narrow screen `/` opened the search page with the repository scope.
  3. At desktop width `/` focused the box. The list showed the "in this repository" and "all repositories" options.
  4. The word was highlighted in the result. The `<img onerror>` in the file stayed as text.
  5. Facet filters showed across all repositories.
  6. The line link opened the file and marked the line.
  7. The second push was searchable within seconds; old content dropped out of the results.
  8. A file was found and opened with `t`.
  9. The administrator card showed.
  10. DEVELOPER did not see this repository in the results; the API returned `404`.
- **Two product bugs found by the smoke test** (both fixed and pinned with tests):
  1. On screens narrower than 768 pixels the box is hidden, so `/` focused an invisible field. It now opens the search page with the repository scope; the magnifier link also keeps the scope.
  2. Next.js changes the URL with `pushState` during client-side navigation; CSS `:target` does not see this. A line reached from a search result was not highlighted. The line is now marked from `location.hash`.
- **A bug left over from Phase 16 was also found in the Phase 17 tests:** the first commit made from the browser left an empty repository marked "empty" (`is_empty`, `pushed_at` were not updated). So for the first file added to an empty repository from the web, "Go to file" returned `404`. Fixed, and a check was added to the `web-edit` e2e test.
- **HTTPS staging:** in the first run all 42 steps passed, 0 CSP violations. But there were two unexpected console lines: during logout, Next.js's background RSC request for `/login?next=…` was cut off with `net::ERR_FAILED` and Next.js fell back to a normal page load. It looks like a request cut short by the page transition; not a product bug. On the rerun 42/42, 0 unexpected errors.

**Full e2e runs:** the counts are from the third run.

1. **First run: 13 failures.**
   - 8 were code search tests. All e2e test applications share the same database but each has its own Git storage. Another application with code search enabled tried to index this file's repositories, could not find them on disk and marked the repository "failed". In production there is one application and one storage, so this only happens in tests. Code search is now off by default in test applications; the code search file turns it on itself.
   - 1 was a real gap: the scheduler test lists the registered jobs and did not recognize the new `code-search-index` job. A check was added that verifies this job is registered when code search is on.
   - The remaining 4 (alerts timeout, access race test) passed on their own. Load-related timeouts also seen in Phase 16.
2. **Second run: 4 failures.**
   - S4 exceeded the 5 s test limit under load. Because the interrupted indexing kept the repositories leased, S5 and S10 waited and gave up. The limit for code search tests was set to 60 s. The indexing helper now waits at short intervals for a leased repository.
   - The 4th failure was in `ci-api` (the known bug below).
3. **Third run: 712/712.**

**A bug left over from Phase 12, found in this phase (not fixed):** the jobs of a CI run are sorted by `created_at`. This value is `now()`, i.e. the transaction start; it is the same for all jobs of the same run. So the order depends on the order the database returns. In the second e2e run the `ci-api` test found `lint` before `build`; the test passes on its own. The permanent fix is to add an order column to jobs (migration). Since it is outside Phase 17's scope, it was written to the open issues.

## 5. Known limitations

- **Only the default branch is searched.** Other branches and history are not searched; "Go to file" works on every branch.
- **Plain text search.** No regular expression, symbol or definition search. Every term must appear somewhere in the file; line proximity is not considered.
- **In global search every term must be at least 3 characters.** Required for the trigram index; short terms can be searched inside a repository.
- **When results exceed 1000, the order is approximate.** Sorting is done among the first 1001 matches found and those with the term in their path (§2).
- **The index takes disk space.** For real code expect 2–3 times the code size. The card on the system page shows the size; `CODE_SEARCH_ENABLED=false` stops indexing.
- **ADMIN and AUDITOR see only their memberships in global search** (product owner decision). They can search other repositories from inside the repository.
