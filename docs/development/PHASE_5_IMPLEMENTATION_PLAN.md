# Phase 5: Git Engine Implementation Plan

> **Status:** Approved, in progress · **Date:** 2026-12-06 · **Approval:** product owner (Phase 4 approval, "a GitHub-like system")
> Related: [GIT_ENGINE_DESIGN §4, §8, §9](../architecture/GIT_ENGINE_DESIGN.md) · [SECURITY_ARCHITECTURE §5.4, §8](../architecture/SECURITY_ARCHITECTURE.md) · [SYSTEM_ARCHITECTURE §7.2–7.3](../architecture/SYSTEM_ARCHITECTURE.md) · [ADR-012](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-012) · [ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013) · [ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027) · [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032) · [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#phase-5-git-engine) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Phase 5 brings access to repositories with the real `git` client over HTTPS and SSH (clone, fetch, push), push checks (hooks), SSH key management, branch operations, commit history, diff and comparison. `git` speaks the Git protocol; the platform provides identity, authorization, hooks and audit. Pull requests are in Phase 6, branch protection in Phase 7.

## 1. Decisions

All are in [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) with their reasoning:

| # | Decision |
|---|---|
| 1 | HTTPS and SSH together; SSH host port `2222` |
| 2 | `sshd` without root (`git`, UID 10001) on `2222` inside the container; key lookup and SSH authorization use a single shared secret (`GIT_SSH_INTERNAL_TOKEN`) |
| 3 | HTTPS: Basic `username:PAT`, new scopes `repository:read` / `repository:write`; the account password is not accepted for Git |
| 4 | No identity → `401`; repository missing/hidden → `404`; no permission/scope, archived → `403`; Git `Content-Type` required on `POST` |
| 5 | The internal API is a separate Nest instance and listener (`127.0.0.1:3101`, only `gitint` in the container) |
| 6 | Hook token is an HMAC, random key per process, 60 min |
| 7 | Hooks do not start processes; force detection in the API, via a verified quarantine path; `receive-pack` always with `-c core.hooksPath=<platform>` |
| 8 | pre-receive: only `refs/heads/*`, `refs/tags/*`; `tag.create` for tags; the default branch cannot be deleted; archive, write freeze, disk threshold; fail closed |
| 9 | post-receive: `git.push` audit, `pushed_at`, `is_empty`, automatic selection if there is no default branch |
| 10 | Write freeze: the `<GIT_STORAGE_ROOT>/write-freeze` file; disk threshold `GIT_MIN_FREE_BYTES` |
| 11 | Branch API: list, create, delete (CAS), change the default branch |
| 12 | History, commit detail, comparison; diff limits 300 files / 5 000 lines / 2 MiB |
| 13 | Clone URLs: HTTPS `APP_ORIGINS[0]`, SSH `GIT_SSH_URL` (not shown if empty) |
| 14 | Q3 open: push ≤ 2 GiB, transport inactivity 10 min, 8 concurrent transports |

## 2. Flows

**HTTPS (ADR-012, ADR-032):** The client calls `/<ns>/<repo>.git/info/refs?service=…`, `/git-upload-pack`, `/git-receive-pack`. Nginx (Next.js in development) maps only these three patterns to the `/git/<ns>/<repo>.git/…` routes outside the API's global `/api` prefix, and does not buffer the body. The API authenticates the Basic credentials, resolves the repository, decides with `AccessPolicy`, and connects `upload-pack`/`receive-pack --stateless-rpc` to the request and response streams with `GitRunner.stream()`. `Git-Protocol: version=2` is passed through.

**SSH (ADR-013, ADR-040 §2):** `sshd` → `AuthorizedKeysCommand tayyar-keys %f` → internal API `GET /internal/ssh/keys` → `restrict,command="tayyar-serve <keyId>"`. `tayyar-serve` parses `SSH_ORIGINAL_COMMAND` with a strict regex, gets the authorization, repository path and hook token from the internal API `POST /internal/ssh/authorize`, and starts `git upload-pack`/`receive-pack` without a shell and with a clean environment.

**Push (GIT_ENGINE §9):** `receive-pack` → `pre-receive` hook (stdin lines + quarantine path) → internal API `POST /internal/hooks/pre-receive` → allow/deny and message → `post-receive` → `POST /internal/hooks/post-receive` → audit and repository state.

## 3. API surface

| Endpoint | Authorization | Description |
|---|---|---|
| `GET /git/:ns/:repo.git/info/refs?service=git-upload-pack` | Basic PAT `repository:read` + `repository.read` | Ref advertisement |
| `POST /git/:ns/:repo.git/git-upload-pack` | same | clone/fetch |
| `GET /git/:ns/:repo.git/info/refs?service=git-receive-pack` | Basic PAT `repository:write` + `repository.push` | |
| `POST /git/:ns/:repo.git/git-receive-pack` | same | push |
| `GET /api/v1/user/ssh-keys` | session | Own keys |
| `POST /api/v1/user/ssh-keys` | session | `{ title, key }`; type and length validation, globally unique fingerprint (`409`) |
| `DELETE /api/v1/user/ssh-keys/:id` | session | |
| `GET /api/v1/repos/:ns/:repo/branches` | `repository.read` | Branches + last commit, default marked |
| `POST /api/v1/repos/:ns/:repo/branches` | `repository.push` | `{ name, from }` |
| `DELETE /api/v1/repos/:ns/:repo/branches/*name` | `repository.push` | `{ expectedOid? }`; default branch `409` |
| `PATCH /api/v1/repos/:ns/:repo` | `repository.settings` | `defaultBranch` field added |
| `GET /api/v1/repos/:ns/:repo/commits?ref=&path=&cursor=` | `repository.read` | Pages of 50 |
| `GET /api/v1/repos/:ns/:repo/commits/:sha` | `repository.read` | Commit + diff |
| `GET /api/v1/repos/:ns/:repo/compare?base=&head=` | `repository.read` | Merge base, ahead/behind, commits, diff |
| Internal: `GET /internal/ssh/keys?fingerprint=` | `GIT_SSH_INTERNAL_TOKEN` | authorized_keys line |
| Internal: `POST /internal/ssh/authorize` | `GIT_SSH_INTERNAL_TOKEN` | `{ keyId, service, path }` → repository path + hook token |
| Internal: `POST /internal/hooks/pre-receive`, `/post-receive` | hook token | |

`cloneUrls: { https, ssh }` is added to the repository response. `repository:read` / `repository:write` can be selected when creating a PAT.

Audit actions: `git.push`, `git.push.attempted`, `git.push.rejected`, `ssh_key.added`, `ssh_key.removed`, `branch.created`, `branch.deleted`, `repository.updated` (`defaultBranch`).

## 4. Web

- Repository page: HTTPS/SSH clone box; "first push" instructions on an empty repository.
- `/<ns>/<repo>/branches`: list, create, delete (if permitted).
- `/<ns>/<repo>/commits/<ref>`: commit list (paginated); `/<ns>/<repo>/commit/<sha>`: commit detail and diff.
- `/<ns>/<repo>/compare/<base>...<head>`: comparison.
- Repository settings: default branch selection.
- `/settings/ssh-keys`: adding, listing, deleting keys. Git scopes in the PAT form.
- The diff viewer shows content as text (escaped), no `dangerouslySetInnerHTML`.

## 5. Work items

| ID | Work | Test |
|---|---|---|
| P5-01 | ADR-040, this plan, `PROJECT_STATUS.md` | Link check |
| P5-02 | `GitRunner.stream()` (transport pool, inactivity timeout, termination when the client disconnects), hook environment variables, config; PAT `repository:*` scopes | Unit + real Git |
| P5-03 | Smart HTTP controller, Basic authentication, gzip body, `/git` routes, Next.js rewrite | e2e: real `git clone/fetch/push` (v0 and v2), authorization matrix, injection |
| P5-04 | Internal API listener, hook token, hook scripts, pre/post-receive services, write freeze, disk threshold | e2e: rejection rules, fail closed, forged/expired token, audit |
| P5-05 | `ssh_keys` migration, SSH key API (parsing, fingerprint), internal SSH endpoints | Unit (key parsing, fingerprint equality with `ssh-keygen`) + e2e |
| P5-06 | `apps/git-ssh`: `tayyar-keys`, `tayyar-serve`, `sshd_config`, entry script, image | e2e: real `git` + `tayyar-serve` via `core.sshCommand` (v2), command injection set; smoke test with real `sshd` in the container |
| P5-07 | Branch API and changing the default branch | e2e (CAS, permissions, write freeze) |
| P5-08 | History, commit detail, diff, comparison | Integration with real Git + e2e (limits, rename, binary, `.gitattributes` driver does not run) |
| P5-09 | Web: clone box, branches, commits, commit detail, comparison, default branch | Component tests (diff XSS) |
| P5-10 | Web: SSH key page, PAT Git scopes | Component tests + browser smoke test |
| P5-11 | Nginx Git mapping, compose (`git-ssh`, `gitint`, host key volume, internal listener), CI (image checks, SSH smoke test) | `docker compose --profile full`: HTTPS and SSH clone/push, `:3101` not reachable from nginx/web, host key the same after re-creation |
| P5-12 | Test report, `PROJECT_STATUS.md`, README | – |

Migration: `ssh_keys` (id, user_id, title, fingerprint_sha256 unique, public_key, last_used_at, created_at). No new dependency is expected (key parsing and HMAC with `node:crypto`; `openssh-server` in the `git-ssh` image).

## 6. Completion criteria and test mapping

| # | Criterion | Expected |
|---|---|---|
| E1 | HTTPS | Clone, fetch and push with real `git` (protocol v0 and v2); the first push to an empty repository sets the default branch; pushed content is visible in the web |
| E2 | SSH | Clone, fetch, push with real `git` through `tayyar-serve` (v2); clone/push with the real `sshd` in the container |
| E3 | HTTPS authorization | Without credentials `401` + `WWW-Authenticate`; wrong PAT or username `401`; push with a `repository:read` PAT `403`; an `api:*` PAT is rejected for Git; missing/hidden repository the same `404`; `REPORTER` push `403` and a `git.push.rejected` audit entry |
| E4 | Suspension | A suspended user's PAT and SSH key are rejected immediately on both transports |
| E5 | Hook rules | `DEVELOPER` cannot push tags, `MAINTAINER` can; the default branch cannot be deleted; anything outside `refs/heads`, `refs/tags` is rejected; archived repository, write freeze, disk threshold reject with a message; if the internal API is unreachable the push is rejected; a forged, expired or other-repository hook token is rejected |
| E6 | Push audit | `git.push`: ref, old/new SHA, force flag, credential type; `pushed_at`, `is_empty` up to date |
| E7 | Injection | The SSH command set (`git-upload-archive`, `;`, `$()`, `--upload-pack=`, path starting with `-`, `..`, absolute path, quote escaping, extra arguments) is rejected with no side effect; over HTTP, dumb HTTP and an unknown `service` `404`/`403`; a `POST` without a Git `Content-Type` is rejected |
| E8 | Internal API | `/internal` does not exist on the public listener (`404`); internal endpoints without a token `401`; in the container `:3101` is not reachable from nginx and web |
| E9 | SSH keys | Add/list/delete; unsupported type, RSA < 2048, malformed key `400`; the same key on a second account `409`; fingerprint the same as `ssh-keygen -lf`; audit |
| E10 | Branches | Create/delete with CAS (`409 ref_changed`); the default branch cannot be deleted; the default branch is changed (`HEAD` and DB); `REPORTER` `403`, archived repository `403`, write freeze `503` |
| E11 | History and diff | Paginated history (including path filter), commit detail (addition/deletion/rename/binary), comparison (ahead/behind), summary when a limit is exceeded; a `.gitattributes` diff driver does not run |
| E12 | Web | Clone box, branches, commits, diff, comparison, SSH key and PAT screens; HTML in diffs and commit messages appears as text |
| E13 | Persistence and limits | The host key does not change when `git-ssh` is re-created; push size limit; the transport timeout terminates the process |
| E14 | Existing tests | Phase 1–4 tests pass; new routes in the route coverage test; CI green |
