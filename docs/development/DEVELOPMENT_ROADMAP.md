# Development Roadmap

> **Status:** Draft v2 (after the architecture review, [ARCHITECTURE_REVIEW](../architecture/ARCHITECTURE_REVIEW.md)) · **Date:** 2026-12-03
> Related: [PHASE_1_IMPLEMENTATION_PLAN](PHASE_1_IMPLEMENTATION_PLAN.md) · [SYSTEM_ARCHITECTURE](../architecture/SYSTEM_ARCHITECTURE.md)

## 1. Working rules

1. **Phase gate:** At the end of every phase a report is prepared (changes, files, test results, remaining work). The next phase does **not start** without approval.
2. **Docs first:** The code of a phase is not written without reading the relevant architecture documents. Every decision that changes the architecture is recorded in the [ADR](../decisions/ARCHITECTURE_DECISION_RECORDS.md) file.
3. **Definition of Done (for every work item):**
   - The code compiles, lint is clean, unit tests are written and pass.
   - Changed behavior is covered by an e2e or integration test (real PostgreSQL / real `git`).
   - Permission checks are in the backend and have negative tests (what does an unauthorized user get?).
   - Actions that require auditing are written to the audit log.
   - The docs and `.env.example` are updated. No secrets are committed.
   - No working feature is broken (the whole test suite is green).
4. **Incomplete work is not presented as done.** Partial deliveries are clearly marked as "incomplete" in the report.

## 2. Phase dependencies

```mermaid
flowchart LR
    F1["Phase 1<br/>Infrastructure"] --> F2["Phase 2<br/>Authentication"]
    F2 --> F3["Phase 3<br/>Authorization"]
    F3 --> F4["Phase 4<br/>Project and Repository"]
    F4 --> F5["Phase 5<br/>Git Engine"]
    F5 --> F6["Phase 6<br/>Pull Request"]
    F6 --> F7["Phase 7<br/>Code Review and<br/>Branch Protection"]
    F5 --> F8["Phase 8<br/>Release"]
    F7 --> F9["Phase 9<br/>Administration and Security"]
    F8 --> F9
    F9 --> F10["Phase 10<br/>Production"]
```

> The file browser in Phase 4 needs the Git read primitives (`GitRunner`, `GitReader`). That is why the **read part** of GitModule is done in Phase 4, and the transport and write part in Phase 5.

## 3. Phases

### Phase 1: Infrastructure
- **Goal:** A working monorepo skeleton, local environment, test and CI foundation, architecture documents.
- **Deliverables:** pnpm workspace, Next.js, NestJS, PostgreSQL (Docker Compose: production-like base + dev override), least-privileged DB roles (`tayyar_app` / `tayyar_migrator`), Prisma, liveness/readiness health, `packages/shared`, `infrastructure/` (Nginx, Dockerfile), Docker network isolation, env validation (`*_FILE`), CI.
- **Exit criterion:** [PHASE_1_IMPLEMENTATION_PLAN §5](PHASE_1_IMPLEMENTATION_PLAN.md#5-acceptance-criteria).
- **Status:** Completed (2026-12-03). C1–C13 verified, CI green: [PHASE_1_REPORT](PHASE_1_REPORT.md). Phase 2 awaiting approval.

### Phase 2: Authentication
- **Scope:**
  - User creation: the first admin via the CLI (not over HTTP), later ones by an admin; no open registration. A personal namespace is created together with the user.
  - Login/logout, Argon2id, server-side sessions, CSRF, trusted proxy / client IP.
  - Password change and **administrator-initiated** password reset (no email, [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)).
  - MFA/TOTP, recovery codes, MFA reset by an administrator.
  - Auth rate limiting with progressive delay.
  - Basic audit log (INSERT-only for `tayyar_app`).
  - PAT infrastructure (create/revoke; use in Git in Phase 5).
  - Scheduled job infrastructure ([ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030)): session/token cleanup.
  - A minimal user management API and screen (create, suspend, reset). The Phase 9 panel extends it.
  - Between Phase 2 and 3 there is only a system role check (`ADMIN` guard); full RBAC comes in Phase 3.
  - A partial index / drift check (`prisma migrate diff`) is added to CI.
- **Exit criterion:** The login → MFA → session flow is covered by e2e tests. Brute-force limits are tested. On password change and suspension, all sessions and PATs are dropped. Security headers and CSP are active. It is tested that `tayyar_app` cannot UPDATE/DELETE the audit log.
- **Dependency:** Q2 → local users ([ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036)).
- **Status:** Completed and approved by the product owner (2026-12-03). Plan: [PHASE_2_IMPLEMENTATION_PLAN](PHASE_2_IMPLEMENTATION_PLAN.md), report: [PHASE_2_TEST_REPORT](PHASE_2_TEST_REPORT.md).

### Phase 3: Authorization
- **Scope:** System roles (`ADMIN`, `AUDITOR`, `USER`), namespace ownership, project and repository (collaborator) roles, the permission matrix (in code), `AccessPolicy`, `PermissionGuard`, administrators seeing all repositories and this being written to the audit log, membership management APIs.
- **Exit criterion:** The whole role × permission matrix is verified by unit tests. IDOR negative tests exist. Tests prove that a user who has not been added cannot access, and an administrator can. Permissions are granted from a single point.
- **Scope decision ([ADR-038](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-038)):** The `projects` and `repositories` (metadata only) tables, project creation, the project member and repository collaborator APIs, and minimal project screens are in Phase 3. Creating and browsing repositories on disk stays in Phase 4.
- **Status:** Completed and approved by the product owner (2026-12-06). Plan: [PHASE_3_IMPLEMENTATION_PLAN](PHASE_3_IMPLEMENTATION_PLAN.md) · Report: [PHASE_3_TEST_REPORT](PHASE_3_TEST_REPORT.md).

### Phase 4: Project and Repository
- **Scope:** Creating personal repositories (each user in their own namespace) and project repositories (bare init), the collaborator screen (API in Phase 3), project settings and deletion (creation and members in Phase 3), listing (only accessible repositories; all repositories are private), ownership transfer (admin), archiving/soft delete, `GitRunner` + `GitReader` (read), file browser, README rendering (sanitized), raw file serving.
- **Exit criterion:** A created repository is on disk under its UUID path. A user who has not been added cannot see the repository in the list or by URL (404). `ADMIN`/`AUDITOR` see all repositories and this access is written to the audit log. README and file view tests pass with an XSS payload set.
- **Note:** There is no push yet in this phase (Phase 5). File browser tests are done with fixture repositories prepared by the test code with the `git` CLI. There is no global search in this phase (deferred); there is only filtering in the list of accessible repositories.
- **Decisions ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)):** optional initialization with a README; a deleted repository stays in the trash for 30 days, and only `ADMIN` restores it; transfer by `OWNER` (to a target they can create in) and `ADMIN` (with a reason); the archive permission is `repository.archive`; Q3 open, default limits.
- **Status:** Completed and approved by the product owner (2026-12-06). Plan: [PHASE_4_IMPLEMENTATION_PLAN](PHASE_4_IMPLEMENTATION_PLAN.md) · Report: [PHASE_4_TEST_REPORT](PHASE_4_TEST_REPORT.md).

### Phase 5: Git Engine
- **Scope:** Smart HTTP (clone/fetch/push, PAT, `/git/*` mapping), the internal API listener (`:3101`) and the `gitint` network, `apps/git-ssh` (OpenSSH + forced command, persistent host keys, a base image shared with `api`), SSH key management, hook infrastructure (pre/post-receive, write freeze and disk threshold check), listing/creating/deleting branches, commit history, diff, compare.
- **Exit criterion:** Clone/push/fetch e2e tests over HTTPS and SSH with a real `git` client (including protocol v2). The injection test set passes. An unauthorized push is rejected and written to the audit log. A suspended user's key and PAT are rejected immediately. Port `:3101` cannot be reached from Nginx or the web container. The SSH host key does not change when the container is recreated.
- **Dependency:** Q7 (SSH port).
- **Status:** Completed and approved by the product owner (2026-12-06). Plan: [PHASE_5_IMPLEMENTATION_PLAN](PHASE_5_IMPLEMENTATION_PLAN.md) · Decisions: [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) · Report: [PHASE_5_TEST_REPORT](PHASE_5_TEST_REPORT.md).

### Phase 6: Pull Request
- **Scope:** PR creation, branch comparison, reviewer assignment, PR comments, merge (merge commit / squash) and CAS, PR refs (`refs/pull/N/head`), updating a PR by push, **basic in-app notifications** (reviewer assigned, comment on a PR, PR merged). Reviewer assignment would be useless without notifications; email comes in Phase 9.
- **Additional scope (2026-12-06, product owner):** A UI design system and moving the existing screens to it, before the PR screens ([ADR-041](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-041)). PR details: [ADR-042](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-042).
- **Exit criterion:** The concurrent merge and push scenario is tested (CAS). Conflicts are reported correctly. All screens use the shared design components; accessibility checks pass in the light and dark themes.
- **Status:** Completed and approved by the product owner (2026-12-06). Plan: [PHASE_6_IMPLEMENTATION_PLAN](PHASE_6_IMPLEMENTATION_PLAN.md) · Report: [PHASE_6_TEST_REPORT](PHASE_6_TEST_REPORT.md).

### Phase 7: Code Review and Branch Protection
- **Scope:** Line comments, approve / request changes, dismissing stale approvals, required reviewers and approval count, protected branch rules (UI + hook), blocking merges without approval.
- **Exit criterion:** Attempts to bypass the rules (direct push, force push, branch deletion, merge without approval) are rejected both on the web and over Git.
- **Status:** Completed and approved by the product owner (2026-12-06). Plan: [PHASE_7_IMPLEMENTATION_PLAN](PHASE_7_IMPLEMENTATION_PLAN.md) · Decisions: [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) · Report: [PHASE_7_TEST_REPORT](PHASE_7_TEST_REPORT.md).

### Phase 8: Release
- **Scope:** Annotated tags, SemVer validation, release create/draft/publish, release notes (the list of commits and PRs since the previous tag), archive download.
- **Exit criterion:** Tags are subject to the `release.manage` permission, independent of protected branch rules.
- **Status:** Completed, awaiting product owner approval (2026-12-06). Plan: [PHASE_8_IMPLEMENTATION_PLAN](PHASE_8_IMPLEMENTATION_PLAN.md) · Decisions: [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) · Report: [PHASE_8_TEST_REPORT](PHASE_8_TEST_REPORT.md).

### Phase 9: Administration and Security
- **Scope:** A unified admin panel (on top of the user/transfer APIs from Phases 2–4; projects, system status, disk usage), audit log interface + export + sealing job (hash chain, export to WORM), email notifications and self-service password reset by email (SMTP: Q4), backup (write freeze, snapshot, encrypted copy, reconciliation job) and a restore test, security tests (ZAP, dependency and secret scanning).
- **Exit criterion:** The restore test and the reconciliation report are documented as successful. The audit chain verification job detects a tampered record. The security test report has no critical or high findings.
- **Dependency:** Q4 (SMTP), Q8 (RPO/RTO), a decision on a snapshot-capable file system on the server (LVM/ZFS/btrfs).
- **Decision (2026-12-06):** SMTP is connected through a setting ([ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048)); backup without snapshots, with `git bundle` + `pg_dump`; the Q8 targets were deferred ([ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050)); sealing with a database function ([ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049)). Plan: [PHASE_9_IMPLEMENTATION_PLAN](PHASE_9_IMPLEMENTATION_PLAN.md).

### Phase 10: Production
- **Scope:** Staging and production compose files/profiles, TLS, hardened containers, secret files, monitoring (metrics, log collection, alerts), backup/DR runbooks, installation on the company server, RPO/RTO verification.
- **Exit criterion:** Full regression on staging. A DR drill has been done. Operations runbooks are under `docs/`.
- **Decision (2026-12-07):** There is no server yet, local staging first; certificate from a file (Q5 open); access only from the company network/VPN; built-in monitoring and email alerts ([ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056)). Plan: [PHASE_10_IMPLEMENTATION_PLAN](PHASE_10_IMPLEMENTATION_PLAN.md).

### Phase 11: Issue tracking (after the roadmap, the product owner's choice)
- **Scope:** Issues per repository: labels, assignees, comments, close reason, timeline, notifications, filtered list, closing by PR merge, `#N` links.
- **Exit criterion:** K1–K9 ([plan](PHASE_11_IMPLEMENTATION_PLAN.md)); issue flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-08):** After Phase 10, issue tracking was chosen from the out-of-scope list ([ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058)); the plan was approved.

### Phase 12: Built-in CI (the product owner's choice)
- **Scope:** lint/test/build in isolated containers on push and PR, driven by `.tayyar/ci.yml` in the repository; a separate runner, live logs, CI secrets, commit statuses, checks on the PR, required checks on a protected branch.
- **Exit criterion:** L1–L9 ([plan](PHASE_12_IMPLEMENTATION_PLAN.md)); isolation tests; CI flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-08):** Webhooks were chosen first ([ADR-059](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-059), deferred); since the company has no CI tool, the choice moved to built-in CI ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)). The next candidates, in order: secret scanning on push, repository templates, preview/publishing.

### Phase 13: Secret scanning on push (the product owner's choice)
- **Scope:** In the pre-receive decision, searching the added lines of new commits for secrets (private keys, known token formats, connection URLs with passwords, high-entropy values with secret-like names, `.env` files); rejecting the push on a finding, with an explanation in Turkish with the value masked; the line marker `tayyar:allow-secret`; turning it off in the repository settings; audit.
- **Exit criterion:** M1–M7 ([plan](PHASE_13_IMPLEMENTATION_PLAN.md)); e2e push rejection; the secret value is in no record; rejection flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-12):** Started with the approval of Phase 12 ([ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)).

### Phase 14: Repository templates (the product owner's choice)
- **Scope:** Marking a repository as a template (by those with access, or a company template approved by an ADMIN), a new repository from a template without history, the template list, Node.js/Python `.gitignore` starter files, audit, UI.
- **Exit criterion:** N1–N8 ([plan](PHASE_14_IMPLEMENTATION_PLAN.md)); that history is not carried over is verified by e2e; template flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-12):** Started with the approval of Phase 13 ([ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065)).

### Phase 15: Pages (the product owner's choice, GitHub issue #1)
- **Scope:** Publishing a static site from a repository inside the company at its own address (a branch folder or built-in CI output), automatic publishing on push, PR previews, rollback, SPA and `404.html`; isolation through separate host names; visibility by repository access or company-wide (sign-in required).
- **Exit criterion:** O1–O10 ([plan](PHASE_15_IMPLEMENTATION_PLAN.md)); isolation and permissions with e2e, cookie/CSRF attempts on staging with a real browser; publish and preview flows in the smoke test, 0 CSP violations.
- **Decision (2026-12-13):** Started with the approval of Phase 14 ([ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066)). The remaining GitHub-equivalent features are in GitHub issues (#2–#19), and the order in the tracking issue #20.

### Phase 16: Editing and uploading files from the browser (GitHub issue #2)
- **Scope:** Creating, editing, renaming/moving, deleting and multi-uploading files from the browser; every change is a commit by the user; directly to an unprotected branch, a new branch + pull request on a protected branch; push rules (permissions, branch protection, secret scanning, limits) applied inside the application; protection against concurrent edits.
- **Exit criterion:** P1–P10 ([plan](PHASE_16_IMPLEMENTATION_PLAN.md)); the push rejection cases against the web endpoint with e2e; editing and upload flows in the smoke test, 0 CSP violations.
- **Decision (2026-12-13):** The next item with the approval of Phase 15 ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067)); plan approved (2026-12-13). Phase 16 completed and approved (2026-12-13).

### Phase 17: Code search (GitHub issue #3)
- **Scope:** Content search on the default branch (in this repository and across all of the user's repositories), qualifiers (`repo:`, `path:`, `ext:`, `lang:`, `case:yes`), results with lines and highlighting, pagination; go to file inside a repository. The index is in PostgreSQL (`pg_trgm`), updated in the background after a push; no separate service.
- **Exit criterion:** S1–S10 ([plan](PHASE_17_IMPLEMENTATION_PLAN.md)); permissions and special characters with e2e; a staging measurement of p95 < 2 s on 100 repositories / 1 GB of synthetic code; search flows in the smoke test, 0 CSP violations.
- **Decision (2026-12-13):** The next item in #20 with the approval of Phase 16 ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068)); the architecture, search box, results page and administrator scope were chosen by the product owner; plan approved (2026-12-13). Phase 17 completed ([test report](PHASE_17_TEST_REPORT.md)) and approved (2026-12-13).

### Phase 18: Blame view (GitHub issue #4)
- **Scope:** The commit, author and date that last changed each line of a file; lines from the same commit in a single block, an age strip, a "state before this commit" link; a Code | Blame switch in the file view. New git subcommand `blame`; no migration.
- **Exit criterion:** B1–B8 ([plan](PHASE_18_IMPLEMENTATION_PLAN.md)); the result is identical to `git blame` (unit test with real git); permission `404`; XSS test; blame flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-13):** The next item in #20 with the approval of Phase 17 ([ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069)); the block layout and the switch were chosen by the product owner; plan approved (2026-12-13); implemented and approved (2026-12-13: "Approved, move to #5"; [PHASE_18_TEST_REPORT](PHASE_18_TEST_REPORT.md)).

### Phase 19: Mentions and their notifications (GitHub issue #5)
- **Scope:** `@user` in issues, PRs and comments: a bell and (depending on the setting) email notification to that person, a profile link in the text, a suggestion list under the cursor while typing; the mentioned person becomes a participant. Migration: the `mentions` table, two notification types, `users.email_mentions`.
- **Exit criterion:** M1–M8 ([plan](PHASE_19_IMPLEMENTATION_PLAN.md)); no notification and no leak to a person who cannot read; a limit of 50 people; on edit, only new people are notified; XSS test; mention flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-13):** The next item in #20 with the approval of Phase 18 ([ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070)); the position of the suggestion list, the email setting and following were chosen by the product owner; plan approved (2026-12-13); implemented and approved (2026-12-13: "Approved, move to the next one in #20"; [PHASE_19_TEST_REPORT](PHASE_19_TEST_REPORT.md)).

### Phase 20: Code suggestions in PRs (GitHub issue #7)
- **Scope:** A ```` ```suggestion ```` block in a line comment (a single line or a range of at most 50 lines); old/new lines shown as a diff in the comment; "Apply suggestion" and batch apply as a single commit on the PR's source branch (branch protection, secret scanning, CAS); the author is whoever applies it, the suggestion author as `Co-authored-by`; "outdated" if the lines changed; the thread is resolved once applied. Migration: range and apply columns on `review_comments`, a new PR event.
- **Exit criterion:** K1–K9 ([plan](PHASE_20_IMPLEMENTATION_PLAN.md)); only someone who can write to the source branch can apply; an outdated suggestion is rejected; XSS test; suggestion flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-13):** The next item in #20 with the approval of Phase 19 ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)); the view, the line range, and resolving the thread once applied were chosen by the product owner; plan approved (2026-12-13).
- **Status:** Completed, K1–K9 met ([PHASE_20_TEST_REPORT](PHASE_20_TEST_REPORT.md)); approved by the product owner (2026-12-14).

### Phase 21: CODEOWNERS (GitHub issue #8)
- **Scope:** File owners from `CODEOWNERS` in the repository (the version on the target branch); owners automatically become reviewers when a PR is opened and on new commits; "Require approval from code owners" in branch protection (one of the owners for each file); an owner label on changed files; an error box in the `CODEOWNERS` view. Migration: a protection rule and a reviewer marker, a new PR event.
- **Exit criterion:** T1–T9 ([plan](PHASE_21_IMPLEMENTATION_PLAN.md)); the same pattern results as GitHub; a PR cannot loosen the rule; a user without access is not added; code owner flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-14):** The next item in #20 with the approval of Phase 20 ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)); the approval rule, the behavior when the author is the only owner, and the display were chosen by the product owner; plan approved (2026-12-14). Implemented, test report: [PHASE_21_TEST_REPORT](PHASE_21_TEST_REPORT.md); approved by the product owner (2026-12-14: "Approved, move to the next one in #20").

### Phase 22: Dependency security alerts (GitHub issue #18)
- **Scope:** Scanning npm and Python lock files on the default branch; OSV vulnerability data in the local PostgreSQL (daily download if there is internet, otherwise a file upload by an ADMIN); a repository "Security" tab, dismissal with a reason; a notification to MAINTAINER+ for a high/critical vulnerability; data status and a repository summary in the admin panel. Package lists are not sent outside.
- **Exit criterion:** V1–V10 ([plan](PHASE_22_IMPLEMENTATION_PLAN.md)); a vulnerable version produces an alert, a fixed version does not; upload without internet; a corrupt/malicious file or archive does not crash it; the flow in the smoke test, 0 CSP violations.
- **Decision (2026-12-14):** The next item in #20 with the approval of Phase 21 ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)); both paths for Q9, a separate Security tab and a MAINTAINER+ notification for high/critical were chosen by the product owner. Plan approved (2026-12-14). Implemented, test report: [PHASE_22_TEST_REPORT](PHASE_22_TEST_REPORT.md); approved by the product owner (2026-12-14: "ok, start, I approve").

## 4. Development flow (for this project's own repository)

- **Branch model:** Trunk-based. `main` is protected. Work is done on `feat/…`, `fix/…`, `docs/…` branches and merged through a PR.
- **Commit messages:** Conventional Commits (`feat(auth): …`, `fix(git): …`, `docs(adr): …`).
- **CI (to be set up in Phase 1):** install (frozen lockfile) → lint → typecheck → unit → e2e (with a PostgreSQL service) → build. Secret scanning is added to these as well.
- **Versioning:** Phase ends are tagged as `v0.<phase>.0` (e.g. the end of Phase 2 is `v0.2.0`).

## 5. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Git transport complexity (streams, protocol v2, large pushes) | Phase 5 delay | An early prototype and tests with a real client. `http-backend` as plan B (ADR-012). |
| Fragmented implementation of security controls | Permission gap | A single `AccessPolicy`, mandatory negative tests (DoD) |
| Very new framework versions (Next 16, Nest 12, Prisma 7) | Documentation and compatibility problems | Versions are pinned, upgrades are controlled, the bundled docs are read |
| Scope creep (issues, wiki, CI) | Schedule | The out-of-scope list. New scope is added only with an ADR and approval. |
