# Phase 4 Test Report: Project and Repository

> **Date:** 2026-12-06 · **Scope:** P4-01 – P4-12 ([plan](PHASE_4_IMPLEMENTATION_PLAN.md), [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)) · **Status:** Awaiting product owner approval. Phase 5 not started.

## 1. Summary

The entire Phase 4 scope was implemented and tested:
- Git layer: `GitRunner` (no shell, allowlisted, clean environment, timeout, output limit), `RepoStorage`, `GitReader`, `GitWriter`, `GitInputValidator`.
- Repository creation: UUID path on disk, optional first commit with a README.
- Browsing API: refs, tree, blob, README, raw.
- Repository settings, archiving, ownership transfer, deletion (30-day trash), `ADMIN` restore, permanent deletion job.
- Project settings and project deletion.
- Web: repository list and creation, code browser, README, repository settings (including collaborators), project settings, trash screen.
- Docker: `git` in the `api` image, `git_storage` volume, Nginx and Next.js `/raw` mapping.

There is no migration in this phase. The Phase 3 schema was enough (`pnpm db:drift`: "No difference detected"). New dependencies only in the web: `react-markdown` 10.1.0, `remark-gfm` 4.0.1, `rehype-sanitize` 6.0.0 (versions pinned, no telemetry).

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker; Phase 4: +1) | 5 | ✅ 5/5 |
| `packages/shared` (Phase 4: +55) | 82 | ✅ 82/82 |
| `apps/api` unit (Phase 4: +78) | 254 | ✅ 254/254 |
| `apps/api` e2e (real PostgreSQL 18 and real `git` 2.54; Phase 4: +45) | 226 | ✅ 226/226 |
| `apps/web` (Phase 4: +26) | 92 | ✅ 92/92 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 17 steps | ✅ (see §4) |
| Docker stack (`docker compose --profile full`) | manual | ✅ (see §5) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (D1–D14) and tests

`repos` = `apps/api/test/repos.e2e-spec.ts` (lifecycle, 26 tests). `browse` = `apps/api/test/repo-browse.e2e-spec.ts` (browsing, 19 tests). Unit tests are under `apps/api/src/modules/git/` and `repositories/`. Web tests are under `apps/web/src/`.

| # | Criterion | Tests | Result |
|---|---|---|---|
| D1 | UUID path on disk | `repos` "creates a bare repository at the UUID path…" (path, config, `HEAD`, no slug or username in the path, `tmp/` empty); `repo-storage.spec` | ✅ |
| D2 | Creation permission | `repos` "in a project only MAINTAINER and OWNER create…", "nobody creates in someone else's personal namespace…", "refuses a PAT…", "answers 409 for a taken slug and leaves no directory", "two concurrent creations of the same slug" | ✅ |
| D3 | Initialization with a README | `repos` "initialises with a README: user as author, platform as committer" (author and committer via `git log`, `isEmpty=false`, `trunk` branch) | ✅ |
| D4 | Hidden repository | `browse` "outsiders get 404 everywhere" (refs, tree, blob, readme, raw); Phase 3 `access` list tests | ✅ |
| D5 | Administrator | `browse` "ADMIN and AUDITOR read without membership; the access is audited once a day" | ✅ |
| D6 | Git input security | `browse` "refuses option-like, revision-syntax and traversal input", "shell syntax is never interpreted" (no marker file is created), "pathspec magic is literal"; `git-runner.spec` (allowlist, clean environment, timeout → `SIGTERM` → `SIGKILL`, output limit, cancellation); `git-input-validator.spec` (4 000 random inputs against `check-ref-format`) | ✅ (note §6.2) |
| D7 | XSS | `browse` raw tests (HTML/SVG/JS `text/plain`, binary `attachment`, PNG `image/png`, `nosniff` + `CSP: sandbox` + `no-store` on every response); `content-type.spec`; web `markdown.test` (no script, event handler, iframe, `javascript:`/`vbscript:`/`data:`), `repo.test` "shows HTML and SVG files as text"; smoke test (`<img onerror>` in the README does not run) | ✅ |
| D8 | Browser | `browse` refs/tree/blob/README tests (nested directories, text, binary, large, symlink, submodule, empty repository, branch/tag/SHA, `feature/x`, `-rf`, `ü ş.txt`, truncation at 1000 entries); web `repo.test` (ref splitting, encoding, view types, empty and hidden repository, `/tree` → `/blob` redirect) | ✅ |
| D9 | Archive | `repos` "OWNER archives and unarchives…", "ADMIN archives only with a reason…" | ✅ |
| D10 | Transfer | `repos` transfer tests (5 tests: project target, unauthorized target `403`/`404`, `MAINTAINER` `403`, slug collision `409`, `ADMIN` with a reason, collaborator row is deleted, `409` for a suspended user) | ✅ |
| D11 | Deletion and restore | `repos` "OWNER deletes…", "MAINTAINER may not delete; ADMIN only with a reason", "only ADMIN lists and restores…", "a repository of a deleted project cannot be restored", "the hourly job purges after 30 days" | ✅ |
| D12 | Project settings and deletion | `repos` project tests (5 tests; including concurrent creation and deletion) | ✅ |
| D13 | Audit | Every lifecycle test checks the audit row in the same transaction (`repository.*`, `project.updated`, `project.deleted`, `repository.purged` with the `SYSTEM` actor) | ✅ |
| D14 | Single decision point, existing tests | `route-coverage.spec` (including the five new controllers, 26 tests); all Phase 1–3 tests pass; CI | ✅ |

## 3. Mutation checks

I broke the protection code on purpose. Then I checked whether the related tests failed. The code was reverted after each attempt.

| # | Broken protection | Result |
|---|---|---|
| M1 | `CSP: sandbox` removed from the raw response | 2 tests failed ✅ |
| M2 | `GIT_LITERAL_PATHSPECS` removed and `entryAt` took the first entry | 1 test failed ✅ |
| M3 | SVG served as `image/svg+xml` | 2 tests failed ✅ |
| M4 | Project row lock (`FOR SHARE`) removed from repository creation | Concurrency test failed in 3/3 runs (an active repository remained in a deleted project) ✅ |
| W1 | `rehype-sanitize` removed from the README | 1 test failed ✅ |
| W2 | URL transformation (`defaultUrlTransform`) removed from the README | **Tests passed.** `rehype-sanitize` also removes `javascript:`/`data:` URLs. That is why removing a single layer of the two-layer defense does not show up. Looked at together with W1, both layers are protected by at least one test |
| W3 | Code lines rendered with `dangerouslySetInnerHTML` | 1 test failed ✅ |

Real bugs caught by the tests during the phase:
- `logs.e2e` really ran the cleanup jobs. This broke the counts of `scheduler.e2e`, which runs in parallel. It now runs with the clock set back a century, without deleting any rows.
- The `SIGKILL` test was flaky under load, because the timeout could fire before the `TERM` trap was set up.
- The web proxy matcher left every path starting with `api` outside the CSP (for example a namespace starting with `api`). Now only `/api/` and `/raw/` are excluded.

## 4. Browser smoke test (P4-10)

I ran the test on real headless Chrome, under the real CSP. Environment: `next start` (production build) and a local API on a separate port (scheduler off, the development API was not touched).

```bash
node apps/web/scripts/ui-smoke.mjs http://127.0.0.1:3020 <admin> <parola>
```

All 17 steps passed. The Phase 4 steps:
- `ADMIN` (`OWNER` in the project) creates, via `/repos/new?namespace=…`, a repository with `<img onerror>` in its description, initialized with a README. The README heading appears, the HTML is not rendered, the handler does not run. In the file view, "Source" shows the payload as plain text.
- `/raw/…/README.md` comes through the Next.js rewrite with `text/plain`, `CSP: sandbox` and `nosniff`.
- The second repository is deleted from the settings page by typing its name, appears in the `/admin/repos` trash and is restored with a reason.
- `DEVELOPER` sees the repository on the project page, uses the code browser, does not see the "Settings" tab, and the settings page says "you do not have permission".

No CSP violation and no unexpected console error occurred (0). The temporary `ADMIN` accounts created for the test were suspended after the test and their sessions were closed. After the collaborator section was added, the test was run once more (17/17, 0 violations).

## 5. Docker stack (P4-11)

- **Image:** the `api` image contains `git` 2.54.1. `/srv/git` is `10001:0700`. A new volume starts with this ownership and is writable on the read-only root file system. CI includes a step that checks this.
- **Nginx `/raw/`:** The real `nginx.conf` was tried with two echo containers. `ü ş.txt` and `%2F` encodings reach the API unchanged. The query string (`?token=…`) is dropped. A missing path returns `404`. An encoded `..%2f` goes all the way to the API and the API rejects it with `400` (there is an e2e test).
- **`docker compose --profile full`:** Only the `api`, `web` and `nginx` services were started, without touching Postgres. The following flow worked through Nginx (`:8080`):
  - sign-in
  - repository creation with a README (`git` in the container)
  - tree
  - `/raw` (`text/plain`, `sandbox`)
  - page (nonce CSP)
  - deletion (directory moved to `trash/`)

  Then the services and the test volume were removed, and the temporary user was suspended.

## 6. Known limitations

1. **No push or clone (Phase 5).** For now, content gets into repositories only via initialization with a README. Browsing tests use fixture repositories that the test code prepares with `git`. The rule that blocks push on an archived repository is ready in the permission matrix, but the push path will be written in Phase 5.
2. **D6 detail:** Shell characters that are valid in a Git ref or file name (`;ls`, `$(…)`) return `404` rather than `400`, because the requested name is not found. Since no value passes through a shell, there is no side effect (marker file test). Values starting with `-`, containing `..`, `:`, `^`, `~`, a space or NUL, and overly long values return `400`.
3. **No commit history, diff or search in this phase** (outside the plan's scope). The directory view only shows the summary of the ref's last commit.
4. **Limits are at their default values (Q3 open):** view 1 MiB, raw 20 MiB, directory 1000 entries, concurrent reads 8. All can be changed via env.
5. **The old address is not redirected after a transfer** (`404`, as required by D10).
6. **No project restore** (ADR-039 §5). The slug of a deleted project stays reserved.
7. **A collaborator leaving of their own accord** exists in the API, but not in the web interface. The settings page is open only to those with management permission.
8. **Behind Nginx, the raw response carries two CSP headers:** the API's `sandbox` policy and Nginx's base policy. The browser applies both. This is a deliberate choice: using `add_header` inside `location` would drop the server-level security headers.
9. **Next.js parameter encoding:** Next.js 16.4.6 passes catch-all segments in encoded (canonical) form (verified in the source). The web decodes each segment once. If this behavior changes with a Next.js version, file names containing `%` may cause problems; `repo.test` pins this assumption.
10. **The smoke test and the Docker stack verification do not run in CI** (they need Chrome and a running stack). Both were run manually.

## 7. CI

The GitHub Actions `CI` workflow ran on every commit of this phase: lint, unit, e2e (with a PostgreSQL service, with `git` on Ubuntu), build, Docker images (non-root and Git check), gitleaks. On consecutive pushes the older run is cancelled; the result of the last run is below.

Run 47641911981 for the last code commit `12eaad9`: **all three jobs succeeded** (lint/typecheck/test/build, Docker images and the Git check in the image, gitleaks).
