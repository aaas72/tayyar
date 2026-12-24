# Git Engine Design

> **Status:** Draft v2 (after the architecture review, [ARCHITECTURE_REVIEW](ARCHITECTURE_REVIEW.md)) · **Date:** 2026-12-03 · **Target Git version:** ≥ 2.45 (development machine: 2.54)
> Related: [SYSTEM_ARCHITECTURE](SYSTEM_ARCHITECTURE.md) · [SECURITY_ARCHITECTURE §6](SECURITY_ARCHITECTURE.md#6-git-access-security)

We do not write a Git engine. The platform safely wraps the **native `git` binary** on the server ([ADR-003](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-003)). This document defines the internal structure of GitModule, the storage layout, the safe command execution contract, the transport layers (HTTPS, SSH) and the hook mechanism.

---

## 1. Separation of responsibilities

| Native Git's job | The platform's job |
|---|---|
| Object storage, pack, delta, fsck | Repository ↔ disk path mapping |
| `upload-pack` / `receive-pack` protocol | Authentication, authorization, rate limit |
| Merge computation (`merge-tree`), diff, log | Merge rules (approval, protected branch), ref update with CAS |
| Calling hooks | Policy decision inside the hook (by consulting the backend) |
| `maintenance` / `gc` | Scheduling, locking, monitoring |

## 2. GitModule internal structure

```mermaid
flowchart TB
    subgraph GitModule
        direction TB
        runner["GitRunner<br/>spawn, allowlist, env, timeout,<br/>output limit, concurrency semaphore"]
        storage["RepoStorage<br/>path from UUID, init, trash, existence check"]
        reader["GitReader<br/>refs, tree, blob, log, diff, compare"]
        writer["GitWriter<br/>create/delete branch/tag, merge, squash<br/>(CAS update-ref)"]
        validate["GitInputValidator<br/>refname, sha, path, revision"]
        http["SmartHttpController<br/>info/refs, upload-pack, receive-pack"]
        hooks["InternalHookController<br/>/internal/hooks/pre-receive, post-receive"]
    end

    repoMod["RepositoryModule"] --> storage
    repoMod --> reader
    branchMod["BranchModule"] --> writer
    commitMod["CommitModule"] --> reader
    prMod["PullRequestModule"] --> writer
    reader --> validate
    writer --> validate
    reader --> runner
    writer --> runner
    storage --> runner
    http --> runner
    http --> policy["AccessPolicy (RbacModule)"]
    hooks --> bp["BranchProtectionService (BranchModule)"]
```

> **Finalized (architecture review, 2026-12-03):** `SmartHttpController` and `InternalHookController` need higher-level modules for authorization and policy decisions. To avoid a circular dependency, these two controllers live not in `GitModule` but in **`GitTransportModule`** ([SYSTEM_ARCHITECTURE §5.2](SYSTEM_ARCHITECTURE.md#52-module-responsibilities)). `GitModule` stays pure infrastructure and knows nothing about authorization. Smart HTTP is served on `:3001/git/*`, the internal endpoints on the separate `:3101` listener ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027), [ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032)).

## 3. Storage layout

```text
/srv/git/                              (GIT_STORAGE_ROOT, volume; owner git:git, 0700)
  repositories/
    7f/2a/0193a3c0-...-6c1d7f2a.git/  (bare repo; intermediate directories = last 4 hex of the UUID, ADR-014 revision)
  trash/
    0193a3c0-...-6c1d7f2a.git/        (deleted repo, 30 days; ADR-039)
  hooks/                               (the platform's hooks; shipped with the image, read-only)
    pre-receive
    post-receive
  tmp/                                 (per-operation temporary directories; a repo is prepared here and moved into place with rename)
  home/                                (empty HOME directory for Git processes)
```

- **The path is never derived from user input.** `RepoStorage.pathFor(id)` first validates `id` with a UUID regex, then builds the path and checks that the `path.resolve` result is under `repositories/` ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014)).
- Renaming a repository or moving it to another project **changes nothing on disk**; only the DB is updated.
- The two-level directory structure prevents tens of thousands of entries in a single directory. Repo IDs are UUIDv7, so the first hex digits are a timestamp; the intermediate directories are therefore taken from the **last** 4 hex digits (the random part) ([ADR-014](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-014) revision).

### 3.1 Creating a repository

```text
git init --bare --template= --initial-branch=<default_branch> -- <tmp-path>   # no template: no sample hooks or files are copied
git -C <path> config core.hooksPath /srv/git/hooks
git -C <path> config receive.fsckObjects true
git -C <path> config transfer.fsckObjects true
git -C <path> config receive.denyNonFastForwards false   # decided in the hook, per branch rule
git -C <path> config receive.hideRefs refs/pull
git -C <path> config uploadpack.allowFilter true          # partial clone
git -C <path> config gc.auto 0                            # maintenance is done by a scheduled task
git -C <path> config core.logAllRefUpdates true           # reflog (for undo and inspection)
```

In the real implementation, `GitRunner`'s `cwd` and `--git-dir` parameters are used instead of `-C`. The lines above are for illustration only.

**Initializing with a README ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)):** `hash-object -w --stdin` (README content from stdin) → `mktree -z` → `commit-tree <tree> -m "Initial commit"` (author is the user, committer is the platform; identity and date via the `GIT_AUTHOR_*` / `GIT_COMMITTER_*` environment variables) → `update-ref refs/heads/<default> <new> 0000…` (CAS). The prepared repo is moved from `tmp/` to the `repositories/…` path with a single `rename`; if the DB transaction fails, the directory is deleted.

## 4. GitRunner: safe command execution

**Rule:** The only way to run `git` in the codebase is `GitRunner`. `child_process.exec`, `execSync`, `shell: true` and building commands with template strings are **forbidden** (enforced by a lint rule and code review). The only other file in the API that uses `child_process` is `maintenance/pg-tools.ts`, which runs `pg_dump`/`pg_restore` for backups (ADR-050 implementation note).

### 4.1 Contract (`run` written in Phase 4; `stream` with transport in Phase 5)

```ts
interface GitRunOptions {
  repoId?: string;               // if given, --git-dir is resolved from RepoStorage
  args: readonly string[];       // [subcommand, ...flags]; never a single string
  stdin?: Readable | Buffer;
  timeoutMs?: number;            // default 30 s (reads), separate for transport
  maxOutputBytes?: number;       // default 10 MiB; the process is killed if exceeded
  signal?: AbortSignal;          // the process ends if the client drops the connection
  extraEnv?: Record<string, string>; // only allowlisted keys (GIT_PROTOCOL, hook context)
}

interface GitRunner {
  run(opts: GitRunOptions): Promise<{ stdout: Buffer; stderr: string; exitCode: number }>;
  stream(opts: GitRunOptions): ChildProcess; // for transport; stdout is piped
}
```

### 4.2 Mandatory behavior

| # | Rule | Why |
|---|---|---|
| 1 | `spawn(GIT_BINARY, args, { shell: false })`, the binary is called by absolute path | Shell injection becomes impossible, `PATH` manipulation has no effect |
| 2 | `args[0]` MUST be in the **subcommand allowlist**: `init, config, rev-parse, rev-list, for-each-ref, show-ref, symbolic-ref, ls-tree, cat-file, log, diff, diff-tree, merge-base, merge-tree, hash-object, mktree, commit-tree, update-ref, tag, check-ref-format, upload-pack, receive-pack, archive, count-objects, fsck, maintenance, bundle, pack-objects` (`hash-object` and `mktree` for initializing with a README, [ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039); `pack-objects` only for copying a template's last tree into a new repo, [ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) §4) (`upload-archive` is deliberately absent, [ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033)) | Unexpected subcommands (`daemon`, `fetch`, etc.) are blocked |
| 3 | Every revision and ref value from the user is written after `--end-of-options`, every file path after `--` | Prevents a value starting with `-` from being read as a flag (e.g. `--output=/etc/...`). **Verified (Git 2.54, 2026-12-03):** `rev-parse, log, ls-tree, diff, diff-tree, cat-file, for-each-ref, merge-tree, merge-base, rev-list, archive` support `--end-of-options`. `log --end-of-options --output=/tmp/x` returned an error and no file was created. This check runs again in CI when the Git version changes. |
| 3a | Only a **full OID** is written to `cat-file --batch` / `--batch-check` (a line-based protocol). No `<rev>:<path>` expression or user input is written. | A newline in the input could inject a second request |
| 4 | Clean environment: `env` is built from scratch: `PATH=/usr/bin:/bin`, `HOME=<empty dir>`, `LC_ALL=C`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`, `GIT_LITERAL_PATHSPECS=1`, `GIT_NO_REPLACE_OBJECTS=1`, `GIT_ATTR_NOSYSTEM=1` | User/system config, pathspec magic and replace objects are disabled |
| 5 | Extra protection flags: `-c core.fsmonitor=false -c protocol.allow=never -c core.sshCommand=false -c uploadpack.allowAnySHA1InWant=false` (depending on the subcommand) | External processes and network access are blocked |
| 6 | `--no-ext-diff --no-textconv --no-color` (diff/log) | External programs cannot be run through an in-repo `.gitattributes` |
| 7 | Timeout → `SIGTERM`, `SIGKILL` after 2 s | Stuck processes do not pile up |
| 8 | If the output limit is exceeded, the process is killed and `GitOutputTooLargeError` is returned | Prevents memory exhaustion |
| 9 | Global semaphore (e.g. `GIT_MAX_CONCURRENCY=16`), separate pools for transport and reads | Limits the impact of DoS |
| 10 | stderr is truncated when logged (first 4 KB) and is **not shown** to the user in raw form. The user gets a mapped error code. | Prevents information leakage |

## 5. Input validation

| Input | Rule |
|---|---|
| Object ID | `^[0-9a-f]{40}$` (SHA-1) or `^[0-9a-f]{64}$` (SHA-256). An abbreviated SHA is accepted only in the UI and is resolved to the full SHA with `rev-parse --verify --end-of-options <x>^{commit}`. |
| Branch / tag name | Length ≤ 255, cannot start with `-`, cannot contain control characters, `..`, `@{`, `\`, `~^:?*[` or spaces. In addition, strict validation is done with `git check-ref-format --branch`. |
| Revision expression | The API accepts only a **branch name, tag name or full SHA**. Expressions like `HEAD~3` or `main^{tree}` are not accepted from outside. |
| File path | UTF-8, contains no NUL, does not start with `/`, contains no `..` component, ≤ 4096 bytes. Passed after `--` and with `GIT_LITERAL_PATHSPECS=1`. |
| Repository slug and namespace (username / project slug) | `^[a-z0-9](?:[a-z0-9._-]{0,98}[a-z0-9])?$`, cannot end with `.git`, reserved names are forbidden. Used only for DB lookups, never in a path. |

Validation is done in `GitInputValidator` and covered by fuzz tests.

## 6. Read operations

| Operation | Command (summary) | Note |
|---|---|---|
| Branch / tag list | `for-each-ref --format=%(refname)%00%(objectname)%00%(committerdate:unix) refs/heads refs/tags` | `%00`-separated. Pagination is done on the application side. |
| Ref resolution | `rev-parse --verify --end-of-options <ref>^{commit}` | |
| Directory contents | The path's entry (type and OID) with `ls-tree -z --long <commit> -- <path>`, then `ls-tree -z --long <tree-oid>` | Safe parsing with `-z`. No `<rev>:<path>` expression is used; the user's path is passed only after `--` and with `GIT_LITERAL_PATHSPECS=1`. |
| File contents | `cat-file --batch` (long-lived process, per request) or `cat-file blob <sha>` | Size is checked first with `cat-file -s`. Large/binary files are not displayed. |
| README | Find `README*` in the directory listing (`.md` first), then `cat-file blob` | Markdown is rendered on the web with `react-markdown` + `rehype-sanitize`, raw HTML does not run ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)) |
| Commit history | `log -z --format=<fields with %x00> --max-count=N --skip=M <sha> -- [path]` | Pagination: a cursor based on the last SHA is preferred over `skip` |
| Commit detail and diff | Instead of `show`: `diff-tree -r -z --numstat --find-renames <parent> <sha>` + `diff --no-ext-diff --no-textconv -U3 <parent> <sha> -- <path>` | The limit is applied by requesting the diff per file |
| Branch comparison | `merge-base <a> <b>` + `rev-list --count`, `diff <base>...<head>` | PR screen |
| Archive download | `-c tar.tar.gz.command="git archive gzip" archive --format=zip\|tar.gz --prefix=<repo>-<ref>/ --end-of-options <sha>` | Time and size limits apply. An in-repo `export-subst` attribute can cause expensive expansion, so the number of concurrent archives for the same repo is limited to 1 and the result is cached for 1 hour (keyed by `sha`, format and prefix). The output is written not to memory but to a temporary file in the cache directory ([ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) §8). |
| CI source code (Phase 12) | `archive --format=tar --end-of-options <sha>` | The runner does not run `git`; the API delivers the job's commit (bound to the leased job, full OID) as a tar stream, and the runner loads it into the container ([ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §5). The archive pool and the time/size limit are the same; it is not cached. |
| Code search index (Phase 17) | `ls-tree -r -z --long --end-of-options <sha>`; contents via `cat-file --batch` (only OIDs from `ls-tree` on stdin), size via `cat-file --batch-check` | Default branch only; the tree is compared with the blob OIDs in the index, and only changed files are read (a single path, force push included). The size is read from `ls-tree --long`; a blob over the limit is never read ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) §3). The search query does not go to Git: it runs on the index in PostgreSQL. |
| Blame (Phase 18) | `blame --porcelain --no-textconv --ignore-revs-file= <commit-oid> -- <path>` | The revision is always an OID resolved with `rev-parse` (the user's ref does not reach the command; `blame` does not accept `--` after `--end-of-options`). Text files only, 1 MiB / 5,000 lines, 10 s time limit; the result is cached in memory keyed by commit OID + path ([ADR-069](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-069)). |
| Code owners (Phase 21) | `diff --name-only -z --no-renames --no-ext-diff --no-textconv --end-of-options <base> <head>`; `ls-tree` + `cat-file` for CODEOWNERS (the target branch's OID) | Renames are not tracked; a moved file counts with both its old and new path; at most 3,000 paths and 8 MiB of output, beyond that "could not be checked". The parsed file is cached in memory by commit OID, the changed paths by base/head pair ([ADR-073](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-073)). |
| Go to file (Phase 17) | `ls-tree -r -z --name-only --end-of-options <sha>` | At most 100,000 paths; short-lived in-memory cache by commit OID ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) §8). |

## 7. Write operations

**No working tree (worktree) is used** in a bare repository. All writes are done with low-level commands.

| Operation | Method |
|---|---|
| Create branch | `update-ref refs/heads/<name> <sha> 0000…0` (create if it does not exist) |
| Delete branch | `update-ref -d refs/heads/<name> <expected-sha>` |
| Tag (annotated) | Instead of `mktag`: `tag -a -F - --end-of-options <name> <sha>` (message from stdin; tagger identity and time are given with `GIT_COMMITTER_NAME/EMAIL/DATE`: the user performing the operation, [ADR-044](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-044) §3) |
| Merge (merge commit) | 1) `merge-tree --write-tree --messages <base> <head>` → tree OID or conflict list. 2) `commit-tree <tree> -p <base> -p <head> -m <message>`. 3) `update-ref refs/heads/<target> <new> <old>` |
| Squash | The same tree with `merge-tree --write-tree`, then `commit-tree <tree> -p <base>` (single parent) |
| File change from the web ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067)) | 1) Each new content via `hash-object -w --stdin`. 2) Trees along the changed paths, bottom up: `ls-tree -z <tree>` → change entries → `mktree -z`; the mode of unchanged entries is preserved, symlink/submodule paths cannot be changed. 3) `commit-tree <tree> -p <tip>` (no parent in an empty repo). 4) Secret scan on the new commit, then `update-ref refs/heads/<branch> <new> <expected>`. No new subcommand |
| Rebase | Out of scope. `git replay` is experimental, so it will be evaluated later. |

**Concurrency:** Write operations run under `pg_advisory_xact_lock(repoId)`. `update-ref` is always called with the **expected old value** (compare-and-swap). If a push happened in between, the operation is rejected with a `REF_CHANGED` error and the user retries.

**Web commits and hooks:** The platform's own `update-ref` does not go through the pre-receive hook. So for file changes from the web, branch rules, branch protection and the secret scan are applied inside the application, with the same functions as for a push, before `update-ref`; everything after that (CI, Pages, PR head, notification) is the same `RefUpdatesService` flow as a push. If the branch has moved since the editor was opened, the change is rejected only when the same files changed (`file_changed`); otherwise it is built on top of the current tree ([ADR-067](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-067) §5).

**Commit identity:** In commits produced by the platform, `author` is the user who merges (for web edits, the user who edits). `committer` is the platform identity (`Tayyar <noreply@…>`). Signing (GPG/SSH signing) will be evaluated later with an ADR.

## 8. Transport layers

### 8.1 HTTPS: Smart HTTP ([ADR-012](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-012))

There are three endpoints in NestJS. Instead of the `git http-backend` CGI, `upload-pack` and `receive-pack` are run directly with `--stateless-rpc`. The paths in the table are **the public paths the client sees**. Nginx (Next.js in development) maps them to `/git/<ns>/<r>.git/...` routes, which are kept outside the API's global `/api` prefix. Every `*.git/*` request outside these three patterns returns 404; there is no dumb HTTP ([ADR-032](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-032)).

| Request | Authorization | Runs |
|---|---|---|
| `GET /<ns>/<r>.git/info/refs?service=git-upload-pack` | `repository.read` + scope `repository:read` | `upload-pack --stateless-rpc --advertise-refs <path>` |
| `POST /<ns>/<r>.git/git-upload-pack` | same | `upload-pack --stateless-rpc <path>` |
| `GET /<ns>/<r>.git/info/refs?service=git-receive-pack` | `repository.push` + scope `repository:write` | `receive-pack --stateless-rpc --advertise-refs <path>` |
| `POST /<ns>/<r>.git/git-receive-pack` | same | `receive-pack --stateless-rpc <path>` (with the hook environment) |

- Authentication: `Authorization: Basic base64(user:PAT)`. Without credentials, `401` + `WWW-Authenticate: Basic realm="Tayyar"` is returned. An unauthorized or non-existent repo gets the **same** response (repo existence is not leaked).
- The `Git-Protocol` header is passed to the `GIT_PROTOCOL` env only for the value `version=2`.
- If the body is gzip (`Content-Encoding: gzip`), it is decompressed as a stream, with separate limits for the compressed and decompressed size.
- On the Nginx side, `proxy_buffering off`, `proxy_request_buffering off`, a long `proxy_read_timeout` and `client_max_body_size` (e.g. 2 GiB) are set for these paths.

### 8.2 SSH: OpenSSH + forced command ([ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013))

```text
sshd_config (git-ssh container)
  Port 22                                                    # inside the container; host port Q7
  HostKey /etc/tayyar-ssh/hostkeys/ssh_host_ed25519_key         # persistent secret volume
  HostKey /etc/tayyar-ssh/hostkeys/ssh_host_rsa_key             # rsa-4096, for old clients
  PasswordAuthentication no
  KbdInteractiveAuthentication no
  PubkeyAuthentication yes
  PermitRootLogin no
  AllowUsers git
  AuthorizedKeysFile none
  AuthorizedKeysCommand /usr/local/bin/tayyar-keys %f      # asks the internal API :3101 by fingerprint
  AuthorizedKeysCommandUser tayyar-keys                      # separate, unprivileged user
  AcceptEnv GIT_PROTOCOL                                  # the only allowed variable, for protocol v2
  PermitTTY no
  AllowTcpForwarding no
  AllowStreamLocalForwarding no
  X11Forwarding no
  AllowAgentForwarding no
  PermitTunnel no
  PermitUserEnvironment no
  LoginGraceTime 20
  MaxStartups 20:50:100                                   # connection flood protection
  MaxAuthTries 3
```

`tayyar-keys` responds in this format: `restrict,command="/usr/local/bin/tayyar-serve <keyId>" ssh-ed25519 AAAA…`. If the key is not found, its owner is not `ACTIVE`, or the internal API cannot be reached, it returns **empty** and the login is rejected.

`tayyar-serve` (a small program in `apps/git-ssh`) follows these steps:

1. It parses `SSH_ORIGINAL_COMMAND` **without a shell**. It accepts only the patterns `git-upload-pack '<ns>/<r>.git'` and `git-receive-pack '<ns>/<r>.git'` (strict regex, a single single-quoted argument). `git-upload-archive` is not accepted ([ADR-033](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-033)).
2. It calls `POST /internal/git/authorize {keyId, service, path}` on the internal API (`:3101`) (with the SSH authorization token). In response it receives `repoId`, `userId` and a short-lived hook token.
3. `git-upload-pack` / `git-receive-pack` is run with `execve`. The path is derived from `repoId`. The environment is cleaned as in §4.2. `GIT_PROTOCOL` is passed only if it is `version=2`. The hook context (`TAYYAR_HOOK_TOKEN`, `TAYYAR_REPO_ID`, `TAYYAR_USER_ID`, `TAYYAR_INTERNAL_API=http://api:3101`) is added.

**Shared image rule:** `git-ssh` and `api` are built from the same base image (same Git version, same `git` UID). The hook scripts are the same file in both images.

### 8.3 Single authorization point

The HTTP, SSH and hook layers all call the `AccessPolicy.can(user, action, repository)` function. Authorization logic is kept in one place.

## 9. Hook mechanism

```mermaid
sequenceDiagram
    autonumber
    participant RP as git receive-pack
    participant PR as pre-receive (platform hook)
    participant API as InternalHookController
    participant BP as BranchProtectionService
    participant PO as post-receive

    RP->>PR: stdin: old-sha new-sha ref lines (in the quarantine environment)
    PR->>PR: for each ref, is it a force push? (merge-base --is-ancestor old new)
    PR->>API: POST /internal/hooks/pre-receive {repoId, userId, updates[], forced[]} + hook token
    API->>BP: rules: push permission, protected, force, delete, PR required
    BP-->>API: allow / deny and message
    API-->>PR: {allow: false, message}
    PR-->>RP: exit 1, the message goes to the client via stderr
    Note over RP: if not denied, objects become permanent and refs are updated
    RP->>PO: stdin: updated refs
    PO->>API: POST /internal/hooks/post-receive
    API->>API: audit git.push, repository.pushed event, pushed_at, is_empty=false
```

- Hooks are small **Node scripts** with no external dependencies. Node is already present in both images, and `curl` is not needed. The logic lives in the backend; the hook only carries information.
- **Where the hook runs:** For an HTTP push it runs in the `api` container as a child process of `receive-pack` and connects to `http://127.0.0.1:3101`. For an SSH push it runs in the `git-ssh` container and connects to `http://api:3101` (the `gitint` network).
- **Secret scanning ([ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)):** after branch protection, the API uses `git log -p -U0 <new tips> --not --all` in the quarantine environment to scan only the added lines of the commits this push brings (30 s, 64 MB). On a finding, the push is rejected with a masked message in Turkish.
- **Repo from a template ([ADR-065](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-065) §4):** while the new repo is prepared under `tmp/`, `rev-parse <branch>^{tree}`, `rev-list --objects --disk-usage` (at most 200 MB) and `rev-list --objects --no-object-names` run on the template repo. Only these objects are written with `pack-objects` into the new repo's `objects/pack` directory, then `commit-tree` (no parent) and `update-ref` (create only) are run in the new repo. The template's history is not carried over. The repo is moved into place with a single `rename`, as in ADR-039 §1.
- **Write freeze and disk:** pre-receive rejects the push with an explanatory message if the `write_freeze` flag is set (backup) or the storage free space is below the threshold.
- **Quarantine:** during `pre-receive`, new objects are in a temporary directory. Force push detection (`merge-base --is-ancestor`) is therefore done inside the hook, with the environment Git provides, and the result is sent to the API.
- Hook token: HMAC-signed, contains `repoId + userId + exp (≤ 10 min)`. The API allows access to the `/internal/hooks/*` endpoints only with this token. `/internal/*` exists only on the `:3101` listener and is **not defined at all** on the public `:3001` ([ADR-027](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-027)).
- For merges done in the web UI, the hook does not run (`update-ref` is used directly). The checks are done in `MergeabilityService` and use the same `BranchProtectionService`. The side effects of post-receive (audit `git.push`, the `repository.pushed` event, `pushed_at`) are triggered by the merge service **with the same shared function**. This way web merges and pushes leave the same trail.
- If the backend cannot be reached, the hook **rejects** (fail closed).
- **Branch protection (Phase 7, [ADR-043](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-043) §4):** pre-receive classifies each `refs/heads/*` update by operation type (create, fast-forward, force push, delete) and decides with the union of the rules that match the target. Force detection is done on the API side with `merge-base --is-ancestor` in the quarantine environment. The branch API (`POST`/`DELETE …/branches`) and web merge use the same service. Nobody can bypass a rule.

## 10. Performance and limits

The following are initial values and are configurable.

| Limit | Value |
|---|---|
| Push size (`receive.maxInputSize`, Nginx `client_max_body_size`) | 2 GiB |
| Single file view | 1 MiB (above that, a "download raw" link) |
| Diff: number of files / lines per file | 300 files / 5,000 lines (above that, summarized) |
| Read command timeout | 30 s |
| Transport timeout (inactivity) | 10 min |
| Concurrent Git processes | 16 (transport: 8, reads: 8) |
| Log page per ref | 50 commits |

If a need is measured later: Redis cache for commit metadata and the ref list (key `repoId:refsHash`), a `cat-file --batch` process pool, commit-graph files.

## 11. Maintenance and backup

- **Maintenance:** A scheduled task runs `git maintenance run --task=gc --task=commit-graph --task=pack-refs` for each repo (it is not triggered automatically, because `gc.auto=0`). Only one maintenance runs on the same repo at a time. Automatic maintenance after a push is also disabled (`receive.autogc=false`, [ADR-076](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-076)). **Implementation (2026-12-23, [ADR-081](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-081)):** every night (`REPO_MAINTENANCE_HOUR_UTC`, default 00 UTC = 03:00 Istanbul) a job walks through the repos in order; if `git count-objects -v` shows loose objects or more than two packs, it runs maintenance, otherwise it skips the repo. The time limit per repo is 15 minutes; an error skips that repo and the job continues. The result is visible in `maintenance_runs` (`repo_maintenance`) and in Admin → Maintenance; an administrator can also start it manually.
- **Integrity:** A weekly `git fsck --no-dangling` sample is run, and errors raise an alert. The sample is a window of 25 repos in ID order that shifts every week (all of them if there are 25 repos or fewer); a manually started check covers all repos. A corrupt repo opens the `repo_integrity` alert (critical); the next clean check closes it (`repo_fsck`, ADR-081).
- **Backup consistency:** The procedure write freeze → FS snapshot + DB restore point → lift the freeze is applied ([SECURITY_ARCHITECTURE §11](SECURITY_ARCHITECTURE.md#11-backup), [ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034)). In environments where a snapshot cannot be taken (e.g. development), `git bundle create --all` is used per repo. A live repo directory is never copied without a snapshot. After a restore, a reconciliation job runs: the refs are the source of truth.
- **Maintenance and backup conflict:** Maintenance (`gc`/repack) and backup do not run at the same time. Implementation (ADR-081): maintenance and the integrity check share a single lock (one at a time); before each repo, both check the backup's write freeze file, and if the file exists they stop and leave the rest to the next night. Because the backup runs from the command line, this file is used instead of the shared scheduler lock.
- **Deleted repo:** moved under `trash/<uuid>.git`; an `ADMIN` can restore it within 30 days, after which the hourly job permanently deletes the directory and the DB row ([ADR-039](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-039)). `tmp/` entries older than 1 hour are deleted by the same job.

## 12. Error cases

| Case | Behavior |
|---|---|
| Repo exists in the DB but not on disk | `REPOSITORY_STORAGE_MISSING` (500), alert, audit |
| Exists on disk but not in the DB (orphan) | The cleanup task moves it under `trash/` |
| `update-ref` CAS failure | `409 REF_CHANGED`, the user retries |
| Merge conflict | `409 MERGE_CONFLICT` and the list of conflicting files (from the `merge-tree --messages` output) |
| Timeout / limit | `504 GIT_TIMEOUT` / `413 GIT_OUTPUT_TOO_LARGE` |
| Hook cannot reach the backend | Push is rejected ("platform temporarily unavailable") |

## 13. Test strategy

- **Integration tests with real Git:** Each test creates a real bare repo in a temporary `GIT_STORAGE_ROOT` directory; fixture commits are prepared with `commit-tree`. No mocks are used.
- **Transport tests:** A real `git clone` / `git push` client is run against the test server (HTTP). SSH tests are done inside a container.
- **Security tests:** refs and paths starting with `-`, `--upload-pack=`, `$(...)`, `;`, NUL, `..`, overly long inputs, a repo containing symlinks, a repo that defines `diff=` / `filter=` drivers in `.gitattributes`, a large blob, a zip-bomb pack.
- **Fuzz:** property-based tests for `GitInputValidator` (every ref accepted as valid must also be valid according to `check-ref-format`).
