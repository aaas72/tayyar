# Phase 18: Blame View Implementation Plan

> **Status:** Implemented and approved (2026-12-13: "approved, move on to #5") ([test report](PHASE_18_TEST_REPORT.md)); plan approved 2026-12-13: "approved, start" · **Date:** 2026-12-13 · **Approval:** Phase 17 approval and "move on to #4"; block layout ("info column on the left") and switching ("Code | Blame switcher") 2026-12-13
> Related: [ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069) · GitHub issue #4 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §4, §6

With Phase 18, users see who last changed each line of a file and in which commit. Consecutive lines from the same commit are grouped in one block. A block has the author, date, commit subject and a "version before this commit" link.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | URL `/<ns>/<repo>/blame/<ref>/<path>`; `#L<n>` line links work | ADR-069 §1 |
| 2 | New subcommand `blame --porcelain --no-textconv --ignore-revs-file= <commit-oid> -- <path>`; the revision is always a resolved OID, the repository's ignore list is reset | §2 |
| 3 | Text files only; above 1 MiB / 5,000 lines `422 blame_too_large`; above 10 s `503 blame_timeout` | §3 |
| 4 | The result is cached in memory keyed by commit OID + path (64 results / 32 MB) | §4 |
| 5 | `repository.read`, `404` for users who cannot see it; no audit since it is a read | §5 |
| 6 | Info column on the left (date, author, subject, short SHA), age strip (5 shades), "previous version" link; Code \| Blame switcher in the file header | §7, product owner decision |

## 2. API

| Endpoint | Job | Permission |
|---|---|---|
| `GET /v1/repos/:ns/:repo/blame?ref=&path=` | blame: lines, ranges, commit details | `repository.read` (`404`), session or `api:read` token |

Response: `{ commit, path, lines, commits: { <oid>: { author, authorTime, summary, previous, boundary } }, ranges: [{ start, count, commit, originalStart }] }`. Errors: `ref_not_found`, `path_not_found` (404), `not_a_file`, `blame_binary`, `blame_too_large` (422), `blame_timeout` (503).

## 3. Work items

| ID | Work | Test |
|---|---|---|
| P18-01 | ADR-069, plan; GIT_ENGINE §6 row, roadmap, issue #4 | – |
| P18-02 | Shared: blame response schema, limits, age shade calculation | unit |
| P18-03 | `GitReader.blame`: `blame` subcommand (allowlist), porcelain parser (ranges, `previous`, `boundary`, lines with tabs and special characters, empty file), time limit | unit, real `git`: result identical line by line to `git blame --line-porcelain` (multiple authors, moved line, rename, first commit, CRLF, empty lines, Unicode) |
| P18-04 | Blame service and endpoint: ref resolution, path validation, binary/size/line limit, LRU cache, error codes | e2e: permission (`404`), limits, binary, non-existent path/ref, cache (no `git` on the second call), `api:read` token |
| P18-05 | UI: blame page (info column, age strip, previous version link, line links), Code \| Blame switcher in the file header, error messages | component tests (XSS: author name and subject as text; ranges; previous version URL; switcher) |
| P18-06 | Smoke test (blame opens, line link, previous version, unauthorized user `404`), test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 4. Exit criteria

| # | Criterion |
|---|---|
| B1 | The blame result is identical to the `git blame` output (unit test in a real git repository) |
| B2 | Consecutive lines from the same commit are in one block; the block has the author, short SHA (link to the commit page), subject, relative date; age strip |
| B3 | "Version before this commit" opens the blame of the previous revision (also on a renamed path); no link on the first commit |
| B4 | Switching from the file view with the Code \| Blame switcher; `#L<n>` marks the line in blame |
| B5 | A clear message for binary files and files over the limit; time limit overrun `503 blame_timeout`, the server does not hang |
| B6 | A user without read permission gets `404`; an `api:read` token works |
| B7 | Author name, commit subject and lines are shown only as text (XSS test) |
| B8 | Blame flow in the smoke test; 0 CSP violations |

## 5. Risks

- **Long history:** on a file with thousands of commits `git blame` can take seconds. The time limit, process pool and cache protect against this; the user is shown a "try again" message.
- **`.mailmap`:** since git's default applies, the author name in blame can differ from the raw name on the commit page (same behavior as git).
