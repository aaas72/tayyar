# Phase 15: Pages Implementation Plan

> **Status:** Approved (2026-12-13), in progress · **Date:** 2026-12-13 · **Approval:** Phase 14 approval and "start with #1 Pages"; decisions on visibility ("whole company" as an extra option, no anonymous access), permissions (repository manager) and source (branch and CI) on 2026-12-13
> Related: [ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066) · GitHub issue #1 · [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) · [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064) · [DATABASE_DESIGN](../architecture/DATABASE_DESIGN.md) §2.7 · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §7

With Phase 15 a static site in a repository is published inside the company at its own address: when it is pushed to the source branch the site is updated, and a separate preview address is created for open PRs. Plain HTML sites are published from a folder of the branch, sites that need a build such as React/Vite from the output of the built-in CI. Sites run on host names separate from the application; who can see them is determined by repository permissions.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | One static site per repository; source: branch folder or CI output; automatic publishing on push, PR preview, rollback, SPA, `404.html` | ADR-066 §1, §6 |
| 2 | Every site and preview on a separate host name: `<label>.<PAGES_DOMAIN>`, `<label>--pr-<n>.<PAGES_DOMAIN>`; if `PAGES_DOMAIN` is empty, the feature is off | §2 |
| 3 | Visibility: those with repository access (default) or whole company (sign-in required); no anonymous access; previews always with repository access | §3 |
| 4 | Settings `repository.settings` (MAINTAINER+); whole company with a confirmation question, audited; an ADMIN can stop it with a justification | §3 |
| 5 | Signing in to the site: a single-use 60 s code in the application → `__Host-tayyar_pages` cookie on the site's name; bound to the main session, at most 12 hours | §4 |
| 6 | A separate `server` block in Nginx only forwards to `/_pages/`; the API streams the file from disk, with its own headers | §5 |
| 7 | Build: atomic extraction to disk; 200 MB / 20 000 files; secret scanning on the output; last 5 publications; builds do not go into the backup | §6 |
| 8 | The label is derived from `<namespace>-<repo>`, stays fixed, can be changed | §7 |

## 2. Data model (migration `phase15_pages`)

| Table | Content |
|---|---|
| `pages_sites` | one per repository; label (unique), source, branch, folder, visibility, SPA, preview, published build, stop |
| `pages_builds` | site, commit, source, folder, state, error, size, file count, CI job |
| `pages_previews` | one per PR; PR number, head commit, build |
| `pages_auth_codes` | code digest, site, user, main session, preview number, expiry, used |
| `pages_sessions` | cookie digest, site, user, main session, expiry |

Enums: `PagesSource (BRANCH, CI)`, `PagesVisibility (REPOSITORY, INTERNAL)`, `PagesBuildState (QUEUED, RUNNING, READY, FAILED, EXPIRED)`. Details: DATABASE_DESIGN §2.7.

## 3. API

| Endpoint | Work | Permission |
|---|---|---|
| `GET /v1/repos/:ns/:repo/pages` | site settings, address, published build, latest builds; if `PAGES_DOMAIN` is not set, `enabled:false, configured:false` | `repository.read` |
| `PUT /v1/repos/:ns/:repo/pages` | enable / configure: source, branch, folder, visibility, SPA, preview, label | `repository.settings` |
| `DELETE /v1/repos/:ns/:repo/pages` | disable (files are deleted by the scheduler) | `repository.settings` |
| `POST /v1/repos/:ns/:repo/pages/builds` | manual republish for a branch source | `repository.settings` |
| `POST /v1/repos/:ns/:repo/pages/builds/:id/activate` | publish an old build (rollback) | `repository.settings` |
| `GET /v1/repos/:ns/:repo/pulls/:n` | `preview` in the response (state, address) | `repository.read` |
| `PUT /v1/admin/repos/:ns/:repo/pages` | `{ enabled:false, reason }` stop / remove | system ADMIN |
| `GET /v1/pages-auth?site=&preview=&path=` | permission check, single-use code, `302` to the site | session |
| `PUT /internal/ci/jobs/:id/pages` | tar stream from the runner (lease token) | runner |
| `GET`/`HEAD` `/_pages/<label>/<path>` (only from the pages `server` block) | file serving, `/__tayyar/callback`, sign-out | site cookie or a session for whole-company sites |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P15-01 | ADR-066, plan, DATABASE §2.7, SECURITY (trust boundary, threat row), roadmap, link to issue #1 | – |
| P15-02 | Migration, enums, shared schemas (`pages` settings schema, label rules and derivation, `pages.path` in `ci.yml`) | schema unit tests |
| P15-03 | Build engine: extracting the branch tree (`ls-tree` + `cat-file --batch`), safe tar reader, limits, atomic move, secret scanning, scheduler job (leasing, retention, cleanup) | unit: extraction with real git; tar attack samples (`..`, absolute path, symlink, hardlink, device, huge size, PAX/GNU long name); limit exceeded |
| P15-04 | Triggers: push / web merge (source branch), PR open / update / close / merge (preview), CI job completion; repository deletion / restore / permanent deletion / archive | e2e |
| P15-05 | Runner: when a job with `pages.path` finishes successfully, fetching the output with the Docker archive API and streaming it to the internal API; internal endpoint and limits | runner unit (fake Docker/API); e2e internal endpoint |
| P15-06 | Site serving: path resolution, SPA, `404.html`, types, headers, `ETag`, method restriction, `Host` validation | e2e: path traversal, headers, SPA, 404 |
| P15-07 | Sign-in handshake: code, cookie, binding to the main session, permission change, open redirect protection, preview rule | e2e: no access after sign-out, a user whose permission was removed gets 403, a code cannot be reused, rejection of `path=//evil` |
| P15-08 | Settings API, audit, ADMIN stop, label uniqueness and reserved names | e2e |
| P15-09 | Nginx: pages `server` block (development and production), `/_pages/` 404 in the main block; compose environment variables, `pages_tls_*` secrets; INSTALL and DISASTER_RECOVERY | staging: cookie and CSRF attempts with a real browser |
| P15-10 | Interface: settings card, link in the repository header, PR preview box, CI note, `/pages-auth` and access denied pages (approval with mockups first) | component tests |
| P15-11 | Smoke test (publishing with branch and CI source, preview, rollback, unauthorized access), README, test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 5. Exit criteria

| # | Criterion |
|---|---|
| O1 | A site pushed to the source branch appears at its own address within 1 minute at the latest; both branch and CI source work |
| O2 | The preview address of an open PR appears on the PR page, is updated with a new commit, is removed when the PR closes |
| O3 | A person without repository access cannot open a `REPOSITORY` site or any preview; an `INTERNAL` site can be opened by everyone who signed in, by nobody without signing in |
| O4 | Site JS cannot see the application session cookie and cannot make state-changing requests to the application API on behalf of the session (tried with a browser on staging) |
| O5 | One site's JS cannot read the content of another private site (separate origin) |
| O6 | Signing out of the application, suspension or removal of permission ends access to the site on the next request |
| O7 | Malicious build output (path traversal, links, excessive size) is not written to disk; the published version is not broken; output containing a secret is rejected |
| O8 | Rollback publishes the old build; settings changes and ADMIN stops are in the audit log, no code/cookie in the metadata |
| O9 | When `PAGES_DOMAIN` is empty, the feature is off and this is clear |
| O10 | Publishing, preview and unauthorized access flows in the smoke test; 0 CSP violations (on application pages) |

## 6. Risks and open points

- **DNS and certificate (Q5):** production needs wildcard DNS and a wildcard certificate; this will be done during server installation (P10-13). Development and staging work with `*.pages.localhost`.
- **Browser support:** `*.localhost` resolution is built into Chrome, Firefox and Edge; in Safari it depends on the system settings (only affects development).
- **Disk:** at most 5 publications + previews per site; Pages usage is added to the disk indicator in the admin panel.
- **Getting output from the runner:** the Docker archive API returns the folder as tar; the size limit is also applied on the runner side (the stream is cut off).
