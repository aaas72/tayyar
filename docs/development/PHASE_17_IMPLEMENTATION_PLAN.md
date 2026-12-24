# Phase 17: Code Search Implementation Plan

> **Status:** Approved (2026-12-13: "start on code search"); implemented, test report: [PHASE_17_TEST_REPORT](PHASE_17_TEST_REPORT.md); approved by the product owner (2026-12-13) · **Date:** 2026-12-13 · **Approval:** Phase 16 approval and "move on to #3"; architecture, search box, results page and administrator scope 2026-12-13
> Related: [ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) · GitHub issue #3 · [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) §3 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §6 · [DATABASE_DESIGN](../architecture/DATABASE_DESIGN.md) §2.8

With Phase 17, users search for a word, function name or text and see which repository, which file and which line it appears in. Search runs only on the default branch of repositories the user can access. A "go to file" by file name inside a repository is also added.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | The default branch is searched; scopes "this repository" and "all my repositories"; no regex or symbol search | ADR-068 §1 |
| 2 | Index in PostgreSQL, `pg_trgm` GIN index; no separate service | §2, product owner decision |
| 3 | Queue after push/web commit/merge, API scheduler, incremental (tree OID comparison, only changed files are read), 1 min target; a consistency job every 10 min | §3 |
| 4 | Binary, >512 KB, minified, `node_modules`, lock files, `.env`/key files are not indexed | §3 |
| 5 | Global search only over memberships (including ADMIN/AUDITOR); in this repository `repository.read` | §4, product owner decision |
| 6 | Plain text, qualifiers `repo:` `path:` `ext:` `lang:` `case:yes`; parameterized SQL, 5 s limit | §5–6 |
| 7 | Search box in the top bar (`/`), "This repository" preselected inside a repository; filters on the left of the results page | §9, product owner decision |
| 8 | Searches are not written to the audit log or the logs; index rebuilds are written to the audit log | §10 |
| 9 | Index tables are not backed up; they are rebuilt after a restore | §11 |

## 2. Data model

Migration `phase17_code_search`:

- `CREATE EXTENSION IF NOT EXISTS pg_trgm` (`tayyar_migrator`, trusted extension; tried locally with a rolled-back transaction).
- `code_search_repos`: `repository_id` (PK, FK cascade), `commit_sha` (indexed, null = never), `state` (`QUEUED` / `RUNNING` / `READY` / `FAILED`), `queued_at`, `leased_until`, `indexed_at`, `files`, `bytes`, `partial` (hit the limit), `error` (≤ 500).
- `code_search_files`: (`repository_id`, `path`) PK, `blob_oid`, `ext`, `language`, `size`, `content`. Indexes: `content gin_trgm_ops`, `path gin_trgm_ops` (GIN), `(repository_id, language)`.
- `tayyar_app` grants come with the default privileges. `pnpm db:drift` must stay empty.

## 3. API

| Endpoint | Job | Permission |
|---|---|---|
| `GET /v1/search/code?q=&page=` | all my repositories (memberships); a single repository with the `repo:` qualifier | session or `api:read` token |
| `GET /v1/repos/:ns/:repo/search/code?q=&page=` | in this repository | `repository.read` (`404`) |
| `GET /v1/repos/:ns/:repo/paths?ref=` | go to file: paths of the selected ref | `repository.read` |
| `GET /v1/admin/code-search` | index status (counts, size, failed repositories) | ADMIN/AUDITOR |
| `POST /v1/admin/code-search/rebuild` | requeue a single repository or all; audit `code_search.rebuild_requested` | ADMIN |

Response: `{ total, capped, page, files: [{ repository, path, language, blobUrl, groups: [{ lines: [{ number, text, ranges }] }] }], facets: { repositories, languages }, stale: [repo], partial: [repo] }`. Error codes: `query_invalid` (400, reason), `term_too_short` (400), `search_timeout` (503), `search_disabled` (404).

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P17-01 | ADR-068, plan; DATABASE §2.8, SECURITY (search permission, logging rule), GIT_ENGINE §6, SYSTEM_ARCHITECTURE flow, roadmap, issue #3 | – |
| P17-02 | Shared: query parser (words, quotes, qualifiers, limits), extension → language mapping, exclusion rules, response schemas | unit (parser and special character samples) |
| P17-03 | Migration, `pg_trgm`, tables and GIN indexes | `db:drift`, role test |
| P17-04 | Indexer: queue, lease, tree OID comparison, `cat-file --batch`, exclusion rules, limits and partial index, consistency job, triggers (`RefUpdatesService.applied`, default branch change, repository creation, deletion) | unit (real `git`: add/change/delete/move, force push, binary, large, minified, `.env`); e2e (searchable after a push) |
| P17-05 | Search service: permission filter (membership / single repository), parameterized SQL, `LIKE` escaping, time limit, ranking, pagination, count limit, facet filters, line groups and highlight ranges | e2e: permission matrix, special characters, case, qualifiers, pagination |
| P17-06 | Go-to-file endpoint, administrator status and rebuild endpoints, settings (`CODE_SEARCH_*`), `--exclude-table-data` in the backup, DISASTER_RECOVERY, README | e2e; backup unit test |
| P17-07 | UI: search box in the top bar (`/`, scope, dropdown, icon on narrow screens), `/search` results page (filters, cards, highlighting, pagination, Aa, stale/partial note), highlighting the line in a line link | component tests |
| P17-08 | UI: "Go to file" button and `t` shortcut on the repository page; index card on the administrator system page | component tests |
| P17-09 | Performance: synthetic data generator (100 repositories, 1 GB of generated code) and measurement script; p95 time on staging | measurement in the report |
| P17-10 | Smoke test (in-repository and global search, unauthorized repository not in results, search after a push, go to file), test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 5. Exit criteria

| # | Criterion |
|---|---|
| S1 | Search inside a repository and across all repositories shows the file, line and highlighted match; the line number goes to that line in the file |
| S2 | A user sees results only from repositories they are a member of (global) or can read (in this repository); ADMIN/AUDITOR see only their memberships in global search; `404` on a repository they cannot see; results disappear immediately when membership is removed |
| S3 | A deleted repository and the repositories of a deleted project are in no results; an archived repository is searched |
| S4 | After a push, web commit and merge, content is searchable within 1 min; a deleted file drops out of the results; a force push is indexed correctly |
| S5 | Binary, large, minified, `node_modules`, lock and `.env`/key files are not indexed; a partial index is indicated when the repository limit is exceeded |
| S6 | Quotes, `-`, `*`, `%`, `_`, `\`, `;` and SQL/command-like terms are searched as text; no raw SQL (lint), time limit overrun `503` |
| S7 | Qualifiers (`repo:`, `path:`, `ext:`, `lang:`, `case:yes`), pagination, the 1000 limit and facet counts are correct |
| S8 | Go to file works on every branch; the `t` shortcut opens it |
| S9 | Global search p95 < 2 s on 100 repositories / 1 GB of synthetic code (staging measurement) |
| S10 | Search flows in the smoke test; 0 CSP violations; searches are not in the audit log or the logs, rebuilds are in the audit log |

## 6. Risks

- **Disk:** the index takes 2–3 times the size of the code. The system page and disk card show it; `CODE_SEARCH_ENABLED=false` stops indexing and the tables can be emptied.
- **Common terms:** protected by the query time limit and count limit. If the measurement shows it is slow, the facet count moves to a separate, limited query.
- **First index:** indexing all repositories at installation takes time. The UI says "indexing" and the queue processes them in order.
