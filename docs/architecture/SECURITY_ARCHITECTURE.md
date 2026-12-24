# Security Architecture

> **Status:** Draft v2 (after the architecture review, [ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md)) · **Date:** 2026-12-03
> Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [GIT_ENGINE_DESIGN](GIT_ENGINE_DESIGN.md) · [DATABASE_DESIGN](DATABASE_DESIGN.md)

The platform hosts the company's source code, so the most valuable asset is **the confidentiality and integrity of the source code**. This document defines the trust boundaries, the threats and the concrete implementation of each security principle. Here the "phase" column shows in which phase a control comes into effect. A control that is not yet implemented is not considered "present".

---

## 1. Security goals

1. **Confidentiality:** A user can see, clone and fetch only the contents of repositories they are authorized for.
2. **Integrity:** Protected branches cannot be changed outside the rules. Who changed what is traceable.
3. **Identity trustworthiness:** Argon2id, MFA, session security and rate limits are used against account takeover.
4. **Traceability:** Every security-relevant action is written to the immutable Audit Log.
5. **Resilience:** Recovery from an encrypted, independent backup is possible. Recovery is tested regularly.

## 2. Trust boundaries

```mermaid
flowchart LR
    subgraph untrusted["Untrusted zone"]
        browser["Browser"]
        gitc["git client"]
    end

    subgraph dmz["TB1: Edge"]
        nginx["Nginx<br/>TLS, size and rate limit"]
        sshd["sshd<br/>public key only,<br/>forced command"]
    end

    subgraph appz["TB2: Application (internal network)"]
        web["Next.js"]
        api["NestJS<br/>AuthN, AuthZ, validation"]
        hooks["Git hooks<br/>pre/post-receive"]
    end

    subgraph dataz["TB3: Data (internal network)"]
        pg[("PostgreSQL")]
        repos[("Bare repos")]
        secrets[("Secret files")]
    end

    browser -->|HTTPS| nginx
    gitc -->|HTTPS| nginx
    gitc -->|SSH| sshd
    nginx --> web
    nginx --> api
    web --> api
    sshd -->|"internal API (service token)"| api
    sshd -->|"git-*-pack (after authorization)"| repos
    hooks -->|"hook token"| api
    api --> pg
    api --> repos
    api -.->|read| secrets
```

| Boundary | Checks on crossing |
|---|---|
| Internet/VPN → TB1 | TLS 1.2+ (preferably 1.3), HSTS, request size and rate limit, public key only for SSH |
| TB1 → TB2 | Internal network, `X-Forwarded-*` is accepted only from Nginx (trusted proxy). git-ssh → api calls use a separate service token. |
| Inside TB2 | AuthN and AuthZ on every request, schema validation (zod), parameterized SQL, Git without a shell |
| TB2 → TB3 | Least-privilege DB role. Repo directories are owned only by the `git` user and are `0700`. Secrets are read-only files. |

## 3. Threat model (STRIDE summary)

| # | Threat | Example | Controls |
|---|---|---|---|
| T1 | **S**poofing | Login with a stolen password | Argon2id, MFA/TOTP, login rate limit, progressive lockout, audit of new devices/sessions |
| T2 | **S**poofing | Clone with a stolen PAT | Mandatory expiry date, scope, prefix for secret-scanning compatibility, `last_used` tracking, instant revocation |
| T3 | **T**ampering | Force push to a protected branch | Backend rule via the pre-receive hook. The hook directory cannot be changed by users. |
| T4 | **T**ampering | Git argument/shell injection (`--upload-pack=...`, `; rm`) | `spawn` + argument array, subcommand allowlist, `--end-of-options`, ref/sha/path validation ([GIT_ENGINE_DESIGN §4–5](GIT_ENGINE_DESIGN.md#4-gitrunner-safe-command-execution)) |
| T5 | **T**ampering | SQL injection | Prisma parameterized queries. The `$queryRawUnsafe` ban is enforced by a lint rule. |
| T6 | **R**epudiation | "I didn't make that push" | Audit Log: actor, authentication method (session/PAT/SSH key fingerprint), IP, ref changes; hash chain |
| T7 | **I**nformation disclosure | Viewing unauthorized repo contents (IDOR) | Resource-based authorization on every endpoint. Non-existent and unauthorized resources get the same response (404). |
| T8 | **I**nformation disclosure | XSS through an HTML/SVG file in a repo | Raw content is served with `text/plain` + `nosniff` + `Content-Disposition`, a separate origin is considered ([ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020)). Markdown is sanitized, CSP is applied. |
| T9 | **I**nformation disclosure | Access to another repo through path traversal | The disk path is derived not from user input but from the **repository UUID** ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014)) |
| T10 | **D**enial of service | Huge push, zip bomb, expensive diff | `client_max_body_size`, `receive.maxInputSize`, timeouts, output size limits, concurrent Git process limit |
| T11 | **D**enial of service | Login brute force | IP- and account-based rate limit, progressive delay |
| T12 | **E**levation of privilege | Getting a shell through SSH | `ForceCommand` / `command=` + `restrict` (no-pty, no-port-forwarding, no-agent, no-X11). Login shell `nologin`. |
| T13 | **E**levation of privilege | Raising one's own role | Membership change permissions: a user cannot grant a role higher than their own. The last OWNER cannot be removed. |
| T14 | **E**levation of privilege | Abusing the hook environment | The hook token is short-lived and bound to the repo and user. Hooks run only from the read-only directory managed by the platform (`core.hooksPath`). |
| T16 | **E**levation of privilege | User code running in a CI job (a script Claude wrote, a malicious dependency) reaches the host, the database or the internal API | The job runs in a throwaway container: non-root user, `cap_drop: ALL`, `no-new-privileges`, seccomp, CPU/memory/process/time limits; no Docker socket, host directory or platform volume is mounted; only the `ci-jobs` network, the firewall blocks egress to private networks; only images allowed by an ADMIN; no Docker in `api`, the socket only in `runner`. The remaining risk (container escape → host root) was accepted in ADR-060 §6; the separate VM/gVisor option is in INSTALL |
| T17 | **I**nformation disclosure | A CI secret leaks into a log or the wrong job | Secrets are write-only, stored encrypted, sent only to the leased job over the internal network; masked in logs (accident prevention, not a boundary); no value in the audit log ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §8) |
| T18 | **E**levation of privilege / **I**nformation disclosure | The JS of a site published with Pages uses the session cookie to call the API, reads another private site, or shows unreviewed content to unauthorized people through a preview | Each site and preview on a separate host name (`<label>.<PAGES_DOMAIN>`); no site is served on the application origin; the `__Host-` session cookie does not go to sites; CSRF via `Origin` + token; site login via a one-time code + a `__Host-tayyar_pages` cookie bound to the site name, tied to the main session, with an authorization check on every request; previews only for people with repo access ([ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066)) |
| T15 | **I**nformation disclosure | Takeover of an `ADMIN`/`AUDITOR` account: all repos are readable | MFA is mandatory for these roles, session lifetimes are short (idle 1 hour, absolute 12 hours). Every access to someone else's repo is written to the audit log. Bulk cloning by an admin raises an alert. |

## 4. Authorization (RBAC)

### 4.1 Model

**Basic rule:** All repositories are private. There is no public repo or "open to the whole company" repo ([ADR-025](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-025)). A user sees a repo only if:
1. They own the repo (personal repo),
2. They have been added to the repo as a collaborator,
3. The repo is in a project and they are a member of that project,
4. Their system role is `ADMIN` or `AUDITOR` (all repos, [ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026)).

Any other user **cannot see** the repo in lists, search or by URL. Even though the repo exists, the response is `404`.

**Code search ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068)):** In-repo search and "go to file" require `repository.read` (`404` for those who cannot see it). Global search ("all my repos") covers only the user's memberships: personal repos, repos of projects they are a member of, repos they are a collaborator on. The system-wide read permission of ADMIN/AUDITOR does not apply to global search. Permissions are not copied into the index; they are enforced in the database on every query; deleted repos and repos of deleted projects never appear. The search term is passed to SQL only as a parameter (escaped for `LIKE`) and never to any command; the query runs under a 5 s time limit. Search terms are not written to the audit log or the application log (they may contain passwords or keys). `.env` and key files are not indexed.

**Code suggestions ([ADR-072](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-072)):** Applying a suggestion requires `repository.push` (`404` for those who cannot read, `403` for those who can read but not write); the commit is written through the same path as a browser edit: branch protection (the rule for direct writes to a protected branch), secret scanning (`422 secret_detected` on a finding, no value in the response or audit log), write freeze, CAS with `expectedHeadOid`. If the lines changed after the suggestion was written, the suggestion is not applied (`409 suggestion_outdated`). Suggestion content is shown in the UI only as text. The audit record contains paths, a count and the commit; no suggestion content.

**Code owners ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)):** CODEOWNERS is always read from the PR's **target branch**; a PR cannot loosen the rule with its own change. An owner is only an active user with `review.approve` permission in this repository; a person named in the file without that permission is not added as a reviewer, their approval does not count, and they are shown as a warning in the file view. An author cannot approve their own change; if a file has no owner other than the author, no owner approval is required for that file. Approval counting follows the branch protection rules (including dismissing stale approvals). If the number of changed files exceeds 3,000, the check cannot be performed and the merge is blocked (it does not fail open). At most 64 KiB / 2,000 lines of the file are read. Both read endpoints require `repository.read` (`404` for those who cannot read). The audit record contains reviewer names and the PR number; no file content. Usernames and paths are shown in the UI only as text.

**Dependency security alerts ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)):** Package lists are company information and are not sent outside: matching is done in the local database, no queries go to the OSV API. Online updates are off by default; when on, only `npm/all.zip` and `PyPI/all.zip` under `ADVISORY_SOURCE_URL` are downloaded with GET (no cookies, credentials, repo or package information; a non-`http(s)` address is rejected in configuration; at most 2 GiB). Archives are read with our own zip reader without extracting them to disk: the number of entries (500,000), the decompressed size per entry (1 MiB) and in total (4 GiB), the compression ratio (1,000) and the central directory size are limited; encrypted entries and methods other than `stored`/`deflate` are rejected; the CRC is checked. Upload is open only to ADMIN, up to 512 MiB as a raw body (in Nginx, for this endpoint only), written to a temporary file with restricted permissions and deleted after the job. The lock file parsers do not use a YAML/TOML library, run in linear time, do not overflow the stack on deeply nested structures, and are limited to 20 MiB and 50,000 packages per file; a broken file is skipped and the reason is shown. Viewing alerts requires `repository.read` (`404` for those who cannot read); dismissing and reopening require `security_alert.manage` (MAINTAINER+; disabled on an archived repo). Notifications go only to active users with this permission. Audit: `security_advisories.imported` (ecosystem, source, counts), `security_alert.dismissed`/`reopened` (repo, vulnerability ID, package, reason); the dismissal note is not written to the audit log. Package name, summary and note are shown in the UI only as text; an osv.dev link is given only for values in ID format.

**Notification recipients:** Every repo-bound notification (issue, PR, CI, mention, security alert) is written only for users who are active at that moment and can still read the repo; the email copy goes through the same filter. An author, reviewer, commenter or pusher whose access was removed does not even receive the title. For PR and CI notifications this filter is applied inside `NotificationWriter`, independently of the callers.

**Mentions ([ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070)):** A user named in a text is notified only if they can read the subject; a name without access, suspended or non-existent is silently skipped, and no error is returned to the writer (existence is not leaked). A text can contain at most 50 distinct names (`422 too_many_mentions`, against bulk notification/email bombing). Code blocks, inline code, links and email addresses do not count as names. Notifications and emails do not carry the text; only the title and a link. `@` suggestions require `repository.read` (`404` for those who cannot see it) and return only people with a role in the repo (owner, collaborators, project members), at most 8 results; the system-wide read permission of ADMIN/AUDITOR does not apply to the suggestion list. The web turns `@name` into a link only for names the server returned as existing users, and only in text nodes.

**Repo templates ([ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065)):** From a repo marked as a template (`template_scope = MEMBERS`), only those who can read it can create a new repo. The only exception is the **organization template** (`EVERYONE`). Only a system ADMIN enables it: from the repo settings if they are a member, otherwise only through the admin endpoint that changes this field alone (`PUT /v1/admin/repos/:ns/:repo/template`, reason mandatory, recorded as an override in the audit log). Enabling it is audited. Anyone can create a repo from an organization template: the latest files of the default branch are copied into the new repo. The template repo itself stays private: only its name and description appear in the list, it cannot be browsed, and its history is not copied. The system-wide read permission of ADMIN/AUDITOR does not count for template use. An inaccessible template gets the same response as a non-existent one (`404 template_not_found`).

- **System role** (`users.system_role`):
  - `ADMIN`: platform administration and read access to all repos.
  - `AUDITOR`: read-only access to all repos and the audit log, no administration rights. **The company owner has this role** ([ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026)).
  - `PROJECT_MANAGER`: can create a team project (project namespace); has no other system rights ([ADR-035](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-035)).
  - `USER`: everyone else.
  - **Project creation** is only for `ADMIN` and `PROJECT_MANAGER`. Every active user can create repos in their personal namespace.
  - Only `ADMIN` manages users and system roles. There is no open registration; the first `ADMIN` is created on the server with the CLI ([ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036)).
- **Namespace ownership:** The user who owns a personal namespace counts as `OWNER` on the repos in that namespace. Every user can create repos in their own namespace.
- **Project role** (`project_members.role`): `OWNER > MAINTAINER > DEVELOPER > REPORTER`.
- **Repository role (collaborator)** (`repository_members.role`):
  - In personal repos, given to users the owner adds; this is the only way of access for everyone other than the owner.
  - In project repos, it can only raise the project role.
  - Only registered, active users can be added.
- **Effective role** = max(namespace ownership, project role, repository role). If there is none, there is no access.
- Roles and the permission matrix are **fixed in code** ([ADR-016](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-016)). Only memberships are stored in the database.

```mermaid
flowchart TD
    start["User X wants to access repo R"] --> sys{"Is X ADMIN or AUDITOR?"}
    sys -- yes --> sysread["Read permission<br/>audit: admin.repository.accessed"]
    sys -- no --> own{"Is R in X's personal namespace?"}
    own -- yes --> owner["Role: OWNER"]
    own -- no --> collab{"Is X a collaborator on R<br/>or a member of R's project?"}
    collab -- yes --> role["Role: highest membership role"]
    collab -- no --> deny["No access, response 404"]
```

#### Administrators' permissions on other people's repos

| Action | `ADMIN` | `AUDITOR` |
|---|:-:|:-:|
| Listing, browsing, clone/fetch of all repos, reading PRs and reviews | ✅ | ✅ |
| Reading the audit log | ✅ | ✅ |
| User management (create, suspend, role) | ✅ | – |
| **Administrative action** on someone else's repo: add/remove collaborator, ownership transfer, archive, delete | ✅ (reason mandatory) | – |
| Push, merge, change settings on someone else's repo | – (must first add themselves as a collaborator; this is also audited) | – |

- Every access by an administrator to someone else's repo is written to the audit log as `admin.repository.accessed` (one record per day for the same repo in the same session). Administrative actions are recorded as `admin.override` with their reason.
- **Ownership transfer:** The personal repos of a user who leaves the company can be moved by an `ADMIN` to another user or a project. The disk path does not change ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014)).
- **Transparency:** Users are told clearly, in the UI and in the usage policy, that all repos, personal repos included, are visible to administrators.

### 4.2 Permission matrix (initial)

| Permission | REPORTER | DEVELOPER | MAINTAINER | OWNER |
|---|:-:|:-:|:-:|:-:|
| `repository.read` (browse, clone, fetch) | ✅ | ✅ | ✅ | ✅ |
| `comment.create` (PR and issue comments) | ✅ | ✅ | ✅ | ✅ |
| `issue.create` (open an issue; edit and close one's own issue) | ✅ | ✅ | ✅ | ✅ |
| `issue.triage` (labels, assignee, closing/editing someone else's issue) | – | ✅ | ✅ | ✅ |
| `ci.run` (rerun, cancel a CI run; viewing needs `repository.read`, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)) | – | ✅ | ✅ | ✅ |
| `repository.push` (unprotected branch) | – | ✅ | ✅ | ✅ |
| `pull_request.create` (since there are no forks, one must be able to push the source branch) | – | ✅ | ✅ | ✅ |
| `review.approve` | – | ✅ | ✅ | ✅ |
| `pull_request.merge` (if the rules are met) | – | ✅* | ✅ | ✅ |
| `branch.protected.push` (if the rule allows it) | – | – | ✅* | ✅* |
| `release.manage`, `tag.create` | – | – | ✅ | ✅ |
| `repository.settings`, `branch_protection.manage` (including label definitions, [ADR-058](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-058); CI secrets and required checks, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060)) | – | – | ✅ | ✅ |
| `security_alert.manage`: dismiss a dependency alert with a reason and reopen it ([ADR-074](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-074)) | – | – | ✅ | ✅ |
| `repository.create` (in a project) | – | – | ✅ | ✅ |
| `member.manage`: add collaborators/members (with a role lower than one's own) | – | – | ✅ | ✅ |
| `repository.delete`, `repository.transfer`, `repository.archive`, `project.delete`, `project.settings` | – | – | – | ✅ |

\* Depends on the `merge_min_role` / `push_min_role` value in the protected branch rule ([ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043)): the rule can set the role to `DEVELOPER`, `MAINTAINER` or `OWNER`. On a protected branch, deletion, force push and (if a PR is required) direct push are closed to everyone, OWNER and ADMIN included; to loosen this, the rule is changed, which is audited. Tags are independent of branch rules: every tag write requires `tag.create`, and the tag of a published release cannot be moved or deleted by anyone ([ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) §1–2).

Every active user has the `repository.create` permission **in their own personal namespace**.

### 4.3 Implementation

```mermaid
flowchart LR
    req["HTTP request"] --> authn["AuthGuard<br/>session / PAT"]
    authn --> perm["PermissionGuard<br/>@RequirePermission('repository.push')"]
    perm --> resolve["RepositoryResolver<br/>id and membership from slug"]
    resolve --> decide{"AccessPolicy.can()"}
    decide -- yes --> svc["Service<br/>(second check: resource ownership)"]
    decide -- no --> deny["404 (hidden resource) / 403 (visible resource)"]
```

The authorization decision is made in one place: `AccessPolicy`. Controllers and the Git transport layer (HTTP, SSH, hook) call the **same** function.

## 5. Authentication

### 5.1 Password

| Parameter | Value |
|---|---|
| Algorithm | **Argon2id** (`@node-rs/argon2`, [ADR-023](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-023)) |
| Parameters (initial) | `m = 64 MiB`, `t = 3`, `p = 1`, 16-byte salt, 32-byte output. Tuned to server capacity so that login takes ~250–500 ms. Parameters are stored in the PHC string; on an upgrade, the password is rehashed during login. |
| Policy | At least 6 characters ([ADR-078](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-078); previously 12), at most 128 (limits the Argon2 cost). No complexity requirement. The password cannot contain the username (the check for the local part of the email was removed with ADR-078 §4). A local list check against common passwords is done: a short list embedded in code (Phase 2, web and API) and, in the API only, an offline breach list of ~164,000 passwords (Phase 9, [ADR-051](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-051); the ~91,000 most common 6–11 character passwords were added with ADR-078). Validation uses the shared schema on both the web and the API; the API makes the decision. |
| Change | The current password + MFA are required. After the change, **all other sessions are revoked**. |
| Reset ([ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031)) | **Phase 2:** The administrator starts it. The system generates a one-time reset link (256 bits, stored as SHA-256, valid for 24 hours). The administrator passes this link to the user through an internal company channel. The user sets a new password at first login. The operation is written to the audit log. **Once SMTP is ready (Phase 9):** self-service reset by email (valid for 30 min). In both cases all sessions and MFA intermediate sessions are revoked. If SMTP is configured, activation and reset links generated by the administrator also go directly to the user's email, and the administrator does not see the link ([ADR-053](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-053)). |
| Failed attempts | The account is **not locked** permanently, because lockout can be used to deliberately lock someone else's account (DoS). Instead, a progressive per-account delay applies: after 5 consecutive failures, `locked_until` = 1, 2, 4, 8, at most 15 min. While the delay lasts, the password is **not verified** and `429` is returned. The same counter is kept in memory for non-existent usernames, so `429` does not reveal whether the account exists. An IP-based limit applies as well (§7). Every failed attempt is written to the audit log as `auth.login.failed` (the password is not written). A successful login resets the counter. |

### 5.2 MFA / TOTP

> **Disabled for now ([ADR-061](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-061)):** with the default `MFA_ENABLED=false`, everyone logs in with a password only; the rules below apply when `MFA_ENABLED=true`. The risk and remaining measures are in ADR-061.

- RFC 6238: SHA-1, 6 digits, 30 s, ±1 step tolerance. `last_used_step` prevents reuse of the same code (and of older steps). The implementation is written with `node:crypto` HMAC and verified with the RFC 6238 test vectors (no extra dependency). The secret is 160 random bits.
- The secret is encrypted with **AES-256-GCM** (AAD: user ID). The key is the `MFA_ENCRYPTION_KEY` secret (base64, 32 bytes); rotation is supported with `MFA_ENCRYPTION_KEY_ID`.
- Enabling: the current password is required, a QR code (and the secret for manual entry) is shown, the factor is confirmed when the verification code is entered, and 10 recovery codes are shown **once**. Codes are 16 base32 characters (80 bits, `XXXX-XXXX-XXXX-XXXX`), stored as **SHA-256** and atomically **single-use**. Regenerating recovery codes requires the password and a TOTP code and invalidates the old codes.
- During MFA verification, an `MFA_PENDING` session accepts at most 5 wrong codes; on the 5th failure the session is revoked and the user has to start again with the password. A high-entropy code does not need Argon2; with Argon2, every attempt would compute 10 expensive hashes, which would open a DoS surface.
- **MFA recovery (if the device and codes are lost):** Only an `ADMIN` can reset it. Identity is verified through an internal company procedure; a reason is mandatory. All of the user's sessions and PATs are revoked and the event is written to the audit log. An `ADMIN` cannot reset their own MFA; another `ADMIN` does it.
- MFA is **mandatory** for the `ADMIN` and `AUDITOR` roles, because these roles can see all repos. A user in these roles without MFA who logs in with a password gets an `MFA_ENROLLMENT` session: they can only set up MFA, and the session is renewed when setup is complete. MFA cannot be disabled in these roles. Other users enable MFA optionally. Only in local development can this requirement be lifted with `MFA_ENFORCE=false`; in production (`NODE_ENV=production`) the API does not start with this setting ([ADR-052](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-052)).
- MFA enable, disable, recovery code use and administrator reset are written to the audit log (`auth.mfa.*`).

### 5.3 Session management

[ADR-011](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-011): Server-side sessions, not JWT.

| Topic | Decision |
|---|---|
| Token | 256-bit random value (`crypto.randomBytes(32)`, base64url). Only `sha256(token)` is stored in the DB. The token is not logged and not returned in the response body; it is only in the cookie. |
| States | `MFA_PENDING` (password correct, TOTP awaited; 5 min; only MFA verification and logout), `MFA_ENROLLMENT` (role with mandatory MFA, no factor; 15 min; only MFA setup, session info and logout), `ACTIVE` (full rights). All other endpoints require `ACTIVE`. |
| Cookie | `__Host-tayyar_session`, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no Domain. Browsers accept a `Secure` cookie for `http://127.0.0.1` / `localhost`, so `Secure` is not turned off in development either. No JWT or `localStorage` is used. |
| Lifetimes | Inactivity 8 hours, absolute 7 days. For `ADMIN`/`AUDITOR`, 1 hour and 12 hours (configurable). |
| Rotation | Every login creates a new session; if the request carries an old session cookie, that session is revoked (session fixation protection). On MFA verification, MFA setup and password change, the current session is revoked and a new token is issued. When the system role changes, all of the user's sessions are revoked. |
| Revocation | Logout, password change (all other sessions), password reset (all sessions; in addition all PATs are revoked and SSH keys are deleted, [ADR-075](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-075)), user suspension, MFA reset and role change. A user can see their active sessions and close them one by one. When a new PAT or SSH key is added to an account, the owner gets an email (without the value). |
| Suspension / deactivation | **All credentials become invalid immediately:** sessions and PATs are revoked (`revoked_at`), SSH keys are deleted (fingerprints go to the audit log; reactivation restores none of them, [ADR-057](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-057)), new logins are rejected. In addition, every session, PAT and SSH key verification checks `users.status = ACTIVE` on every use; `AuthorizedKeysCommand` returns an empty response for a suspended user. This way new incoming connections are rejected. A Git transport already in progress at that moment may complete (at most until the transport timeout). |
| Administrator setting a password and deleting a user | [ADR-077](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-077): an `ADMIN` can set another user's password with the same policy (not for their own account); the user's sessions and unused links are revoked, the password is written nowhere, and if SMTP is on the user gets an information email. Deletion requires retyping the username; a user who has left traces is anonymized (`DEACTIVATED`), and all credentials end as above. |
| `last_seen_at` | Written at most once every 60 s (no DB write on every request) |
| Lifetime check | `revoked_at`, `idle_expires_at`, `absolute_expires_at` and `users.status` are checked on every request; if any is invalid, `401`. The inactivity timeout is extended with a sliding window (written at most once every 60 s); the absolute lifetime is not extended. |

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant A as AuthController
    participant D as PostgreSQL

    B->>A: POST /api/v1/auth/login {user, password}
    A->>A: rate limit (IP + account)
    A->>D: user, status, locked_until
    A->>A: argon2id verify (dummy verify even if the user does not exist: timing equality)
    alt MFA enabled
        A->>D: session (state=MFA_PENDING, 5 min)
        A-->>B: 200 {mfaRequired: true} + cookie
        B->>A: POST /api/v1/auth/mfa {code}
        A->>D: verify TOTP, update last_used_step
        A->>D: revoke old session, new session (state=ACTIVE)
    else no MFA
        A->>D: session (state=ACTIVE; MFA_ENROLLMENT if the role requires MFA and there is no factor)
    end
    A->>D: audit auth.login.succeeded
    A-->>B: 200 + Set-Cookie __Host-tayyar_session
```

### 5.4 Personal Access Token (HTTPS Git and API)

- Format: `tyrp_` + 32 bytes base62 + 6-digit checksum. Thanks to the prefix, secret scanning tools can recognize the token.
- `sha256(token)` is stored in the DB. Since the token has high entropy, Argon2 is not needed, and verification is constant-time.
- **An expiry date is mandatory** (at most 365 days). The token is shown only once, at creation.
- Scopes: `repository:read`, `repository:write` (includes read), `api:read`, `api:write` (includes read). Repository-level (fine-grained) restriction may be added later.
- **Phase 2:** PAT creation, listing and revocation; use in the API with `Authorization: Bearer` (`api:read` for GET endpoints, `api:write` for the others). Authentication, PAT, MFA and admin endpoints can be called **only with a session**; a PAT cannot create a new PAT. Use in Git comes in Phase 5.
- **Deploy key ([ADR-082](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-082)):** a token with the `tyrd_` prefix, specific to a single repo. In Git over HTTPS it is valid only on that repo and only for reads (`upload-pack`); push gets `403`, another repo `404`, and it is not accepted by the REST API (it only reports its own deploy result). It is created by the script running on the server, with a one-time code taken from a maintainer's session; it is never typed on the server's command line. "Disconnect" invalidates it immediately.
- **Connect your computer ([ADR-080](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-080)):** The logged-in user gets a one-time, 10-minute code (session only); the script run in the terminal exchanges this code once for a PAT with only the `repository:write` scope that carries the name of that computer, and sets the git identity from the account. The password is never typed in the terminal. Only a digest of the code is stored; the code and the token are not written to the audit log or the Nginx log; the exchange endpoint is limited to 10 attempts per minute per IP.
- In Git over HTTPS, passwords are **not accepted**; only PATs are. This way MFA cannot be bypassed. If the username in basic auth does not match the token owner, `401` is returned (the mixed identity is not logged).
- Effective permission = the user's RBAC permission ∩ the token scope. If the user is not `ACTIVE`, the token is invalid.
- The `Authorization` header is not written to the Nginx access logs. The documentation does not recommend putting the token in the URL (`https://user:token@…`); a credential helper is recommended.

### 5.5 SSH public key verification

- Accepted types: `ssh-ed25519`, `ecdsa-sha2-nistp256/384/521`, `ssh-rsa` with at least 3072 bits. **DSA is rejected.**
- On adding: the format is parsed, the fingerprint is computed with `ssh-keygen -l -f -` (via stdin), and the SHA-256 fingerprint must be globally unique (the same key cannot belong to two users).
- sshd reads keys not from a file but from the internal API (`:3101`) via `AuthorizedKeysCommand`. This way a removed key and a suspended user become invalid **immediately**. If the internal API cannot be reached, the command returns empty and the login is **rejected** (fail closed).
- Returned line: `restrict,command="tayyar-serve <key-id>" <key>`.
- **Server host keys are persistent:** They are generated once at first installation (only `ed25519` and `rsa-4096`), stored in the secret volume and backed up. They do not change when the container is recreated. Otherwise users get used to accepting the "host key changed" warning, which makes MITM attacks easier. The fingerprints are published in the user documentation.

## 6. Git access security

| Control | Implementation |
|---|---|
| No shell access | The SSH user's shell is `nologin`. `restrict` + forced command. The wrapper accepts only `git-upload-pack` and `git-receive-pack`. `git-upload-archive` is **disabled** ([ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033)); archive downloads go through the web, with limits. |
| Protocol | Over SSH, only the `GIT_PROTOCOL` environment variable is accepted (`AcceptEnv GIT_PROTOCOL`, the wrapper passes only the value `version=2`). Over HTTP there is no dumb protocol; only the 3 Smart HTTP endpoints are open. |
| Internal API | The hook, key lookup and SSH authorization endpoints are on a separate port (`:3101`) and reachable only from the `gitint` network and from inside the container ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027)). Each caller uses a separate token: a read-only token for key lookup, the SSH authorization token, and an HMAC hook token bound to the repo/user and valid for at most 10 min. |
| Path resolution | `<namespace>/<repo>.git` → DB → UUID → `/srv/git/repositories/ab/cd/<uuid>.git`. User input is never used in a file path. |
| Authorization | The HTTP, SSH and hook layers use the same `AccessPolicy` function. |
| Protected branch | The `pre-receive` hook consults the backend. Hooks are bound to the platform's read-only directory with `core.hooksPath`; the `hooks/` inside the repo is not used. |
| Hidden refs | `refs/pull/*` is closed to push (`receive.hideRefs`). |
| Secret scanning on push | pre-receive searches the added lines of the new commits in the push for private keys, known token formats, connection URLs with passwords, high-entropy values with secret-like names, and `.env` files; on a finding, it rejects the push. The value is masked in the message, and there is no value in the audit log or the logs. Line marker `tayyar:allow-secret`; it can be turned off in the repo settings (audited). When a limit is exceeded, the push is accepted with a warning ([ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)). |
| Commit from the web | Editing/uploading files from the browser ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067)) does not go through the hook; the `repository.push` permission, archive state, write gate, branch rules, branch protection and secret scanning are applied inside the application with the same functions as a push. Path validation: relative, no `.`/`..`/`.git` segment, no NUL/control characters and no `\`. File 10 MB, commit 25 MB / 100 files; endpoint-specific body limit. No content in the audit log. |
| Object integrity | `receive.fsckObjects=true`, `transfer.fsckObjects=true` |
| Isolation | Repo directories are `git:git 0700`. `api` and `git-ssh` run with **the same UID (e.g. 10001) and the same base image / Git version**. A different UID would trip Git's `safe.directory` protection; a different Git version would cause drift in repo format and hook behavior. No other container mounts the volume. |
| Git version | Pinned in the image, at least 2.45. Git security advisories are tracked and patches are applied within 7 days. |

Details: [GIT_ENGINE_DESIGN](GIT_ENGINE_DESIGN.md).

## 7. Web application security

| Threat | Control |
|---|---|
| **CSRF** | `SameSite=Lax` cookie, an `Origin`/`Referer` check on all state-changing requests (login and password reset included) (the `APP_ORIGINS` list; rejected if both are missing), and a CSRF token on session requests (`X-CSRF-Token` header). The token is not stored on the server: `base64url(HMAC-SHA256(key = session token, "tayyar-csrf-v1"))`. Since the session token is in an `HttpOnly` cookie, another origin cannot compute this value; it cannot be derived from the `sha256(token)` in the DB either. The client gets the token from the `GET /api/v1/auth/session` response; it is compared in constant time. When the session is renewed, the token changes too. GET requests have no side effects. CSRF is not applied to requests with a PAT, since they use no cookie. Mutations go only from the browser to `/api`; Next.js Server Actions are not used for mutations ([SYSTEM_ARCHITECTURE §9](SYSTEM_ARCHITECTURE.md#9-frontend-architecture)). |
| **Client IP** | The API trusts the `X-Forwarded-For` value only when it comes from trusted proxies (Nginx, web) (`TRUSTED_PROXIES`, Express `trust proxy`; default `loopback`, `uniquelocal` in the `full` profile). Audit and rate limiting use the real client IP. |
| **XSS** | React's automatic escaping. Markdown → HTML output is sanitized with an allowlist (`rehype-sanitize` / DOMPurify). Strict nonce-based **CSP**: `default-src 'self'; script-src 'self' 'nonce-…'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'`. Additions for Next.js and rendering pages at request time: [ADR-037](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-037). Since the UI runs no workers, `worker-src 'none'`; Nginx also adds `Cross-Origin-Resource-Policy: same-origin` (Phase 9 ZAP scan, [report](../security/ZAP_REPORT_PHASE_9.md)). |
| **Raw file / file view** | The code viewer escapes the text. `/raw/...` responses are sent with `Content-Type: text/plain; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, and for binary files `application/octet-stream` + `Content-Disposition: attachment`. Images whose content signature is PNG/JPEG/GIF/WebP are served inline with their own type; SVG and HTML never ([ADR-020](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-020)). |
| **Pages (Phase 15)** | User HTML/JS runs only on site names under `PAGES_DOMAIN`; Nginx's pages block forwards only to `/_pages/`, and the API validates the `Host`. Responses: `nosniff`, `frame-ancestors 'self'`, `X-Robots-Tag: noindex`; only `GET`/`HEAD`. Site cookie `__Host-tayyar_pages` (`HttpOnly`, `Secure`, `SameSite=Lax`), login code valid for 60 s and single-use, `path` only a relative path. The build output is validated for path escapes, links and size, and scanned with the secret rules ([ADR-066](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-066)). |
| **SQL injection** | Only Prisma and tagged `$queryRaw`. `$queryRawUnsafe` / `$executeRawUnsafe` are banned by lint. |
| **Input validation** | All body, query and param values are validated with zod schemas (`StandardSchemaValidationPipe`). Unknown fields are rejected. |
| **Rate limiting** | Nginx: a general per-IP limit (Phase 10). Application (`@nestjs/throttler`, per endpoint and client IP; verified in the load test, [LOAD_TEST_2026-12](../development/LOAD_TEST_2026-12.md) §3): general 300/min, login 20/min, MFA verification 10/5 min, password reset completion 10/hour. Per account: progressive delay (§5.1) and 5 wrong MFA codes per session (§5.2). On exceeding a limit, `429` and `Retry-After`. In-memory on a single instance, Redis with multiple instances. |
| **Security headers** | `Strict-Transport-Security: max-age=31536000; includeSubDomains`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` (camera/microphone/geolocation off), `X-Frame-Options: DENY` |
| **Account enumeration** | Login, reset and registration responses do not reveal whether the user exists. |

## 8. Audit Log

**Recorded events (at minimum):** `auth.login.succeeded/failed`, `auth.logout`, `auth.mfa.enabled/disabled`, `auth.password.changed/reset/set_by_admin`, `session.revoked`, `pat.created/revoked/used` (first use), `device_link.issued/used`, `deploy_target.link_issued/connected/revoked`, `ssh_key.added/removed`, `user.created/suspended/role_changed/deleted`, `project.*`, `member.added/removed/role_changed`, `repository.created/deleted/archived/transferred`, `collaborator.added/removed/role_changed`, `admin.repository.accessed`, `branch_protection.*`, `git.push` (ref, old and new sha, force), `git.push.rejected`, `pull_request.merged`, `release.published`, `admin.override`.

- The record is written in **the same transaction** as the business operation. A critical operation that cannot be recorded does not count as successful. The exception is `git.push`: a push is not a DB transaction, and it is written separately in post-receive. If post-receive fails, the push has still happened; so a `git.push.attempted` record is also kept at the pre-receive stage, and the reconciliation job completes missing records.
- Metadata **never contains passwords, tokens, cookies, TOTP codes or file contents**.
- Immutability is ensured by the `tayyar_app` role having only `INSERT/SELECT` rights (Phase 2) and by a trigger. The hash chain is computed not at insert time but **by a sealing job** (to avoid a concurrency race, [DATABASE_DESIGN §3](DATABASE_DESIGN.md#3-integrity-and-concurrency)). The last hash is periodically written to WORM/external storage (Phase 9). **Phase 9 implementation ([ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049)):** the chain is computed in the database by `audit_seal()` (`SECURITY DEFINER`) every 5 minutes, `audit_verify()` verifies it daily and on request, and the last hash is written to an anchor file (`AUDIT_ANCHOR_FILE`, append-only). Export as CSV/NDJSON; the export itself is also written to the audit log.

## 9. Infrastructure and network isolation

| Control | Implementation |
|---|---|
| Docker networks | `edge` (nginx, git-ssh; the only network that publishes ports), `app` (internal: nginx, web, api), `gitint` (internal: api, git-ssh; only the internal API `:3101`), `data` (internal: api, postgres, redis). `web` is never on the `data` or `gitint` network. |
| Port publishing and internal networks | Docker does not publish the port of a container that is attached only to internal networks (tested). The main compose file is production-like and has no Postgres port. The `docker-compose.dev.yml` override attaches Postgres to an extra `devhost` network and publishes **only** `127.0.0.1:5440` ([ADR-029](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-029)). |
| Egress | Internal networks have no egress. When SMTP is needed (Phase 9), only a separate `egress-smtp` network that only `api` attaches to, or an internal company relay, is used; general internet egress is not granted. CI job containers (Phase 12) attach only to the `ci-jobs` network (bridge `tayyar-ci`): they reach the internet (or `CI_HTTP_PROXY`) to download packages and images, and the firewall blocks egress from this bridge to RFC 1918, link-local/metadata, loopback and the platform networks. `runner` reaches the internal API over the `gitint` (internal) network; job containers are not attached to this network ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §6). |
| PostgreSQL | No port is opened to the host in production. The application connects with the `tayyar_app` role (DML only), DDL belongs to `tayyar_migrator`, no superuser is used ([DATABASE_DESIGN §3.2](DATABASE_DESIGN.md#32-database-roles-adr-028)). |
| Container hardening | Non-root user (`api` and `git-ssh` share the same UID), `read_only: true` root FS (writable areas are volumes/tmpfs; `.next/cache` tmpfs for Next.js), `cap_drop: [ALL]` (on git-ssh, the minimum capabilities sshd needs are added), `no-new-privileges`, images pinned by digest, regular updates. **The Docker socket is mounted only into `runner`** (to start CI jobs, [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §4) and into no other container; `api` cannot access Docker. |
| Resource limits | CPU and memory limits per container. A concurrent Git process limit inside `api`. Disk usage alerts for Git storage and the DB (80% warning, 90% critical). If the disk fills up, pushes break off midway, so pre-receive rejects pushes below the free space threshold. |

## 10. Secret management

| Environment | Method |
|---|---|
| Development | Root `.env` (git-ignored, `chmod 600`). Template: `.env.example`, contains placeholder values only. |
| Staging/Production | Docker secrets / read-only files. No secrets are embedded in images or the compose file. Secret inventory: `DATABASE_URL_FILE` (tayyar_app), `MIGRATION_DATABASE_URL_FILE` (tayyar_migrator, only in the migration job), `MFA_ENCRYPTION_KEY_FILE` (TOTP secret encryption), `HOOK_TOKEN_SECRET_FILE` (HMAC), `SSH_KEYS_LOOKUP_TOKEN_FILE`, `SSH_AUTHORIZE_TOKEN_FILE`, `CI_RUNNER_TOKEN_FILE` (runner ↔ internal API, Phase 12), SSH host keys, TLS private key, backup encryption key (also stored outside the platform). |
| Rotation | `MFA_ENCRYPTION_KEY` is versioned with a key ID (`MFA_ENCRYPTION_KEY_ID`): during rotation the old key is provided with `MFA_PREVIOUS_ENCRYPTION_KEY` + `_ID`, a secret encrypted with the old key is read and rewritten with the new key at login; `mfa-rekey` migrates the rest (ADR-056 §12, INSTALL.md). Rotation of the DB password and internal service tokens is defined in the runbook (`docs/security/`). |
| Leak prevention | `.gitignore`, pre-commit secret scanning (e.g. gitleaks), scanning in CI, log redaction |

## 11. Backup

> **Phase 9 change ([ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050)):** Instead of a file system snapshot, `pg_dump` and a per-repo `git bundle` under a write freeze (works on any server), AES-256-GCM encryption with Node `crypto`, and a signed manifest. The RPO/RTO targets (Q8) were postponed by the product owner's decision; a backup of the whole server will be planned later. The snapshot step below remains an option that can be added to shorten the freeze if the server supports snapshots.

- **Scope:** PostgreSQL (base backup + PITR with WAL archiving), Git storage, SSH host keys and secrets (separately and with a different key).
- **Consistent backup procedure** ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)):
  1. **Write freeze:** the `maintenance.write_freeze = true` flag is set. pre-receive and the web write endpoints reject new writes with a temporary error message; reads continue. The duration is on the order of seconds.
  2. Wait for active writes to finish (per-repo advisory locks are taken).
  3. A **file system snapshot** of the Git storage is taken (LVM/ZFS/btrfs) and a restore point is marked in the DB (`pg_create_restore_point`).
  4. The freeze is lifted. The encrypted backup is copied from the snapshot in the background.
- **Forbidden:** Copying a live repo directory with `rsync`/`cp` without a snapshot. `packed-refs`, loose refs and pack files get copied at different moments, and the repo may be restored corrupt.
- **Reconciliation after restore:** The refs on disk are the source of truth. The reconciliation job reports and fixes: repos in the DB but not on disk, repos on disk but not in the DB (moved to `trash/`), PR `head_sha` values without an object (the PR is marked "update required").
- **Retention:** The backup retention period MUST be **longer** than the `trash/` purge period (30 days) (recommendation: 90 days).
- **Encryption:** Client-side encryption (e.g. restic or age). Keys are stored separately from the backup storage.
- **Independence:** The 3-2-1 rule. At least one copy is kept in a different physical location with credentials independent of the platform. The platform server cannot delete backups from the backup server (append-only / immutable target).
- **Verification:** Monthly automated restore test (`git fsck --full`, DB integrity check, reconciliation report). **Targets (final, Q8):** RPO ≤ 1 hour (continuous WAL, hourly Git snapshot), RTO ≤ 4 hours ([ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)).

## 12. Supply chain and development security

- `pnpm-lock.yaml` is committed. CI uses `pnpm install --frozen-lockfile`.
- Install scripts run only for packages in the `pnpm-workspace.yaml` → `allowBuilds` list.
- Adding a new dependency requires a justification (in the PR description). `pnpm audit` and updates are done regularly.
- No package that sends telemetry to an external service is used ([ADR-008](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-008)).

## 13. Security tests

| Type | When |
|---|---|
| Unit test: permission matrix (every role × every permission) | On every change from Phase 3 on |
| Git injection tests (refs starting with `-`, `..`, NUL, `--upload-pack`, long inputs) | Phase 5 |
| IDOR tests (another project's repo, PR, comment) | Phase 4 and later |
| CSRF, XSS (Markdown payload set), header checks | Phases 2, 4 and 9 |
| Dependency scanning, secret scanning (CI) | Phase 1 and later |
| Dynamic scanning (OWASP ZAP), external pentest | Phases 9–10 |

## 14. Control–phase mapping

| Principle | Phase |
|---|---|
| Private repositories only (no public/internal), administrator visibility | 3–4 |
| Argon2id, session, CSRF, rate limit (auth) | 2 |
| MFA/TOTP | 2 |
| RBAC, backend authorization checks | 3 |
| SQL injection protection | 1 ✅ (Prisma), lint rule 1 |
| XSS protection, CSP | 2 (basic), 4 (Markdown and file view) |
| Shell injection protection (Git) | 5 (basic `GitRunner` in 4) |
| SSH key verification, scoped PAT | 5 (PAT infrastructure in 2) |
| Protected branch | 7 (hook infrastructure in 5) |
| Audit Log | 2 (basic + INSERT-only rights), 9 (sealing, UI) |
| Least-privilege DB roles (`tayyar_app` / `tayyar_migrator`) | **1** |
| Docker network isolation | **1** (base + dev override, verification in the `full` profile), 5 (`gitint`), 10 (production hardening) |
| Secret management | 1 (development ✅, `*_FILE` support), 10 (production) |
| Encrypted and independent backup | 9–10 |
| Repository access isolation | 4–5 |
