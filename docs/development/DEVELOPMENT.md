# Development guide

Tayyar is a pnpm monorepo and a modular monolith. This page is for people who work on the code; for what the product does, see the [README](../../README.md).

| Path | What | Dev address |
| --- | --- | --- |
| `apps/web` | Next.js 16 (App Router, Tailwind) | 127.0.0.1:3000 |
| `apps/api` | NestJS 12 + Prisma 7 | 127.0.0.1:3001 |
| `packages/shared` | `@tayyar/shared`: zod schemas and types used by web and api | |
| `docker-compose.yml` | Production-like base: PostgreSQL 18 on an internal network, no host ports | |
| `docker-compose.dev.yml` | Dev override: PostgreSQL on 127.0.0.1:5440, Nginx on 127.0.0.1:8080, shadow DB | |
| `docker-compose.prod.yml` | Production, self-contained: TLS, secrets from files, migration job, limits, `ops` commands ([INSTALL](../operations/INSTALL.md)) | |
| `docker-compose.staging.yml` | Local staging on top of the production file (`node scripts/deploy.mjs staging …`) | 127.0.0.1:8443 |
| `infrastructure/` | Dockerfiles, Nginx config, PostgreSQL role init script | |
| `scripts/` | `check-forbidden-apis.mjs` (part of `pnpm lint`), `deploy.mjs` (secret files, staging certificates and stack) | |
| `apps/web/scripts/ui-smoke.mjs` | manual Chrome smoke test of the UI (auth, projects, repositories, Git, issues and labels, pull requests, reviews, branch protection, tags and releases, e-mail invitation, forgot password, audit, admin overview) under the real CSP; needs an API that sends to Mailpit (`UI_SMOKE_MAILPIT=http://127.0.0.1:8025`) | |

The browser only talks to one origin: in development Next.js proxies `/api/*` and `/raw/*` to the API (`rewrites`), in the `full` profile Nginx does.

## Requirements

Node.js ≥ 24, pnpm 12, Docker (Compose v2+), Git ≥ 2.45 (the API runs it directly, never through a shell; set `GIT_STORAGE_ROOT` in `.env`).

## Setup

```bash
cp .env.example .env          # replace every change-me-* value, e.g. with: openssl rand -hex 24
pnpm install                  # also builds @tayyar/shared and runs `prisma generate`
pnpm db:up                    # start PostgreSQL; the first start creates the roles (see below)
pnpm db:migrate               # apply migrations as tayyar_migrator
pnpm dev                      # shared + web + api in watch mode
```

Open http://127.0.0.1:3000: the status card shows the API and database health.

### First administrator

There is no open registration and no default password (ADR-036). Create the first `ADMIN` on the server:

```bash
pnpm admin:create --username admin --email admin@example.com --name "System Admin"
```

The command prints a one-time activation link (valid 24 h) to the terminal only, and refuses to run while an active `ADMIN` exists. Open the link, set a password, log in: an `ADMIN` must set up TOTP MFA before anything else. Further users are created by an `ADMIN` under **Users** (`/admin/users`), each with their own activation link.

| Page | What |
| --- | --- |
| `/login`, `/login/mfa` | password; TOTP or recovery code only with `MFA_ENABLED=true` |
| `/setup-password#token=…` | activation / reset link (the token stays in the URL fragment and is removed after reading) |
| `/mfa-setup` | TOTP enrollment (with `MFA_ENABLED=true`; then mandatory for `ADMIN` and `AUDITOR`) |
| `/settings/security` | password, MFA, sessions, personal access tokens |
| `/admin/users` | `ADMIN` only: create, suspend, role, reset link, MFA reset |
| `/projects` | projects you belong to (`ADMIN`/`AUDITOR`: all); `ADMIN`/`PROJECT_MANAGER` create new ones at `/projects/new` |
| `/projects/<slug>` | project details and members; `OWNER`/`MAINTAINER` manage members, an `ADMIN` outside the project only with a reason |

Sessions are HttpOnly `__Host-` cookies; the browser keeps no token in `localStorage`. Every page is served with a per-request nonce CSP (ADR-037).

### Database roles

The application never connects as the PostgreSQL superuser (ADR-028). On the first start of an empty volume, `infrastructure/docker/postgres/init/01-roles.sql` creates:

| Role | Can | Used by |
| --- | --- | --- |
| `POSTGRES_USER` (superuser) | everything | container bootstrap only |
| `tayyar_migrator` | owns the schema, DDL | Prisma CLI (`MIGRATION_DATABASE_URL`) |
| `tayyar_app` | rows only (no DDL, no migration history) | API (`DATABASE_URL`) |

The init script runs **only when the volume is empty**. After changing `TAYYAR_*_PASSWORD`, or when upgrading from a checkout older than the role setup, reset the development database (this deletes its data):

```bash
docker compose down -v && pnpm db:up && pnpm db:migrate
```

### Full stack in containers

```bash
pnpm stack:up                 # nginx + web + api + git-ssh + postgres, built from infrastructure/docker
open http://127.0.0.1:8080
pnpm stack:down
```

`git-ssh` needs `GIT_SSH_INTERNAL_TOKEN` in `.env` (`openssl rand -hex 32`); without it the container exits and `stack:up` fails.

Networks: Nginx and git-ssh are on `edge` (the dev override publishes 8080 and 2222 on 127.0.0.1); web and api share the internal `app` network; only api and PostgreSQL are on the internal `data` network; the internal API (`:3101`, hooks and SSH decisions) listens only on the internal `gitint` network, which only api and git-ssh join. All containers run as non-root with a read-only root filesystem. The `git_ssh_host_keys` volume keeps the SSH host keys across rebuilds.

### CI runner in development

Built-in CI (see [Built-in CI](#built-in-ci)) needs a runner with access to Docker. Put a shared `CI_RUNNER_TOKEN` (`openssl rand -base64 36`) in `.env`, then either

- next to `pnpm dev`: add `TAYYAR_INTERNAL_API=http://127.0.0.1:3101` (and on macOS `DOCKER_SOCKET=$HOME/.docker/run/docker.sock`, written out) to `.env` and run `pnpm ci:runner`, or
- in the container stack: `docker compose --profile full --profile ci up -d --build --wait` (stop it with `docker compose stop runner`).

The runner creates the Docker network `tayyar-ci-jobs` for the jobs on its first start. **Administration → CI** shows it as online.

### Staging (production configuration, locally)

```bash
node scripts/deploy.mjs secrets            # .staging/secrets (git-ignored); never overwrites
node scripts/deploy.mjs staging-certs      # local CA + server certificate in .staging/tls
node scripts/deploy.mjs staging up -d --build --wait
curl --cacert .staging/tls/ca.crt https://127.0.0.1:8443/api/health/ready
node scripts/deploy.mjs staging run --rm admin-create --username … --email … --name "…"
node scripts/deploy.mjs staging down       # add -v to delete the data
```

HTTPS on 127.0.0.1:8443 (8088 redirects), Git SSH on 127.0.0.1:2223, Mailpit (TLS) on 127.0.0.1:8026. Production: [INSTALL](../operations/INSTALL.md).

## Using Git

Every repository page shows its clone addresses.

- **HTTPS:** create a personal access token with a `repository:read` or `repository:write` scope (Settings → Security) and use it as the password, with your username: `git clone http://127.0.0.1:8080/<namespace>/<repo>.git`. `api:*` tokens, the account password and session cookies are not accepted by Git.
- **SSH:** add your public key (Settings → SSH keys; ed25519, ECDSA or RSA ≥ 2048) and clone `ssh://git@127.0.0.1:2222/<namespace>/<repo>.git`. There is no shell: only clone, fetch and push.

Pushes go through the platform's hooks: tags need `MAINTAINER` (whatever the branch rules say), the tag of a published release can be neither moved nor deleted, the default branch cannot be deleted, only `refs/heads/*` and `refs/tags/*` are accepted, archived repositories are read-only, and every push is audited. Branches, commit history, commit diffs and comparisons are in the web UI and under `/api/v1/repos/<ns>/<repo>/{branches,commits,compare}`.

### Push refused: possible secret (ADR-064)

Every push is scanned for secrets in the lines it adds: private keys, known token formats (AWS, GitHub, GitLab, Slack, Google, Stripe, OpenAI, Anthropic, npm, SendGrid, Twilio, Tayyar tokens), database URLs with a password, long random values assigned to names like `password`/`secret`/`api_key`, and filled-in `.env` files. Placeholders, `.env.example`, lock files and local databases (`localhost`) do not count. When something is found the push is refused and Git shows the file, line, rule and only the first four characters of the value. To fix it:

1. Remove the value from the code; read it from an environment variable or a CI secret (repository settings).
2. Rewrite the commit: `git commit --amend` for the last one, `git rebase -i` for older ones; push again.
3. If the value is real, revoke it at the provider and create a new one.

For a false positive add the comment `tayyar:allow-secret` to that line. A maintainer can turn scanning off under **Settings → Security** (audited; not recommended).

### Repository templates (ADR-065)

Any repository can be a template: **Settings → Template**. Choose *Template* to offer it to everyone who can read the repository. Choose *Company template* to offer it to the whole company; only a system ADMIN can pick this one. An ADMIN who is not a member of the repository gets the same card, gives a reason, and the change is recorded as an audited override (`PUT /api/v1/admin/repos/<ns>/<repo>/template`). No other setting opens up this way. A template shows **Use this template** on its page, and its name appears in the **Template** list of the new repository form. The new repository starts with the template's default-branch files as one `Initial commit` by you. History, branches, tags, issues, members, CI secrets and settings are not copied.

The repository itself stays private. People who use a company-wide template see only its name and description, but they get its files: keep secrets out of templates.

Without a template, the form also offers a starter `.gitignore`: Node.js (Next.js, Vite, React) or Python. Both keep `.env` files out (`.env.example` stays in). API: `GET /api/v1/repo-templates`, `POST /api/v1/repos/<ns>` with `template: "<ns>/<repo>"` or `gitignore: "node" | "python"`.

## Editing files in the browser

Small changes do not need a clone (ADR-067). On a branch, people who can push see:

- **Edit** (pencil) on a text file: a plain editor with line numbers, **Preview** for Markdown and **Changes** for the line diff. Changing the path at the top renames or moves the file.
- **Delete** (bin) on a file.
- **Add file → Create new file / Upload files** on a folder: type a path (`docs/yeni.md` makes the folder), or drop files and whole folders. An empty repository offers both on its first page.

**Commit changes…** opens the commit window: message, optional description, and where the commit goes: straight to the branch, or to a new branch (`<username>-patch-<n>`) with a pull request. A protected branch that requires pull requests only offers the second. Every save is one commit, authored by you; line endings and a byte order mark are kept.

The rules of a push apply: permission, archived repositories, branch protection, the write freeze and secret scanning (a key is refused with its line and a masked value; `tayyar:allow-secret` marks a false alarm). If someone changed the same file while you were editing, nothing is overwritten: the window says so, and you copy your text, reload and apply it again. Changes to other files do not stop you. CI, Pages and open pull requests follow a browser commit as they follow a push.

Limits: 10 MB per file, 25 MB and 100 files per commit (`WEB_COMMIT_MAX_FILE_BYTES`, `WEB_COMMIT_MAX_BYTES`, `WEB_COMMIT_MAX_FILES`). Binary files, symbolic links and submodules cannot be edited; files can be replaced by an upload. Larger work belongs in a clone.

## Code search

The box at the top of every page searches code (ADR-068); `/` puts the cursor in it. Inside a repository it searches that repository; the list under the box also offers **all repositories** and files whose name matches. Results show the file, the matching lines with one line around them and the match highlighted; a line number opens the file at that line. Filters on the left narrow by repository and language.

- Words must all appear in the file; `"quoted text"` is searched as one phrase. Every character is plain text (no wildcards, no regular expressions). Search ignores case unless you press **Aa** or add `case:yes`.
- Qualifiers: `repo:namespace/name`, `path:src/`, `ext:ts`, `lang:typescript`.
- The search covers the default branch of the repositories you belong to (personal, project member, collaborator). ADMIN and AUDITOR are no exception in the global search; they can open a repository and search inside it. A search across repositories needs words of at least three characters.
- Not indexed: binary files, files over 512 KB, minified files, `node_modules/`, lock files, `.env` files and key files. A push is searchable within seconds; until then the results say the repository is being indexed.
- **Go to file** (or `t`) on a repository page finds a file by name on any branch or tag.

The index lives in PostgreSQL (`pg_trgm`) and takes about two to three times the size of the code. Its rows are not backed up: after a restore it is rebuilt from Git. The admin system page shows its state and can rebuild it.

## Pull requests

Open one from **Compare** (two branches of the same repository; forks do not exist), or `POST /api/v1/repos/<ns>/<repo>/pulls`. The pull request page has the conversation (description, comments in Markdown, events), the commits and the changed files. Pushing to the source branch updates the pull request (`git push` prints `pull request #N updated.`; a force push is marked). Pushing the head into the target by hand marks it merged.

- **Merge:** merge commit or squash, done by the platform without a worktree (author: you, committer: the platform). Conflicts are listed with their files; resolve them locally and push to the source branch. If the branch or the target moved while you looked, the merge is refused (`409 head_changed` / `target_changed`) and you retry. After a merge the source branch can be deleted (and restored) from the pull request page.
- **Who may do what:** open and request reviewers: DEVELOPER and up; merge: DEVELOPER and up; comment: REPORTER and up; edit title and description: the author or a MAINTAINER; close and reopen: the author or whoever may merge. Archived repositories are read-only.
- **Reviewers:** up to 10 users who may review in the repository (DEVELOPER and up), not the author. A reviewer can be marked *required* (DEVELOPER and up); removing a required reviewer or the mark needs MAINTAINER.
- **Reviews:** on **Changed files**, the `+` next to a line number adds a line comment; comments wait in your browser until **Finish review** sends them as one review: *Comment*, *Approve* or *Request changes* (approve and request changes: DEVELOPER and up, never the author). Each reviewer's latest approval or change request counts. Line comments follow later pushes (unchanged lines move, changed lines are marked outdated); threads take replies and can be resolved. MAINTAINERs can dismiss a review with a message.
- **Notifications:** review requests, reviews, comments, closes and merges appear under the bell in the top bar (`/notifications`). Nobody is notified of their own action, and notifications of a repository you can no longer read are hidden. Read notifications are deleted after 180 days. Email comes in Phase 9.
- **Fetching a pull request:** `git fetch origin refs/pull/<N>/head` (read only).

## Issues

Every repository has **Issues** in its menu, with the number of open issues (ADR-058). Issues and pull requests share one number sequence per repository: `#12` is either an issue or a pull request, and opening the wrong kind's URL forwards to the right page.

- **Who does what:** `REPORTER` and up open issues and comment, and edit or close their own issues; `DEVELOPER` and up also label, assign, edit and close anyone's issues; `MAINTAINER` and up manage the repository's labels (`/<ns>/<repo>/labels`, with **Add suggested labels** for bugs, improvements, questions and documentation). An archived repository is read only.
- **List:** a split view like an inbox: the list on the left (open/closed counts, **Filter** for assignee incl. "Unassigned", author and labels, **Sort**, title search of at least 2 characters, 25 per page), the selected issue on the right where it can be commented on, labelled, assigned and closed without leaving the list. On narrow screens the list and the issue take turns. Filters and the selected issue stay in the URL; **Open full page** opens the issue page. The dashboard shows the open issues assigned to you.
- **Closing:** "Completed" or "Not planned"; reopening is always possible. A pull request whose description says `closes #N` (also `fixes`, `resolves`, `kapatır`, not inside code) is listed on issue N and closes it as completed when it is merged into the default branch, by the web merge or a direct push. Merging into another branch closes nothing.
- **Markdown:** `#N` in issue and pull request texts links to that number in the same repository.
- **Notifications:** the author and assignees hear about closing and reopening; a new assignee hears about the assignment; comments reach the author, assignees and earlier commenters. Only people who can still read the repository are notified, in the app and, if they want, by e-mail without the text. A user may open or comment on at most 30 issues and comments a minute.

## Branch protection

Repository **Settings → Branch protection rules** (MAINTAINER and up; up to 50 rules per repository). A rule's pattern is a branch name or uses `*` (any characters except `/`) and `**` (anything): `main`, `release/*`, `**`. When several rules match a branch, the strictest value of each setting applies. Defaults for a new rule:

| Setting | Default |
| --- | --- |
| Changes must come through a pull request (no direct push, no force push) | on |
| Required approvals (0–10) | 1 |
| A new push dismisses earlier approvals | on |
| A standing change request blocks the merge | on |
| Allow force push (only when pull requests are not required) | off |
| Allow deletion | off |
| Lowest role that may push or create the branch | MAINTAINER |
| Lowest role that may merge into it | DEVELOPER |

The rules hold everywhere: `git push` over HTTPS and SSH (refused with a `protected branch` message and audited), the branch API, and merges in the web UI (`409 merge_blocked` with the missing approvals, change requests or required reviewers; `403 merge_role_required`). There is no bypass, not for the repository owner and not for an ADMIN: to make an exception, change the rule (the change is audited). Protected branches are labelled in the branch list.

## Tags and releases

- **Tags** (repository tab **Releases → Tags**, `/<ns>/<repo>/tags`): every tag with its kind (annotated or lightweight), tagger, commit and release, plus zip and tar.gz downloads. Creating, moving and deleting tags, by push or in the UI, needs `MAINTAINER`; branch protection rules do not apply to tags and do not widen this. Tags made in the UI are annotated, with you as the tagger.
- **Releases** (`/<ns>/<repo>/releases`, `MAINTAINER` and up to write): a release belongs to a tag named `v` + SemVer 2.0.0 (`v1.2.3`, `v2.0.0-rc.1`). Pick an existing tag, or a new name and a target branch or commit: the platform writes the annotated tag when the release is published. Drafts are visible only to release managers. **Generate notes** drafts the notes from the pull requests merged and the commits made since the previous version (the highest lower SemVer tag; a stable version skips pre-releases); the text is yours to edit. A version with a pre-release part is always a pre-release. *Latest* is the highest published stable version. Once published, only the title, notes and pre-release flag change; the tag cannot be moved or deleted by anyone, over Git or in the UI, until the release is deleted (the tag stays).
- **Source downloads:** `GET /api/v1/repos/<ns>/<repo>/download?ref=<branch|tag|commit>&format=zip|tar.gz` (any reader; also the **Code** menu on the code page and every release). Archives are built by `git archive` (`export-ignore` applies), cached for an hour and limited in time, size and parallelism (`413 archive_too_large`, `503 archive_busy`).

## Built-in CI

Every repository has **CI** in its menu (ADR-060). A repository opts in with a `.tayyar/ci.yml` file; without one the CI page offers a ready-made configuration to copy. Each push (and each pull request update) runs the jobs in throw-away containers on the server's runner, and the result shows on the commit, in commit lists and on the pull request (**Checks**).

```yaml
# .tayyar/ci.yml
on:
  push:
    branches: ["**"]        # every branch; * = one path segment, ** = anything
  pull_request:
    branches: [main]        # pull requests into main

jobs:
  build:
    image: node:22          # must match the admin's image list (Administration → CI)
    timeout: 20             # minutes, at most 60
    env:
      NODE_ENV: test
    steps:
      - name: Install dependencies
        run: npm ci
      - name: Build
        run: npm run build --if-present
      - name: Test
        run: npm test --if-present
```

- **Short forms:** `on: [push, pull_request]` runs on pushes to any branch and on pull requests into any branch; without `on:` only pushes (any branch) run. A step may be just a string (`- npm test`). `env:` at the top applies to every job, a job's own `env:` overrides it.
- **Jobs and steps:** up to 10 jobs (they run side by side) and 30 steps per job. Each step is a `/bin/sh -e` script in the repository's checkout (`/workspace`), as a non-root user; the first failing step fails the job and skips the rest. Values YAML reads as true/false or numbers must be quoted (`run: "true"`); the error message says so with the line number.
- **Where it runs:** each job gets a fresh container (4 GB memory, 2 CPUs) on a network that reaches the internet (package registries) but not the company network or the platform. Nothing is kept between jobs: no cache, no artifacts in this version.
- **Secrets:** repository **Settings → CI secrets** (MAINTAINER and up). Jobs get them as environment variables (`$API_KEY`); the value is never shown again and appears as `***` in logs. Pull requests from branches of the same repository get them too, so only give secrets to repositories whose writers you trust.
- **Run page:** jobs on the left; the selected job's steps and its live log on the right, the failed step opened. Colours in the output are kept. `DEVELOPER` and up may **Re-run** and **Cancel**. A run waits in the queue for at most a day.
- **Required checks:** in a branch protection rule, **Required checks** lists contexts such as `ci/build` (one per job: `ci/<job name>`; a broken configuration reports `ci`). A pull request then merges only when each of them is successful on its latest commit; a new push needs them again.
- **Notifications:** when a run fails, the person who pushed and the pull request's author are told, in the app and (if they want) by e-mail.
- **Retention:** runs are kept for 90 days, logs for 30 days (4 MB per job; the rest is cut). Commit statuses stay.
- **Administration:** **Administration → CI** shows the runners (online or not), the queue and the image list; only ADMIN changes the list (audited). Operating the runner: [INSTALL §11](../operations/INSTALL.md).

## Pages (static sites)

A repository can publish a static site (HTML, CSS, JavaScript, images) at its own address inside the company: **Settings → Pages** (ADR-066). The server needs a site domain first (`PAGES_DOMAIN`, a wildcard DNS name and certificate: [INSTALL §12](../operations/INSTALL.md)); without it the card says Pages is not set up.

- **Source:** *Branch* publishes a folder of a branch as it is (`/`, `/docs`, `/dist` …) and updates on every push. *CI build output* is for sites that need a build (`npm run build`): name the output in one job of `.tayyar/ci.yml`, and a successful run on the site's branch publishes it.

  ```yaml
  jobs:
    build:
      image: node:22
      pages:
        path: dist          # the folder the job leaves behind
      steps:
        - npm ci
        - npm run build
  ```

- **Who sees it:** *People with repository access* (default), or *Whole company*: every signed-in employee (asks for confirmation, audited). There is no anonymous access. The site asks for a login through the app; signing out of the app, being removed from the repository or a stopped site ends access on the next request.
- **Pull request previews:** every open pull request gets its own address (`<site>--pr-<n>`), shown above the checks. Previews are only for people who can read the repository; they go away when the pull request closes.
- **SPA:** unknown paths fall back to `index.html` (client-side routing). A `404.html` is used for missing pages.
- **History:** the last builds are listed; **Publish this version** puts an earlier one back. A system ADMIN can stop a site with a reason (audited).
- **Limits:** no server-side code, no custom domains, no environment variables. Output with links, paths outside the folder or a secret is refused, as is output over the size limit.

**Everything in a site is visible to its visitors.** Client-side code cannot keep secrets: an API key built into the JavaScript can be read by anyone who can open the site. Keep keys on a server.

## Health

| Endpoint | Meaning |
| --- | --- |
| `GET /api/health/live` | process is up (never touches the database; used by container healthchecks) |
| `GET /api/health/ready` | `200` when the database answers, `503` otherwise |
| `GET /api/health` | alias of `ready` |

## Scripts (root)

| Script | Does |
| --- | --- |
| `pnpm dev` | shared, web and api in watch mode |
| `pnpm lint` | forbidden-API check (no shell execution, no unsafe raw SQL), then oxlint / eslint / tsc |
| `pnpm typecheck` | TypeScript in every package |
| `pnpm test` | checker tests + unit tests (shared, api, web) |
| `pnpm test:e2e` | API e2e tests against PostgreSQL (needs `pnpm db:up`). They use their own database, `<POSTGRES_DB>_test` (or `E2E_DATABASE`), dropped, created and migrated again at the start of every run (ADR-071; the name must end in `_test`); the development database is never touched (ADR-054) |
| `pnpm build` | build every package |
| `pnpm db:up` / `pnpm db:down` | start / stop PostgreSQL (data is kept in the volume) |
| `pnpm db:migrate` / `pnpm db:deploy` | `prisma migrate dev` / `prisma migrate deploy` |
| `pnpm db:generate` | `prisma generate` |
| `pnpm db:drift` | fail if `schema.prisma` and the migrations disagree |
| `pnpm db:seed:demo` | made-up demo users, projects, repositories with git history, issues with labels, pull requests (one closes an issue) and releases for a development installation, through the running dev stack: `DEMO_ADMIN_LOGIN=… DEMO_ADMIN_PASSWORD=… pnpm db:seed:demo` (needs a database without that set's users and an ACTIVE ADMIN, so `MFA_ENFORCE=false`; refuses production and non-local URLs; ADR-054). `DEMO_LOCALE=en` gives the English set (other names, English account language; content in `scripts/demo-content.mjs`), which can sit next to the Turkish one; the README screenshots use it |
| `pnpm admin:create` | create the first `ADMIN` (see above) |
| `pnpm stack:up` / `pnpm stack:down` | full stack behind Nginx on 127.0.0.1:8080 |
| `pnpm mail:up` | Mailpit for development: SMTP on 127.0.0.1:1025, web UI on http://127.0.0.1:8025; no real mail leaves |
| `pnpm backup` / `pnpm restore <backup>` / `pnpm reconcile [--apply]` | encrypted consistent backup, restore into an empty database and storage, database ↔ Git storage check (ADR-050); see the [runbook](../operations/RUNBOOK.md) |

## Configuration

All settings live in the root `.env` (git-ignored; template: `.env.example`). The API, the Prisma CLI, `next.config.ts` and Docker Compose read it; real environment variables take precedence. The API validates its configuration at startup and exits with a message that names the bad variables without printing their values. Secrets can be passed as files: `DATABASE_URL_FILE=/run/secrets/database_url`, `MFA_ENCRYPTION_KEY_FILE=…`.

| Variable | Meaning |
| --- | --- |
| `APP_ORIGINS` | comma list of browser origins allowed to send state-changing requests (CSRF/Origin check); the first one is used in activation links |
| `TRUSTED_PROXIES` | Express `trust proxy` value, for the real client IP behind Nginx |
| `MFA_ENCRYPTION_KEY` / `MFA_ENCRYPTION_KEY_ID` | AES-256-GCM key for TOTP secrets and CI secrets (`openssl rand -base64 32`) and its id |
| `MFA_ENABLED` | two-step verification (TOTP); default `false`, everyone signs in with the password alone (ADR-061) |
| `SCHEDULER_ENABLED` | hourly cleanup of expired sessions and reset tokens, and the purge of repositories deleted more than 30 days ago (`false` to disable) |
| `GIT_STORAGE_ROOT` | absolute directory for bare repositories (`repositories/`), the 30-day `trash/`, `tmp/`, `home/` and `hooks/`; created with mode 0700. In containers: the `git_storage` volume at `/srv/git` |
| `GIT_BINARY` | absolute path of `git` (≥ 2.45; checked at startup), default `/usr/bin/git` |
| `GIT_READ_TIMEOUT_MS`, `GIT_READ_CONCURRENCY` | per-command timeout and parallel read commands (defaults 30000 and 8) |
| `GIT_VIEW_MAX_BYTES`, `GIT_RAW_MAX_BYTES` | largest file shown in the viewer (1 MiB) and served from `/raw` (20 MiB) |
| `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` | committer of commits the platform writes (README initialisation); the author is the user |
| `GIT_TRANSPORT_CONCURRENCY`, `GIT_TRANSPORT_IDLE_TIMEOUT_MS` | parallel clone/fetch/push processes (8) and the idle time after which a transfer is killed (10 min) |
| `GIT_PUSH_MAX_BYTES`, `GIT_MIN_FREE_BYTES` | largest push (2 GiB, git's `receive.maxInputSize`) and the free space below which pushes are refused (1 GiB); a `write-freeze` file in `GIT_STORAGE_ROOT` refuses all writes |
| `API_INTERNAL_HOST`, `API_INTERNAL_PORT` | internal listener for hooks and git-ssh (default `127.0.0.1:3101`; `api-internal` on the `gitint` network in containers); never exposed through Nginx |
| `GIT_ARCHIVE_TIMEOUT_MS`, `GIT_ARCHIVE_MAX_BYTES`, `GIT_ARCHIVE_CONCURRENCY` | source archive downloads: time limit (120000), largest archive (512 MiB) and archives built at once (2; one per repository). The cache lives in `GIT_STORAGE_ROOT/cache/archives` and is cleaned hourly |
| `GIT_SSH_URL` | base of SSH clone addresses (e.g. `ssh://git@127.0.0.1:2222`); unset = no SSH address shown |
| `GIT_SSH_INTERNAL_TOKEN` | shared secret of git-ssh and the internal API (≥ 32 characters); unset = SSH refuses every login |
| `CODE_SEARCH_ENABLED`, `CODE_SEARCH_MAX_FILE_BYTES`, `CODE_SEARCH_MAX_REPO_BYTES`, `CODE_SEARCH_MAX_REPO_FILES`, `CODE_SEARCH_TIMEOUT_MS` | code search (ADR-068): on by default; `false` hides search and stops indexing. Largest indexed file (512 KiB), text and files per repository (256 MiB, 100,000; beyond that the index is partial), time limit of one search (5 s) |
| `WEB_COMMIT_MAX_FILE_BYTES`, `WEB_COMMIT_MAX_BYTES`, `WEB_COMMIT_MAX_FILES` | browser commits (ADR-067): bytes per file (10 MiB), bytes per commit (25 MiB) and files per commit (100). Nginx lets 40 MB request bodies through on the commit route (base64 adds a third); raise both together |

E-mail (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURITY`, `SMTP_USER`, `SMTP_PASSWORD_FILE`, `MAIL_FROM`, `APP_PUBLIC_URL`; ADR-048), backup (`BACKUP_DIR`, `BACKUP_ENCRYPTION_KEY_FILE`, `BACKUP_DATABASE_URL(_FILE)`, `BACKUP_RETENTION_DAYS`; ADR-050) and the audit anchor file (`AUDIT_ANCHOR_FILE`; ADR-049) are described in `.env.example` and the [runbook](../operations/RUNBOOK.md). Unset `SMTP_HOST` = e-mail off. `MFA_ENFORCE=false` (development only) turns off mandatory MFA for the privileged roles; the API refuses it in production (ADR-052).

Repository directories are named by repository id, never by user input, so renames and transfers do not move data. Back up the database and `GIT_STORAGE_ROOT` (the `git_storage` volume) together with `pnpm backup` (or `node dist/cli/backup.js` in the API image): rows and directories refer to each other by id, and the command pauses writes so both are captured consistently (see the [runbook](../operations/RUNBOOK.md)).

Raw file content is served at `/raw/<namespace>/<repo>/<ref>/<path>` (Next.js rewrite in development, Nginx in the stack) with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox` and `Cache-Control: no-store`; text, including HTML and SVG, is `text/plain`, only PNG/JPEG/GIF/WebP are served as images (ADR-020).

## CI of this repository

`.github/workflows/ci.yml`: lint, typecheck, unit tests, e2e against PostgreSQL with the role init script and the real `git` client (HTTPS and SSH forced command), build, Docker image builds (non-root and Git version checks), an SSH smoke test of the git-ssh image with the real `sshd` (`infrastructure/git-ssh/smoke.mjs`) a Trivy scan of the five images (including the CI runner) (fixable high/critical fails the build), production and staging compose validation, `nginx -t` with TLS, and a gitleaks scan of the full history.

## Documentation

Architecture, security design, roadmap and ADRs live in [`docs/`](../README.md); operations in [`docs/operations/`](../operations/): production install, upgrade and secret rotation ([INSTALL](../operations/INSTALL.md)), disaster recovery ([DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md)), backup, restore, reconcile, e-mail and alerts ([RUNBOOK](../operations/RUNBOOK.md)). Read the relevant document before starting new work (see [`AGENTS.md`](../../AGENTS.md)).

## Interface texts and languages

The interface is in English and Turkish ([ADR-084](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-084), [ADR-085](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-085)). Texts live in `apps/web/src/i18n/messages/tr.ts` (the reference) and `en.ts` (same shape; the type checker refuses a missing or extra text).

```tsx
import { useMessages } from "@/i18n";

const m = useMessages();
<Button>{m.login.submit}</Button>
<span>{m.repoSections.openIssues(3)}</span>   // texts with values are functions
```

- Add a text to both dictionaries in the same change. `pnpm test` checks that they have the same shape, that none is empty and that no Turkish letters are left in the English one.
- Server components (page titles) use `requestMessages()` from `@/i18n/server`.
- Code without React context uses `currentMessages()`.
- The language comes from the `tayyar_locale` cookie, else `TAYYAR_DEFAULT_LOCALE`, else English (ADR-085); signed in, the account's language wins. Turkish stays the reference dictionary: components rendered without a provider (unit tests) see Turkish, and the e2e setup sets `TAYYAR_DEFAULT_LOCALE=tr`. The local `.env` of a Turkish-speaking team sets it too.
- Texts are grouped by area in `messages/{tr,en}/<section>.ts`. To put a link or code into a text, use `fill(text, { name: node })` from `@/i18n/fill` with `{name}` markers.
- **Validation messages** in `@tayyar/shared` zod schemas are codes (`username_invalid`); the web shows the `rules.validation` text for them (`validationText` in `lib/validation.ts`). Add the code to the schema and the text to both `rules` dictionaries.
- **Errors the API stores** (CI config, Pages builds, advisory sync, scans) are a code plus a JSON params field; the web builds the sentence in the viewer's language from the `server.codes` dictionary (`serverText` in `lib/server-text.ts`). Unknown values are shown as they are.
- **Text the API writes for one person** (e-mails, git push messages, connect scripts, CI log lines, generated release notes, `.gitignore`, suggested labels, commit messages) uses that person's `users.locale`, else `TAYYAR_DEFAULT_LOCALE`. Keep the Turkish output unchanged when you add a language; the e2e tests assert it.

