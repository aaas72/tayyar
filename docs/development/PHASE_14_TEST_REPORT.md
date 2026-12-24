# Phase 14 Test Report: Repository Templates

> **Date:** 2026-12-12 · **Scope:** P14-01 – P14-07 ([plan](PHASE_14_IMPLEMENTATION_PLAN.md), [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065)) · **Status:** Approved by the product owner (2026-12-13)

## 1. Summary

A repository can be marked as a template from the "Template" card in its settings. A new repository starts from this template with a clean history.

- **Scope (`template_scope`):**
  - **Not a template:** default.
  - **Template:** those who can read the repository use it.
  - **Company template:** everyone uses it. Only a system ADMIN enables it. If they are a member, they enable it from the repository settings. If not, the same card asks for a justification and only the admin endpoint that changes this field alone is called: `PUT /v1/admin/repos/:ns/:repo/template`, recorded as an override in the audit log; the settings in general were not opened to overrides. Narrowing the scope is also open to the repository manager. Every change is written to the audit log as `repository.template_changed`.
- **Creating from a template:** the latest tree on the template's default branch is copied as a single `Initial commit` (author: the person who creates it).
  - Method: `rev-list --objects <tree>` in the template, then these objects are written with `pack-objects` into the new repository's `tmp/` directory, then `commit-tree` and `update-ref` run.
  - Files in the template's old commits (including a deleted secret) do not enter the new repository, not even as objects.
  - Size limit 200 MB (`rev-list --disk-usage`).
  - Only `pack-objects` was added to the allowlist.
- **Access:**
  - Usable templates: templates the user is a member of and company templates.
  - The system-wide read permission of ADMIN/AUDITOR does not count for templates.
  - An inaccessible template and a non-existent template get the same response (`404 template_not_found`).
  - A person who uses a company template cannot browse the repository (`404`).
- **Starter `.gitignore`:** Node.js (including Next.js, Vite, React) and Python. Both exclude `.env` files (except `.env.example`). It goes into the same first commit as the README.
- **Interface:**
  - The new repository form has a "Template" choice: company templates and templates you have access to are in separate groups. When a template is selected, the README and `.gitignore` options are replaced by an explanatory note. The `?template=` address preselects the choice; for an unknown template a warning appears.
  - The template repository's header has a "Template" / "Organization template" badge and a "Use this template" button.
  - The repository list has the badge.
  - Settings have a "Template" card. The "Company template" option is disabled for non-ADMINs; when selected, a confirmation question appears.

Migration: `20261212120000_phase14_repo_templates` (`TemplateScope` enum, `repositories.template_scope`, NULL = not a template). No new dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 14: +15; template name, `.gitignore` choice, template and README cannot be chosen together, `templateScope`) | 295 | ✅ 295/295 |
| `apps/api` unit (Phase 14: +5; tree copy with real `git`, history object not carried over, empty template, limit) | 554 | ✅ 554/554 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 14: +6, 1 new file) | 664 | ✅ 662/662, 2 skipped (Docker tests, as in earlier phases); a single full run |
| `apps/runner` | 40 | ✅ 36/36, 4 skipped (without Docker) |
| `apps/web` (Phase 14: +6; form, settings card, justified change by an ADMIN who is not a member, badge and button, list badge) | 374 | ✅ 374/374 |
| Browser smoke test (development, Chrome; template step added) | 34 steps | ✅ 34/34, 0 CSP violations |
| gitleaks (new files) | – | ✅ no findings |

**e2e note:** The first full runs were done under other workloads on the machine (load average 28–47). 48 tests hit the 5 s / 10 s timeout, and 6 tests also failed as a knock-on effect of these; none of them touched the template code. The last full run, done when the load dropped (about 5), passed in one go: 662/662, 2 skipped. This run was done after the ADMIN admin endpoint was added.

**Smoke test note:** in the first run the new step found the "Use this template" link on the new repository's page. The cause was in the test, not in the product: `cacheComponents` keeps the previous page (the template repository) hidden in the DOM. The check was fixed to look only at visible links (`checkVisibility()`); the second run passed 34/34.

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| N1 | A repository created from a template contains the files on the template's default branch; a single commit, author is the person who created it | e2e `N1, N2, N7` (different default branch `trunk`, a single ref, `fsck --strict`); unit; smoke test (a copy of the multi-commit `ui-repo` is a single commit, without parents) |
| N2 | Files in the template's history are not present in the new repository as objects | e2e and unit (`cat-file -e <old blob>` fails) |
| N3 | A person without access cannot use a `MEMBERS` template and does not see it in the list; the `404` is the same as for not found | e2e `N3` (outsider and ADMIN who is not a member; a collaborator can use it; cannot be used once the marker is removed) |
| N4 | Everyone can use an `EVERYONE` template but cannot browse the repository; only an ADMIN sets `EVERYONE` | e2e `N4` (403 for the project owner, PATCH 403 for an ADMIN who is not a member, an ADMIN who is a member enables it; admin endpoint: 400 without a justification, 403 for a non-ADMIN, 404 for a non-existent repository, an ADMIN who is not a member changes it with a justification and `adminOverride` in the audit log; company templates first in the list; template repository 404 for the person using it; narrowing); web component test; smoke test |
| N5 | An empty, deleted or over-the-limit template is rejected with a clear error, no leftovers on disk | e2e `N5` (empty: 409, no row and no directory, `tmp/` empty; deleted: 404); limit: unit (`too_large`, no objects written) |
| N6 | The `.gitignore` choice goes into the first commit; it cannot be chosen together with a template | e2e `N6`; shared unit; web component test |
| N7 | Marker changes and creation from a template are in the audit log | e2e (`repository.template_changed` with the previous/new scope, `template` and `gitignore` in `repository.created`) |
| N8 | Creation from a template in the smoke test, 0 CSP violations | smoke test 34/34 |

## 3. Known limitations

- **A deliberate exception to ADR-025:** the latest files of a company template become copyable by everyone; no confidential information should be put in a template (ADR-065, Consequences). The confirmation question says this.
- Content from a template does not go through the Phase 13 scan (it is the platform's own commit); pushes to the template itself were scanned.
- Creating from a template does not trigger CI; it runs on the first push.
- Out of scope: copying all branches, variable substitution in files, carrying later changes in the template over to old repositories, choosing a license file.
