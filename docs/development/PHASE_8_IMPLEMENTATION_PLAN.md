# Phase 8: Release Implementation Plan

> **Status:** In progress · **Date:** 2026-12-06 · **Approval:** product owner (Phase 7 approval: "approved, you can move to phase 8")
> Related: [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) · [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033) · [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) · [DATABASE_DESIGN §2.3](../architecture/DATABASE_DESIGN.md) · [GIT_ENGINE_DESIGN §6–7](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §4.2](../architecture/SECURITY_ARCHITECTURE.md#42-permission-matrix-initial)

Phase 8 adds publishing versions: a tag list and annotated tags from the web, releases with SemVer validation (draft and published), a release notes draft from the commits and PRs since the previous tag, and zip and tar.gz archive downloads for a branch, tag or commit.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Tag writes need `tag.create`, releases need `release.manage` (both MAINTAINER and above); branch rules do not apply to tags | ADR-044 §1 |
| 2 | The tag of a published release cannot be moved or deleted via push or the API (no bypass) | ADR-044 §2 |
| 3 | Tags written by the platform are annotated; the tagger is the user performing the action | ADR-044 §3 |
| 4 | A release tag is `v` + SemVer 2.0.0; if it has a pre-release part, the release is a pre-release | ADR-044 §4 |
| 5 | Draft → published; if the tag does not exist it is created on publishing; a published release cannot be unpublished; deletion leaves the tag | ADR-044 §5 |
| 6 | "Latest release": the highest SemVer that is published and not a pre-release | ADR-044 §6 |
| 7 | Release notes draft: PRs merged and commits since the previous SemVer tag; not saved | ADR-044 §7 |
| 8 | Archive: generated to a file, 1-hour cache, time/size/concurrency limits | ADR-044 §8 |

## 2. Flows

**Publishing a release:** Form (tag, target, title, notes, pre-release) → `POST …/releases {draft: false}` → under the repository row lock: if the tag does not exist, `git tag -a` (with write freeze and disk checks) → `releases` record → audit `release.created` + `release.published`.

**Publishing a draft:** `POST …/releases/:tag/publish` → under the lock, the existence of the tag is checked; if it does not exist it is created at `target_sha`, if it exists the release is linked to it → `published_at`.

**Tag push:** pre-receive Phase 5 rules (`tag.create`) + rejection if the moved or deleted tag belongs to a published release (`git.push.rejected`, reason `release_tag`).

**Archive:** `GET …/download?ref&format` → the ref is resolved → if it is in the cache it is sent; otherwise (a single generation per repository) `git archive` to a temporary file → atomic rename → stream with `Content-Length`.

## 3. API surface

| Endpoint | Authorization | Description |
|---|---|---|
| `GET /api/v1/repos/:ns/:repo/tags` | `repository.read` | Tags: name, type (annotated/lightweight), commit, tagger, date, message subject, linked release; newest to oldest, at most 1 000 |
| `POST …/tags` | `tag.create` | `{name, target, message}` → annotated tag. Errors: `409 tag_exists`, `404 ref_not_found`, `400 invalid_tag`; archived `403`; freeze `503` |
| `DELETE …/tags/*name` | `tag.create` | Errors: `404 tag_not_found`, `409 tag_in_release` |
| `GET …/releases` | `repository.read` | Paginated (20); drafts only for holders of `release.manage`; `latest` marker |
| `GET …/releases/:tag` | `repository.read` (draft: `release.manage`) | Release detail |
| `POST …/releases` | `release.manage` | `{tagName, target?, title, notes, prerelease, draft}`. Errors: `400 invalid_version`, `409 release_exists`, `422 target_required`, `422 target_mismatch` |
| `PATCH …/releases/:tag` | `release.manage` | All fields on a draft; title, notes, pre-release on a published release |
| `POST …/releases/:tag/publish` | `release.manage` | Publishes the draft (`409 already_published`) |
| `DELETE …/releases/:tag` | `release.manage` | Deletes the record, the tag remains |
| `POST …/releases/generate-notes` | `release.manage` | `{tagName, target?, previousTag?}` → `{previousTag, markdown, commitCount, pullRequestCount, truncated}` |
| `GET …/download?ref=&format=zip\|tar.gz` | `repository.read` (`api:read` PAT) | File; `413 archive_too_large`, `503` busy/disk |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P8-01 | ADR-044, plan, DATABASE_DESIGN, GIT_ENGINE, SECURITY and roadmap update | – |
| P8-02 | Migration: `releases`; shared schemas and SemVer (parsing, precedence) | Unit: SemVer validation and ordering; `db:drift`; CHECK tests |
| P8-03 | Tags: reading, writing annotated tags, tag API, audit; release tag protection in pre-receive | Unit: tag list parsing; e2e: permissions, branch rules having no effect on tags, rejection of moving/deleting a release tag with real `git push` |
| P8-04 | Releases: creation, draft, publishing, editing, deletion, visibility, "latest release" | e2e: permissions, draft privacy, SemVer, tag creation, linking to a tag created by push, archived repository |
| P8-05 | Release notes draft | e2e: previous tag selection, PR and commit list, limits, Markdown escaping |
| P8-06 | Archive download: `GitRunner` file output, cache, limits, cleanup job | Unit: runner limits; e2e: zip/tar.gz content, `export-ignore`, size limit `413`, unauthorized `404`, PAT |
| P8-07 | Web: tag list and tag creation/deletion; archive download menu on the code page | Component tests |
| P8-08 | Web: release list, detail, create/edit form, notes draft, repository tab | Component tests; XSS (notes, title, tag message) |
| P8-09 | Browser smoke test, Docker stack, test report, docs | Smoke test: tag → release draft → notes → publish → archive download; rejection of deleting a release tag over SSH on the stack |

## 5. Completion criteria

| # | Criterion | Expected |
|---|---|---|
| H1 | Tag permission | Tag creation/moving/deletion via push and the API only for MAINTAINER and above; `push_min_role: DEVELOPER` and the `**` pattern do not change this; MAINTAINER can write a tag that matches a protected pattern |
| H2 | Release tag | The tag of a published release cannot be moved or deleted over HTTPS, SSH or the API (including OWNER); possible once the release is deleted |
| H3 | Annotated tag | The web/API tag is annotated, the tagger is the user, the message is correct; an existing tag is not overwritten |
| H4 | SemVer | Invalid version `400`; the pre-release flag is enforced; "latest release" by SemVer precedence |
| H5 | Release lifecycle | A draft is hidden; on publishing the tag is created or linked to an existing tag; editing rules; deletion leaves the tag; audit records |
| H6 | Release notes | The previous tag is selected correctly; the PRs and commits in the range are listed; limits and escaping |
| H7 | Archive | zip and tar.gz with the correct content; limits (`413`, `503`); cache and cleanup; unauthorized user `404` |
| H8 | Web | Tag and release screens, download menu; user content only as text or sanitized Markdown; 0 CSP violations |
| H9 | Existing tests | Phase 1–7 tests pass; new routes in the route coverage test; CI green |
