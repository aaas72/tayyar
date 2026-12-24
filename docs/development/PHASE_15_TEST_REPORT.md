# Phase 15 Test Report: Pages (static sites)

> **Date:** 2026-12-13 · **Scope:** P15-01 – P15-11 ([plan](PHASE_15_IMPLEMENTATION_PLAN.md), [ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066), GitHub issue #1) · **Status:** Approved by the product owner (2026-12-13)

## 1. Summary

A repository can publish its static site (HTML, CSS, JS, images) inside the company at its own address: `https://<label>.<PAGES_DOMAIN>`. It is configured from the **Pages** card in the repository settings.

- **Source:**
  - **Branch:** a folder of a branch. The folder is extracted with `git archive` and passes through the strict tar reader. It is republished on every push to the source branch (including web merges).
  - **CI:** the `pages: { path: dist }` output of a job in `.tayyar/ci.yml`. When the job finishes successfully, the runner fetches the folder with the Docker archive API and streams it to the internal API. The job's result is not affected by this; only one line appears in the log.
- **Build:** the queue is taken with `SKIP LOCKED`. Limits: site size, file count, file size. Path traversal, link, device and PAX/GNU long name attacks are rejected. The output goes through secret scanning, even if the push check is off. The move is atomic. The last 5 publications are kept; unpublished builds are deleted after 24 hours.
- **Preview:** every open PR is published with its head commit at the `<label>--pr-<n>` address. It is deleted when the PR closes. Only those who can read the repository can open the preview.
- **Sign-in handshake:** if the site has no session of its own, the browser goes to the application's `/pages-auth` page.
  - The application issues a single-use code valid for 60 s (only its SHA-256 is kept in the database).
  - The site uses the code once and sets its own `__Host-tayyar_pages` cookie (HttpOnly, Secure, SameSite=Lax).
  - The application cookie never leaves the application domain.
  - The site session is bound to the main session and lasts at most 12 hours.
- **Access:**
  - *People with repository access* (default): `repository.read` via membership; the ADMIN's system role does not count.
  - *Whole company*: every active user who is signed in.
  - No anonymous access.
  - The decision is cached for at most 15 s (ADR-066 §4.4).
- **Serving:**
  - Path resolution order: `index.html`, `.html` extension, directory redirect, SPA, `404.html`.
  - A fixed type table is used.
  - Headers: CSP `frame-ancestors 'self'`, `nosniff`, `X-Robots-Tag: noindex`, `Referrer-Policy`, `Cache-Control: private`, `ETag`.
  - Only GET and HEAD are accepted.
- **Administration:**
  - Settings changes are written to the audit log with their previous values.
  - Rollback (**Publish this version**) is available.
  - A system ADMIN can stop the site with a justification and enable it again; this is recorded as `admin.pages_suspended` / `admin.pages_resumed`, with the override flag.
  - Labels are unique and reserved names are protected.
- **Interface:**
  - **Pages** card in the settings: source, branch, folder, visibility (confirmation question for whole company), preview, SPA, label, latest publications and rollback, republish, disable, ADMIN stop.
  - A link to the published site in the repository header.
  - A **Preview** box on the PR page above the checks and the merge box.
  - A "Deployed to Pages" note on the CI run page.
  - The `/pages-auth` page and access denied pages.
  - A "Pages sites" row in the disk card of the admin panel.
- **Infrastructure:**
  - Nginx generates the site `server` block at startup from `PAGES_DOMAIN` (`envsubst`, output in `/tmp`).
  - In the main block `/_pages/` returns 404.
  - `PAGES_*` environment variables and `pages_tls_*` secrets were added to compose.
  - INSTALL §12 and DISASTER_RECOVERY §5 were updated.
  - After a restore, branch builds without files are rebuilt; CI builds are dropped with a "rerun CI" note.

Migration: `20261213120000_phase15_pages`. No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 15: label rules and derivation, settings schema, `ci.yml` `pages.path`, reserved names) | 360 | ✅ 360/360 |
| `apps/api` unit (Phase 15: extraction with real `git`, tar attack samples, limits, path resolution, `PAGES_SCHEME` rule) | 602 | ✅ 602/602 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 15: 3 new files, 29 tests) | 692 | ✅ 690/690, 2 skipped (Docker tests, as in earlier phases; the real Docker Pages test passed separately); a single full run, 60 files |
| `apps/runner` (Phase 15: Pages upload flow, real Docker archive) | 44 | ✅ 39/39, 5 skipped (without Docker); the real Docker test passed separately with `TAYYAR_DOCKER_TESTS=1` |
| `apps/web` (Phase 15: settings card 8, preview box 3, `/pages-auth` 4, CI note and header link 1, disk row) | 390 | ✅ 390/390 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Nginx configuration (`nginx -t`, development and production templates), `docker compose config` | – | ✅ |
| Browser smoke test (development, Chrome; Pages steps added) | 37 steps | ✅ 37/37, 0 CSP violations |
| Browser smoke test (HTTPS staging, separate site domain `pages.staging.test`, including SSH) | 38 steps | ✅ 38/38, 0 CSP violations |
| `pnpm db:drift`, `pnpm build` | – | ✅ no difference, build clean |
| gitleaks (Phase 15 commits and changed files) | – | ✅ no findings |

**Smoke test notes:**

- The development stack (`localhost:8080`, sites at `*.pages.localhost:8080`) was run connected to the smoke test's own database (`tayyar_smoke`). Development data was not touched.
- Pages steps:
  - The first publication of the branch site enabled from the settings was ready in 6 s (O1: ≤ 1 min).
  - The site opened with the single-use code: no code was left in the address and JS could not read the cookie.
  - The site's JS could not read the application API (CORS) and could not make the application sign out (Origin/CSRF).
  - A push updated the site; rollback from the list worked.
  - The PR preview appeared above the merge box. The preview's JS could not read the main site.
  - With the CI source, the job's `dist` output was published and the note appeared on the run page.
  - A DEVELOPER without access to the repository was turned away from both the site and the preview with the "No access" page.
- The first runs stopped because of three bugs in the script; none of them was a product bug:
  1. The `main` branch of the CI repository had been protected in an earlier step; the site was moved to a separate branch.
  2. Cross-site requests that were tried and blocked on purpose were counted as errors in the console; they were separated out as expected errors.
  3. The script did not return to the application after the CI site.
- Also, a leftover headless Chrome process from an earlier run (same debugging port) broke one run. The process was killed.

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| O1 | A site pushed to the source branch appears at its own address within 1 minute at the latest; both branch and CI source work | e2e `pages-build` O1 (publishing on enabling and on push; a push to another branch does nothing); e2e `pages-ci` O1 (`pagesPath` in the lease, the upload is published); smoke test (branch: first publication 6 s; CI: `dist` output published) |
| O2 | The preview address of an open PR appears on the PR page, is updated with a new commit, is removed when the PR closes | e2e `pages-build` O2 (preview endpoint `queued` → `ready`, `null` on closing); e2e `pages-ci` O2 (the build is ready even if the PR is opened later); e2e `pages-site` O2 (served from its own address); web component test; smoke test (above the merge box, opens) |
| O3 | A person without repository access cannot open a `REPOSITORY` site or any preview; an `INTERNAL` site can be opened by everyone who signed in, by nobody without signing in | e2e `pages-site` O6 matrix (a non-member and an ADMIN who is not a member are rejected, whole company is open to everyone, a person who is not signed in is redirected to the application); smoke test (the DEVELOPER could not open the site or the preview) |
| O4 | Site JS cannot see the application session cookie and cannot make state-changing requests to the application API on behalf of the session | e2e `pages-site` O4 (code single-use and 60 s, bound to the session; site cookie separate, `HttpOnly`/`Secure`/`__Host-`); smoke test on **HTTPS staging**, site domain separate from the application (`*.pages.staging.test` / `127.0.0.1`): JS could not see the cookie, could not read the application API (CORS), the sign-out request did not close the session; the same in development |
| O5 | One site's JS cannot read the content of another private site (separate origin) | Every site and preview on a separate host name; e2e `Host` validation (only its own label); smoke test (the preview's JS could not read the main site) |
| O6 | Signing out of the application, suspension or removal of permission ends access to the site on the next request | e2e `pages-site` O6: a stopped site is 404 immediately; a person whose permission was removed and a person who signed out get 403 / redirect to sign-in after at most 15 s (the cache in ADR-066 §4.4) |
| O7 | Malicious build output is not written to disk; the published version is not broken; output containing a secret is rejected | unit: tar attack samples (`..`, absolute path, symlink, hardlink, device, huge size, PAX/GNU long name), limit exceeded; e2e `pages-build` O7 (missing folder, secret; even with the push check off, the value is not shown); e2e `pages-ci` O7 (link, missing folder, secret; the published site stays) |
| O8 | Rollback publishes the old build; settings changes and ADMIN stops are in the audit log, no code/cookie in the metadata | e2e `pages-build` O8 (rollback and audit; previous values; ADMIN stop `adminOverride`); smoke test (rollback from the list) |
| O9 | When `PAGES_DOMAIN` is empty, the feature is off and this is clear | e2e (settings endpoint `configured: false`, change `404 pages_disabled`); web component test ("not configured" note); the smoke test skips the Pages steps in this case |
| O10 | Publishing, preview and unauthorized access flows in the smoke test; 0 CSP violations | smoke test 37/37 in development, 38/38 on HTTPS staging (including the SSH step); 0 CSP violations |

## 3. Staging trial (O4)

In development the site (`*.pages.localhost`) and the application (`localhost`) count as the same site for the browser. That is why cookie isolation was tested on staging with a separate domain:

- Staging settings: `PAGES_DOMAIN=pages.staging.test`, `PAGES_PORT=8443`.
- The certificate contains `*.pages.staging.test`.
- Chrome resolved this domain to 127.0.0.1 with `UI_SMOKE_HOST_RULES`.
- The application was at `https://127.0.0.1:8443`.

Result: the smoke test passed 38/38. The site got its own cookie and its JS could not read the cookie. The request to read the application API was blocked by CORS. The sign-out request sent on behalf of the session did not close the application session. The preview could not read the main site.

With the product owner's permission, the staging administrator's password was reset with the product's own "forgot my password" email (Mailpit).

## 4. Known limitations

- **A deliberate exception to ADR-025:** the published files of a *whole company* site are visible to everyone who is signed in. The repository stays private. The confirmation question and the audit log say this.
- **Secret scanning is an accident preventer, not a security boundary.** Every value that goes into client code is visible. The README states this explicitly.
- **The access decision is cached for at most 15 s.** A person whose permission was removed can keep seeing the site during this time. A stopped site, however, closes immediately.
- **Backups do not include Pages files.** After a restore, branch builds are rebuilt; CI-sourced sites are not published until CI runs again.
- **Out of scope:** custom domain, server-side code, form handling, publishing open to the internet, a password per site, preview inside an iframe, publishing from a tag/release.
