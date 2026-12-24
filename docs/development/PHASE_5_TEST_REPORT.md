# Phase 5 Test Report: Git Engine

> **Date:** 2026-12-06 · **Scope:** P5-01 – P5-12 ([plan](PHASE_5_IMPLEMENTATION_PLAN.md), [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040)) · **Status:** Awaiting product owner approval. Phase 6 not started.

## 1. Summary

The entire Phase 5 scope was implemented and tested. Git was not rewritten: the system's `git upload-pack` / `git receive-pack` speak the protocol. The platform provides the identity, authorization, hook, audit and web layers.

- **HTTPS (Smart HTTP):** clone, fetch and push via `/git/<ns>/<repo>.git/...` (protocol v0 and v2). Authentication with Basic `username:PAT`; the PAT needs the `repository:read` / `repository:write` scope. Nginx maps only the three Smart HTTP paths to the API.
- **SSH:** OpenSSH running without root in the `git-ssh` container (`2222`). Keys are read from the internal API via `AuthorizedKeysCommand`; the `tayyar-serve` forced command allows only `git-upload-pack` and `git-receive-pack`. No shell, port forwarding or `git-upload-archive`.
- **Hooks:** pre-receive and post-receive (Node, from the platform directory, whatever the repository config says). Rules: `MAINTAINER` for tags, the default branch cannot be deleted, only `refs/heads` and `refs/tags`, archived repository, write freeze, disk threshold. If the internal API is unreachable, the push is rejected. Every push is written to the audit log.
- **Internal API:** A separate Nest application and listener (`:3101`). `/internal` does not exist on the public listener. In the container it is only on the `gitint` network.
- **REST API:** SSH keys, branches (create/delete with CAS), changing the default branch, commit history (paginated, with a path filter), commit detail and diff, comparison. Clone URLs in the repository response.
- **Web:** Clone box (HTTPS/SSH), empty repository instructions, Commits, commit detail and diff, Branches, Compare tabs, SSH key settings, Git scopes in the PAT form, default branch in settings.
- **Docker:** `git-ssh` service, `gitint` network, persistent host key volume, Nginx Git mapping.

A single migration: `ssh_keys` (`pnpm db:drift`: "No difference detected"). No new npm dependency. SSH key parsing and HMAC are done with `node:crypto`. The Alpine packages `openssh-server` and `openssh-keygen` were added to the `git-ssh` image.

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker; Phase 5: +1) | 6 | ✅ 6/6 |
| `apps/git-ssh` (forced command parser, argv, environment; new) | 24 | ✅ 24/24 |
| `packages/shared` | 82 | ✅ 82/82 |
| `apps/api` unit (Phase 5: +52) | 306 | ✅ 306/306 |
| `apps/api` e2e (real PostgreSQL 18, real `git` 2.54 client and server; Phase 5: +82) | 308 | ✅ 308/308 |
| `apps/web` (Phase 5: +16) | 108 | ✅ 108/108 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 21 steps | ✅ (see §4) |
| Docker stack (`docker compose --profile full`, real `sshd`) | 19 + 6 steps | ✅ (see §5) |
| CI: real `sshd` smoke test with the `git-ssh` image | 5 steps | ✅ (see §7) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift` and `pnpm build` are clean.

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (E1–E14) and tests

e2e files are under `apps/api/test/`: `git-http` (22), `git-hooks` (14), `git-ssh` (12), `ssh-keys` (12), `branches` (10), `history` (12).

| # | Criterion | Tests | Result |
|---|---|---|---|
| E1 | HTTPS clone, fetch, push | `git-http`: first push to an empty repository, v0 and v2 clone, v2 capability advertisement, fetch + branch push + deletion, gzip body. `git-hooks`: the first push sets the default branch and `is_empty`. Smoke test: pushed content is visible in the web | ✅ |
| E2 | SSH | `git-ssh`: clone, fetch, push (v0, v2) through `tayyar-keys` and `tayyar-serve` with real `git` + a fake `ssh` script, scp-style URL, clone from the API's `cloneUrls.ssh`. Real `sshd`: CI smoke test and Docker stack (§5, §7) | ✅ |
| E3 | HTTPS authorization | `git-http`: without credentials `401` + `WWW-Authenticate` (the same for existing and non-existent repositories), wrong PAT / username that does not own it / account password `401`, cookie and Bearer are ignored, `api:*` PAT rejected, push with `repository:read` `403`, a hidden and a non-existent repository give the same `404` to a stranger, `REPORTER` push `403` + `git.push.rejected` audit entry, archived repository, out-of-scope `ADMIN` access audited | ✅ |
| E4 | Suspension | `git-http`: a suspended user's PAT `401` immediately. `git-ssh` and `ssh-keys`: a suspended user's key is not returned, SSH login is rejected | ✅ |
| E5 | Hook rules | `git-hooks`: `DEVELOPER` cannot push tags, `MAINTAINER` can; platform hooks run even if the repository config points to another hook directory; the default branch cannot be deleted; only branches and tags; write freeze and disk threshold reject with a message; if the internal API is unreachable the push is rejected (fail closed); missing, forged, expired hook token; token revocation or archiving during a push; invalid body; quarantine path outside the repository. `git-ssh`: the same hooks on SSH pushes too | ✅ |
| E6 | Push audit | `git-hooks`: `git.push` (ref, old/new SHA, credential type), force push flag, `pushed_at`, `is_empty` | ✅ |
| E7 | Injection | `git-ssh`: `git-upload-archive`, `;`, `$()`, `--upload-pack=`, path starting with `-`, `..`, absolute path, quote escaping, extra arguments are rejected; no marker file is created. `apps/git-ssh` unit (24). `git-http`: dumb HTTP and unknown service `404`/`403`, `POST` without a Git `Content-Type` `415`, not present under `/api`, hostile names `404` with no side effect | ✅ |
| E8 | Internal API | `git-hooks`: `/internal` on the public listener `404`. `ssh-keys`: internal endpoints `401` without a token / with a wrong token, every request `401` if the token is not configured. Docker stack: `:3101` not reachable from nginx and web, reachable from git-ssh (§5) | ✅ |
| E9 | SSH keys | `ssh-keys`: add/list/delete, unsupported type, RSA < 2048, malformed key and pasted private key `400`, the same key on a second account `409`, fingerprint the same as `ssh-keygen -lf`, audit. Web: `ssh-keys.test.tsx` | ✅ |
| E10 | Branches | `branches`: create/delete with CAS (`409 ref_changed`), D/F conflict, invalid name and start point, the default branch cannot be deleted, changing the default branch (`HEAD` + DB + audit), `REPORTER` `403`, `DEVELOPER` cannot change the default, PAT scopes, write freeze `503`, archived repository `403` | ✅ |
| E11 | History and diff | `history`: paginated history (cursor, path filter), commit detail (addition, deletion, rename, binary), root commit, short id, comparison (ahead/behind, no merge base), summary when a limit is exceeded; the `.gitattributes` diff driver and textconv do not run (marker file). `git-diff.spec` (including real `git`) | ✅ |
| E12 | Web | `history.test.tsx` (16), `ssh-keys.test.tsx`, `repo.test.tsx`, `security-settings.test.tsx` (Git scopes in the PAT form). HTML in diffs and commit messages appears as text. 0 CSP violations in the smoke test | ✅ |
| E13 | Persistence and limits | Docker stack: the host key fingerprint is the same when `git-ssh` is re-created. `git-http`: a push above `GIT_PUSH_MAX_BYTES` is rejected, the ref does not change. `byte-limit.spec`: HTTP body limit and gzip bomb. `git-runner.spec`: an idle transport and a disconnected client terminate the process | ✅ |
| E14 | Existing tests | All Phase 1–4 tests pass. `BranchesController`, `HistoryController` and `GitHttpController` are in the route coverage test. CI green (§7) | ✅ |

## 3. Mutation checks

To see that the tests really protect the code, the critical rules were broken one by one, the tests were run, and then the code was reverted.

| # | Broken rule | Result |
|---|---|---|
| M1 | pre-receive tag rule disabled | `git-hooks`: 2 tests broke (`DEVELOPER` tag push, hooksPath test) |
| M2 | `-c core.hooksPath` removed from HTTP `receive-pack` | `git-hooks`: the tag push was accepted when the repository config pointed elsewhere, 1 test broke |
| M3 | `core.hooksPath` enforcement removed from `tayyar-serve` | 1 unit test + the SSH hook e2e test broke. On the first attempt the e2e did not catch it (the repository config already pointed to the right place); a test that changes the repository config was added |
| M4 | The forced command allowed `git-upload-archive` | unit + e2e injection test broke |
| M5 | `expectedOid` ignored on branch deletion (no CAS) | "deletes with compare-and-swap" broke |
| M6 | Ban on deleting the default branch removed | 6 tests broke (`main` was deleted, later tests failed in a chain) |
| M7 | `--no-ext-diff` / `--no-textconv` removed from diff | The `.gitattributes` test broke (the marker file was created) |
| M8 | Diff line limit disabled | 1 e2e + 1 unit broke |
| M9 | `DiffView` line rendered with `dangerouslySetInnerHTML` | 2 web tests broke (DiffView XSS, commit detail) |
| M10 | `-c receive.maxInputSize` removed from `receive-pack` | The push size e2e test broke |

## 4. Browser smoke test (P5-09, P5-10)

`apps/web/scripts/ui-smoke.mjs`, production build + Chrome, with a temporary `ADMIN` account (suspended at the end of the test). Phase 5 steps in addition to the Phase 1–4 steps:

1. Creating a `repository:write` PAT from the web interface.
2. Rejection of an unauthenticated `git ls-remote`; clone and push with real `git` through the web origin.
3. Clone box, Branches, Commits, commit detail (`<img onerror>` in the commit message appears as text and does not run), Compare.
4. Adding an SSH key and seeing the fingerprint; deleting a branch.

Result: 21/21 steps passed, **0 CSP violations**.

## 5. Docker stack (P5-11)

`docker compose --profile full` (with the dev override, `127.0.0.1:8080` and `127.0.0.1:2222`), real `git` and `ssh` clients, a temporary user (suspended at the end of the test, test repositories moved to the trash):

| Check | Result |
|---|---|
| Clone URLs in the repository response (from `APP_ORIGINS` and `GIT_SSH_URL`) | ✅ |
| Rejection of an unauthenticated `ls-remote` through Nginx | ✅ |
| HTTPS push through Nginx, push of a 12 MiB incompressible file (above the general 10 MiB body limit) | ✅ |
| v2 clone through Nginx | ✅ |
| Dumb HTTP path (`/repo.git/HEAD`) and `/internal/*` `404` | ✅ |
| v2 clone, push and tag push through the real `sshd` | ✅ |
| HTTPS and SSH pushes together in the history; post-receive set the default branch | ✅ |
| Login without a command is rejected with a message (no shell), arbitrary commands do not run, `git-upload-archive` is rejected, port forwarding is rejected, an unknown key cannot log in | ✅ |
| `:3101` is not reachable from nginx (`api-internal` does not resolve, IPs time out / connection refused) or from web (no network access); reachable from git-ssh (`401` without a token) | ✅ |
| When the `git-ssh` container is re-created the host key fingerprint is the same, it is not regenerated | ✅ |
| `git-ssh`: UID 10001, read-only root, `cap_drop: ALL` | ✅ |
| `pnpm stack:up` / `stack:down` work directly with the token in `.env` | ✅ |

A bug was found during this verification: the `logger` option given to the internal Nest application changed Nest's global log level and silenced the main API's info logs (e.g. "Internal API listening"). The option was removed.

## 6. Known limitations

1. **No TLS (Phase 10).** The "HTTPS" clone URL is `http://` in development. Without TLS, Basic credentials travel in the clear on the network; TLS is mandatory in production.
2. **No merge requests, code review or protected branch rules** (Phase 6 and later). For now, branch protection is only "the default branch cannot be deleted" and the role rules.
3. **No tag management in the web.** Tags are created and deleted only by push (`MAINTAINER`).
4. **No archive (zip/tar) download.** `git-upload-archive` is deliberately disabled (ADR-033); archive download via the web/API was left for later phases.
5. **The diff view is plain:** no syntax highlighting, word-level diff or side-by-side view. Limits: 300 files, 5000 lines, 2 MiB; when exceeded, the file is shown as a summary. Comparison lists at most 250 commits; the branch list is limited to 1000.
6. **The hook token key is per process.** If the API is restarted while a push is running, that push is rejected; retrying is enough. A single API instance is assumed.
7. **The HTTP body limit (413) is not triggered in e2e:** git stops earlier at its own `receive.maxInputSize` limit. This second layer was verified with a unit test (including a gzip bomb).
8. **Limits are at their default values (Q3 open):** push 2 GiB, inactivity timeout 10 min, concurrent transports 8, disk threshold 1 GiB. All are set via env.
9. **No Git LFS** (Q6, out of scope).
10. **The browser smoke test and the full Docker stack verification do not run in CI** (they need Chrome and a running stack); they were run manually. In CI the `git-ssh` image is tested with a real `sshd` but against a fake internal API.
11. **No SSH in the development environment (`pnpm dev`).** `git-ssh` runs only in the Docker stack; while `GIT_SSH_URL` is empty the interface does not show an SSH URL.

## 7. CI

The GitHub Actions `CI` workflow runs on every commit: lint, unit, e2e (PostgreSQL service, HTTPS and the SSH forced command with the real `git` client), build, Docker images (non-root, the same Git version in the API and `git-ssh` images, `git-ssh` does not start without a token, `sshd -t`, health check), real `sshd` smoke test with `infrastructure/git-ssh/smoke.mjs` (push, v2 clone, API message on a rejected repository, arbitrary command rejected, UID 10001) and gitleaks.

CI ran on all Phase 5 code commits. In `5c5da2c` and `ffdada2` the `git-ssh` smoke test broke on the Linux runner: the temporary directory had 0700 permissions and was owned by the runner user, so the stub API container (UID 10001) could not read the mounted public key and every login was rejected. It was not seen locally because Docker Desktop on macOS ignores these permissions. In `9779ad1` the key was passed via an environment variable instead of a mount.

Run 47653629956 for the last code commit `9779ad1`: **all three jobs succeeded** (lint/typecheck/test/build; Docker images, image checks and the real `sshd` smoke test; gitleaks).
