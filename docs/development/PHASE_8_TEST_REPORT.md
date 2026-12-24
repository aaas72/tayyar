# Phase 8 Test Report: Release

> **Date:** 2026-12-06 · **Scope:** P8-01 – P8-09 ([plan](PHASE_8_IMPLEMENTATION_PLAN.md), [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044)) · **Status:** Awaiting product owner approval. Phase 9 not started.

## 1. Summary

The entire Phase 8 scope was implemented and tested.

- **Tag permission (ADR-044 §1):** Creating, moving and deleting tags via push (HTTPS, SSH) and the API/web needs `tag.create` (MAINTAINER and above). Branch protection rules apply only to `refs/heads/*`: the `**` pattern and `push_min_role: DEVELOPER` do not give DEVELOPER tag permission. No ADMIN override. **Exit criterion met.**
- **Tags linked to releases (§2):** The tag of a published release cannot be moved or deleted by anyone (including OWNER) via push (HTTPS, SSH) or the API; the rejection comes with a message and a `git.push.rejected` audit entry. Once the release is deleted, the tag is free.
- **Annotated tags (§3):** Tags written by the platform are annotated with `git tag -a -F -`; the tagger is the user performing the action. An existing tag is not overwritten.
- **SemVer and releases (§4–6):** A release tag is `v` + SemVer 2.0.0 (in the schema and in a DB CHECK). Draft, publishing (on publishing, if the tag does not exist an annotated tag is written at the target, if it exists the release is linked to it), editing (on a published release only title, notes, pre-release), deletion (the tag remains). Only holders of `release.manage` see drafts. A version with a pre-release part is always a pre-release. "Latest release" is the highest published stable SemVer.
- **Release notes (§7):** PRs merged and non-merge commits since the previous SemVer tag (pre-releases are skipped for a stable version); limits (range 1 000, PRs 250, commits 250) and Markdown escaping.
- **Archive download (§8):** `GET …/download?ref=&format=zip|tar.gz`, with `git archive` (no external compressor), 1-hour file cache, sequential generation per repository, time/size/concurrency limits, `413` / `503`.
- **Web:** A "Releases" tab in the repository header (Releases / Tags); tag list (type, tagger, release label, zip/tar.gz, create and delete form); release list, detail, new/edit form (SemVer hint, "Generate notes", Markdown preview, draft/publish); a "Download code" menu on the code page; the latest release on the repository home page.

A single migration: `20261206175636_phase8_releases` (`pnpm db:drift`: "No difference detected"). No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 6 | ✅ 6/6 |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `packages/shared` (Phase 8: +38) | 183 | ✅ 183/183 |
| `apps/api` unit (Phase 8: +22) | 381 | ✅ 381/381 |
| `apps/api` e2e (real PostgreSQL, real `git`; Phase 8: +45) | 491 | ✅ 491/491 |
| `apps/web` (Phase 8: +11) | 228 | ✅ 228/228 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome, production build) | 26 steps | ✅ (see §4) |
| Docker stack (`docker compose --profile full`, nginx and real `sshd`) | 37 steps | ✅ (see §5) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (H1–H9) and tests

New e2e files are under `apps/api/test/`: `schema-phase8` (16), `tags` (9, real HTTPS push), `releases` (9), `release-notes` (5, including a 260-commit range built with `git fast-import`), `archive` (6). Unit: `@tayyar/shared` `release.spec` (38: SemVer parsing and precedence, previous tag selection, schemas), `release-notes.spec` (3), `archive.service.spec` (2), archive in the runner (2), tag reading/writing in git-reader. Web: `releases.test.tsx` (11).

| # | Criterion | Evidence | Result |
|---|---|---|---|
| H1 | Tag permission | `tags`: writing via the API only for MAINTAINER and above (DEVELOPER and REPORTER `403`, no ADMIN override, stranger `404`); with a rule that has the `**` pattern and `push_min_role: DEVELOPER`, DEVELOPER's real HTTPS tag push is rejected, MAINTAINER can push a tag with a name that matches the rule. Docker stack: the same rejection through real nginx and HTTPS, API `403` | ✅ |
| H2 | Release tag | `tags`: moving and deleting the tag of a published release over HTTPS is rejected for OWNER too (`git.push.rejected`, reason `release_tag`), a draft release does not protect its tag; API `409 tag_in_release`, deletion goes through once the release is deleted. Docker stack: deleting and moving with the real `sshd` and moving over HTTPS were rejected; the tag stayed in place; once the release was deleted it was deleted over SSH | ✅ |
| H3 | Annotated tag | `tags` and `releases`: the tag written by the API and by publishing is a `tag` object, the tagger is the user's display name and email, the message as given (if empty, the tag name; on publishing, the release title); an existing name `409 tag_exists`, `a/b` while `a` exists `409 ref_conflict`. git-reader unit test with real git. Docker stack: a platform tag fetched over SSH is annotated, the tagger is the user | ✅ |
| H4 | SemVer | `release.spec`: valid/invalid versions, precedence (pre-release fields, long numbers, build metadata ignored); `releases`: invalid version `400`, `-rc.1` is always a pre-release (even if `prerelease: false` is sent), "latest release" `v1.10.0` > `v1.9.0` and pre-releases/drafts do not count, also in the `latest` field of the list response on the second page. `schema-phase8`: the DB CHECK applies the same pattern | ✅ |
| H5 | Release lifecycle | `releases`: a draft is not visible to a reader in the list and is `404` individually, does not create a tag; publishing writes the tag at the target; linking to an existing tag, a different target `422 target_mismatch`, no target while no tag exists `422 target_required`; if the draft's tag was pushed in the meantime, publishing links to it; every field on a draft, only title/notes/pre-release on a published release (`422 release_published`), a second publish `409 already_published`; deletion leaves the tag; a publish that needs a tag during a freeze `503`, archived repository `403`; PAT scopes; audit records (only field names on update) | ✅ |
| H6 | Release notes | `release-notes`: for a stable version the previous stable tag (pre-releases skipped), for a pre-release the previous pre-release, an explicit `previousTag` takes precedence, unknown `404`; PRs with a merge commit or squash commit in the range and those merged by direct push, no closed or out-of-range PRs, merge commits not in the list; the first release covers the whole history; at 260 commits, 250 lines and a truncation note; PR title and commit subject with Markdown escaping (`[link](javascript:…)` and `<b>` as text); only `release.manage` | ✅ |
| H7 | Archive | `archive`: zip and tar.gz contents (branch, branch containing `/`, tag, commit id), `export-ignore`, `attachment` + `nosniff` + sandbox CSP + `Content-Length`; 5 concurrent requests produce one file, the hourly job deletes old files; invalid query `400`, unknown ref `404`; a reader and an `api:read` PAT can download, stranger `404`, anonymous `401`, a PAT with only Git scopes `403`; at the size limit `413 archive_too_large` and no leftover file. `archive.service.spec`: on low disk a new generation `503 storage_full` (a cached file is still served), `503 archive_busy` when the repository queue is full, identical requests share one generation. Docker stack: download through nginx, same bytes from the cache | ✅ |
| H8 | Web | `releases.test.tsx` (11): tag list (type, release label, download links, deletion disabled on a release tag), tag creation (local name check, Turkish `tag_exists` message, chosen target and message), no form/deletion for a reader; release cards (latest release, pre-release, draft, "Tag will be created on publish"), publishing, deletion; form (SemVer hint, target for a new tag, no target for an existing tag, note generation and preview, pre-release enforcement, saving a draft, only permitted fields when editing a published release, message for an unauthorized user); download menu links are encoded. XSS: tag message, release title and notes only as text or sanitized Markdown (no `javascript:` link). Browser smoke test: 0 CSP violations | ✅ |
| H9 | Existing tests | All Phase 1–7 tests pass (the test that verifies the list of scheduled jobs was updated with the new `archive-cache` job); `TagsController`, `ReleasesController`, `ArchiveController` are in the route coverage test; CI green (see §7) | ✅ |

## 3. Mutation checks

Critical checks were broken on purpose, the related test file was run, and the code was reverted (with a temporary script; the script was not committed, and after the revert `src` is byte-for-byte identical):

| # | Broken check | Catching test |
|---|---|---|
| M1 | `tag.create` not required for tags on push | `tags` › the rule does not give DEVELOPER tag permission |
| M2 | A push can move/delete the tag of a published release | `tags` › nobody can move/delete over HTTPS |
| M3 | The API can delete the tag of a published release | `tags` › API `409 tag_in_release` |
| M4 | Drafts visible to a reader in the release list | `releases` › draft hidden |
| M5 | A single draft visible to a reader | `releases` › draft hidden |
| M6 | The tag/target of a published release can be changed | `releases` › only title, notes, pre-release on a published release |
| M7 | "Latest release" also counts pre-releases | `releases` › latest release by SemVer |
| M8 | A version with a pre-release part does not count as a pre-release | `releases` (3 tests) |
| M9 | Release notes do no Markdown escaping | `release-notes` › previous stable tag, escaping |
| M10 | The archive size limit is not applied | `archive` › `413` |
| M11 | Release writes need `repository.push` instead of `release.manage` (guard and service) | `releases` › only holders of `release.manage` |
| M12 | Unbounded archive queue per repository | `archive.service.spec` › `503 archive_busy` |
| M13 | Low disk threshold not applied to archive generation | `archive.service.spec` › `503 storage_full` |

13/13 caught. The `503` paths were not tested at all initially (H7 requires them); this was noticed while preparing the report and `archive.service.spec` was added.

## 4. Browser smoke test (P8-09)

`apps/web/scripts/ui-smoke.mjs`, Chrome (headless), production build (`next start`), real nonce CSP. In addition to the Phase 2–7 steps:

1. ADMIN (project owner) creates the annotated `v0.1.0` tag with an XSS payload in its message on the Tags page; "annotated" in the list, the message as text.
2. In the new release form, `v0.2.0` (hint "New tag"), a title with an XSS payload; "Generate notes" fills the notes with the `v0.1.0...v0.2.0` comparison; it is published. On the detail page "Latest", the title as text, no `img`/`script`. The "Source code (zip)" link gives `200`, `application/zip`, `PK` signature, `attachment; filename="<repo>-v0.2.0.zip"`.
3. On the repository home page the latest release is `v0.2.0`; on the code page the "Download code" menu (zip, tar.gz). On the Tags page the delete button for `v0.2.0` is disabled; a real `git push <url> :refs/tags/v0.2.0` is rejected with "the tag of a published release cannot be deleted".
4. DEVELOPER sees the releases and tags; no "New release", publish/edit/delete buttons, tag form or tag deletion.

Result: all 26 steps passed, **0 CSP violations, 0 unexpected console errors**. With `UI_SMOKE_SHOTS`, light/dark screenshots of the tags, the new release form and the release page were taken and checked by eye.

The first run stopped after step 8 because the screenshot directory did not exist (an error in the run, not in the test script); the directory was created and the run repeated. The smoke test users and temporary ADMINs of both runs were suspended; the test API (3021) and web (3020) processes were stopped by PID. The development servers were not touched.

## 5. Docker stack (P8-09)

`pnpm stack:up` (`docker compose --profile full`, images rebuilt; with the dev override, `127.0.0.1:8080` and `127.0.0.1:2222`), real `git` and `ssh` clients, two temporary USERs (suspended at the end of the test, the test repository moved to the trash):

| Check | Result |
|---|---|
| OWNER adds a loose rule for `**` (DEVELOPER push, force push, deletion); DEVELOPER's HTTPS tag push was still rejected ("creating, moving or deleting tags needs the Maintainer role."); creating tags and releases via the API `403` | ✅ |
| OWNER pushed the annotated `v1.0.0` with the real `sshd`; the release was published linked to this tag | ✅ |
| Notes draft: previous `v1.0.0`, 1 commit; `v1.1.0` published on `main`, latest release; the tag fetched over SSH is annotated, the tagger is the user | ✅ |
| Draft `v2.0.0-rc.1` (pre-release enforced, no tag); `404` for DEVELOPER, only published ones in the list | ✅ |
| Real `sshd`: deleting and moving `v1.0.0` were rejected ("the tag of a published release cannot be deleted/moved; delete the release first."); moving over HTTPS was rejected; API `409 tag_in_release`; the tag stayed at the first commit | ✅ |
| zip through nginx (`Content-Length`, `attachment`, `nosniff`, sandbox CSP; `export-ignore` applied) and tar.gz (same bytes on a repeated download); DEVELOPER can download, anonymous `401` | ✅ |
| The release was deleted, the tag remained; afterwards it could be deleted over SSH. The draft was published: the tag was written, a pre-release is not the latest release | ✅ |
| The Releases, release detail, new release and Tags pages are served through nginx with the nonce CSP | ✅ |
| `pnpm stack:down` | ✅ |

In the first run the header check expected the `X-Content-Type-Options` value to be exactly `nosniff`; on the stack the value is `nosniff, nosniff`: nginx adds the server-level security headers to every response, and the API also sets its own `nosniff` and sandbox CSP (the same design as `/raw`; both CSPs apply together, the result is stricter). The check was changed to "contains", the half-finished test repository was deleted and the check was run from the start.

## 6. Known limitations

1. **No protection rules for tags.** Tag permission depends only on the role (MAINTAINER and above); only the tags of published releases are locked. There is no "protected tag pattern".
2. **No release attachments (binary assets).** Only source code archives can be downloaded from a release; file upload is out of scope.
3. **No release notifications or watching** (ADR-044 §9): nobody is notified of a new release.
4. **The archive cache uses in-process ordering.** Sequential generation per repository and sharing of identical requests apply within a single API process; if multiple API copies share the same storage, the same archive may be generated twice (the result is the same file; not a problem in a single installation).
5. **The archive cache of deleted repositories is not deleted immediately;** the hourly job deletes it within two hours at the latest. Since a deleted repository returns `404`, it is not served in the meantime.
6. **Release notes are a draft.** They are not saved; the PRs are those whose merge commit or head is in the range (changes moved by cherry-pick are not mapped as PRs). The range is limited to 1 000 commits.
7. **"Latest release" only from `v` + SemVer releases.** Non-SemVer tags cannot be releases, they appear in the list only as tags.
8. **The cost of `export-subst`** is bounded by the time and concurrency limits; on large repositories the first download may be slow (for the next hour from the cache).
9. **The browser smoke test and the Docker stack verification do not run in CI** (they need Chrome and a running stack); they were run manually.
10. **Local e2e is sensitive to machine load.** While the report was being prepared the machine slowed down (the same suite took 31 s in the afternoon, 95 s in the evening; load average during the run 18–28). The full suite was run three times with the default parallelism, and each time only timeouts were seen, in different files (5 s test / 10 s hook; one test failed because of events arriving late after the previous test's timeout). No real verification failure was seen. With the same timeouts and 4 workers, 33 of 34 files passed; the remaining `history` (writes 60 commits synchronously in setup) passed 12/12 on its own. The failing files (`branch-protection`, `pull-merge`, `pull-reviews`, `repos`, `tags`) were run one by one once the load dropped, and all passed. The timeouts were not relaxed; on a clean machine the full suite runs in CI (see §7).

## 7. CI

The GitHub Actions `CI` workflow runs on every commit: lint, typecheck, unit, e2e (PostgreSQL service, real `git`), migration drift, build, Docker images and image checks, real `sshd` smoke test, gitleaks.

Because the Phase 8 commits were pushed one after another, the `c9f2f9b` (P8-02) – `6da6658` runs were cancelled by CI's concurrency rule; their content was tested in later runs. `4598d7c` (P8-06) had been committed with the `env.spec` default value test broken locally (the new `GIT_ARCHIVE_*` variables); this was fixed in `6da6658`, and from then on a gate that runs typecheck, lint and unit tests before every commit was used. The full e2e run showed that the test verifying the scheduled jobs did not include the new `archive-cache` job; fixed in `ecfb64b`. The `ecfb64b` and `1ca8a28` runs succeeded (`dd0ccfa` was cancelled because of the push that followed right after). Run 47686140968 for the last code and docs commit of Phase 8, `ef74a76`: **all three jobs succeeded** (lint/typecheck/test/build; Docker images and image checks; gitleaks). In CI: shared 183/183, API unit 381/381, web 228/228, **API e2e 491/491** (34 files, on a clean machine with the default parallelism).
