# Phase 14: Repository Templates Implementation Plan

> **Status:** Implemented, approved by the product owner (2026-12-13) ([test report](PHASE_14_TEST_REPORT.md)) · **Date:** 2026-12-12 · **Approval:** product owner (Phase 13 approval and "go ahead, in the best possible way"; the order had been discussed on 2026-12-08)
> Related: [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) · [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039) §1 · [ADR-062](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-062) §5 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §4.2 · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §4.1

With Phase 14 a repository can be marked as a template, and new repositories start with its files and a clean history. The company's shared starter project (e.g. a site skeleton with CI and `.gitignore` ready) can be opened to everyone as a "company template". For new repositories without a template, Node.js and Python `.gitignore` files are offered.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Three states: not a template / those with access / company; only an ADMIN switches to company; audit | ADR-065 §1 |
| 2 | Only the latest tree of the default branch, a single commit; history and everything else is not copied | §2 |
| 3 | Usable templates: those the user is a member of + company templates; inaccessible = not found | §3 |
| 4 | Only the tree objects via `rev-list --objects` + `pack-objects`; 200 MB limit; `pack-objects` added to the allowlist | §4 |
| 5 | Node.js and Python `.gitignore` (`.env` excluded) | §5 |
| 6 | `GET /v1/repo-templates`; `templateScope` in the repository response | §6 |

## 2. Data model (migration `phase14_repo_templates`)

| Table | Change |
|---|---|
| `repositories` | + `template_scope "TemplateScope"` (`MEMBERS` \| `EVERYONE`, `NULL` = not a template) |

## 3. API

| Endpoint | Change | Permission |
|---|---|---|
| `POST /v1/repos/:ns` | `template` (full name) or `gitignore` (`node` \| `python`) | `repository.create` + access to the template |
| `PATCH /v1/repos/:ns/:repo` | `templateScope` (`MEMBERS` \| `EVERYONE` \| `null`); switching to `EVERYONE` only by an ADMIN | `repository.settings` |
| `PUT /v1/admin/repos/:ns/:repo/template` | `{ scope, reason }`: for an ADMIN who is not a member, only the template scope, an override with a justification | system ADMIN |
| `GET /v1/repo-templates` | usable templates | session or `api:read` PAT |
| `GET /v1/repos…` | `templateScope` in the responses | `repository.read` |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P14-01 | ADR-065, plan, GIT_ENGINE §4.2 allowlist | – |
| P14-02 | Column, enum, migration, shared schemas | schema unit tests |
| P14-03 | `GitWriter.copyTree`: packing the tree objects and writing them into the new repository, size limit | unit (with real git): a file from history is not carried over, limit |
| P14-04 | Creation flow: template resolution, access, empty template, `.gitignore`, audit | e2e |
| P14-05 | Template marker: PATCH, ADMIN rule, audit; template list | e2e |
| P14-06 | Interface: new repository form, settings card, badge and "Use this template" | component tests |
| P14-07 | Smoke test, docs, test report | smoke test, 0 CSP violations |

## 5. Exit criteria

| # | Criterion |
|---|---|
| N1 | A repository created from a template contains the files on the template's default branch; a single commit, author is the person who created it |
| N2 | Files in the template's history (not in the latest state) are not present in the new repository as any object |
| N3 | A person without access cannot use a `MEMBERS` template and does not see it in the list; the `404` is the same as for not found |
| N4 | Everyone can use an `EVERYONE` template but cannot browse the repository; only an ADMIN sets `EVERYONE` |
| N5 | An empty, deleted or over-the-limit template is rejected with a clear error, no leftovers on disk |
| N6 | The `.gitignore` choice goes into the first commit; it cannot be chosen together with a template |
| N7 | Marker changes and creation from a template are in the audit log |
| N8 | Creation from a template in the smoke test, 0 CSP violations |
