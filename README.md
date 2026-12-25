# Tayyar

[![CI](https://github.com/ensarsnr/tayyar/actions/workflows/ci.yml/badge.svg)](https://github.com/ensarsnr/tayyar/actions/workflows/ci.yml) [![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)

A self-hosted Git platform that is easy to connect to: one command sets up a computer for git, one command makes a server deploy a branch. Repositories, pull requests, code review, built-in CI and static sites, on your own server.

[Türkçe](README.tr.md) · [Development guide](docs/development/DEVELOPMENT.md) · [Installation](docs/operations/INSTALL.md) · [Architecture](docs/architecture/SYSTEM_ARCHITECTURE.md)

![Repository page](docs/screenshots/repository.png)

> **Status: pre-1.0.** The feature set below is implemented and tested, and the installation was rehearsed on a clean server, but the project has not run in production yet. The interface is in English and Turkish: each person picks a language, and e-mails and server messages follow it. A new installation opens in English; set `TAYYAR_DEFAULT_LOCALE=tr` for a Turkish-speaking team.

## Why another Git platform

Two things shaped Tayyar:

- **Git should not be the hard part.** **Connect your computer** gives a one-line command that sets the git identity and stores an access key, so nobody copies tokens or edits git config. **Connect a server** does the same for deployment: paste one command on a VPS and the server follows a branch.
- **The company keeps its code.** One server, one database, no external services, no telemetry. Vulnerability data is matched locally; package lists never leave the server.

If you need forks, webhooks, a package registry or SSO today, use Gitea, Forgejo or GitLab. See [what is missing](#what-is-missing).

## Features

| Area | What is there |
| --- | --- |
| Repositories | Personal and project repositories, roles (reporter, developer, maintainer, owner), templates, archive, transfer, trash with 30-day restore |
| Git | HTTPS (access tokens) and SSH, branch protection, push size limits, secret scanning on push |
| Code | File browser, history, blame, compare, code search across repositories, go to file, edit and upload in the browser |
| Pull requests | Reviews with line comments, suggestions applied in one click, required approvals and checks, CODEOWNERS, squash and merge commits |
| Issues | Labels, assignees, mentions, `closes #N`, notifications in the app and by e-mail |
| CI | `.tayyar/ci.yml`, jobs in containers, secrets, required status checks, logs with masked secrets |
| Pages | Static sites from a branch or a CI build, per pull request previews, company-wide or per-repository access |
| Deployment | A server pulls a branch with a read-only, single-repository token and reports each deployment; or deploy from CI |
| Releases | Tags, releases with generated notes, source archives |
| Security | Dependency alerts from OSV data matched offline, audit log with a sealed hash chain, optional TOTP MFA, sessions in HttpOnly cookies, nonce-based CSP |
| Operations | Encrypted backups and restore, nightly repository maintenance and weekly integrity checks, built-in alerts, admin panel |

| Pull request | Review |
| --- | --- |
| ![Pull request](docs/screenshots/pull-request.png) | ![Changed files](docs/screenshots/review.png) |

The built-in guide walks a new user from the first login to the first push:

![Help](docs/screenshots/help.png)

## How it is built

A modular monolith in a pnpm monorepo. No microservices.

| Path | What |
| --- | --- |
| `apps/web` | Next.js 16 (App Router, Tailwind) |
| `apps/api` | NestJS 12, Prisma 7, PostgreSQL 18; runs the native `git` binary directly, never through a shell |
| `apps/runner` | CI runner: one container per job, no access to private networks |
| `apps/git-ssh` | SSH entry point (OpenSSH with a forced command) |
| `packages/shared` | zod schemas and types shared by web and API |
| `infrastructure/` | Dockerfiles, Nginx configuration, firewall and systemd units |
| `docs/` | The binding specification: architecture, security, 86 architecture decision records |

Some of the rules the code is held to, each enforced by lint or tests:

- `git` and every other process run with an argument array, an allowlist of subcommands and a clean environment; `exec`, `shell: true` and unsafe raw SQL are forbidden.
- The API never connects to PostgreSQL as a superuser; migrations run as a separate role.
- Secrets and tokens are stored hashed or encrypted and are never written to logs or the audit log.
- No external telemetry packages.

## Try it

Requirements: Node.js ≥ 24, pnpm 12, Docker with Compose v2, Git ≥ 2.45.

```bash
git clone https://github.com/ensarsnr/tayyar.git && cd tayyar
cp .env.example .env          # replace every change-me-* value (e.g. openssl rand -hex 24)
pnpm install
pnpm db:up && pnpm db:migrate
pnpm stack:up                 # nginx + web + api + git-ssh + postgres
pnpm admin:create --username admin --email admin@example.com --name "Admin"
```

Open the activation link the last command prints, set a password, and sign in at http://127.0.0.1:8080. `pnpm db:seed:demo` adds demo users, projects and repositories (`DEMO_LOCALE=en` for English content, as in the screenshots above). The [development guide](docs/development/DEVELOPMENT.md) has the details; for a real server follow the [installation guide](docs/operations/INSTALL.md) (TLS, secrets from files, firewall, backups). Each [release](https://github.com/ensarsnr/tayyar/releases) publishes the images for amd64 and arm64 to GitHub Container Registry, so a server does not have to build them.

## Tests

| Suite | Count | What it runs against |
| --- | --- | --- |
| API end-to-end | 786 | Real PostgreSQL, real `git`, real `sh` and `curl` for the connect scripts |
| API unit | 750 | |
| Web | 563 | Components under jsdom |
| Shared | 429 | |
| Runner, git-ssh, scripts | 75 | |
| Browser smoke test | 57 steps | Headless Chrome against a production-configured stack over HTTPS, with SSH, Pages and CI |

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

Also on record: a [security review](docs/development/SECURITY_REVIEW_2026-12.md), an [installation and disaster recovery rehearsal](docs/development/INSTALL_REHEARSAL_2026-12.md) on a clean server, and a [load test](docs/development/LOAD_TEST_2026-12.md) with 50 concurrent users.

## What is missing

Not implemented: forks, webhooks, milestones, project boards, wiki, discussions, gists, Git LFS, a package registry, SSO (LDAP, OIDC), insights beyond contributors and languages, reactions. Deployment keeps no history and has no rollback button. The connect scripts are tested on macOS and Linux; Windows needs Git Bash and is untested.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report vulnerabilities privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.

## License

Copyright © 2026 Ensar Şener.

Tayyar is free software under the [GNU Affero General Public License, version 3](LICENSE). If you run a modified version as a network service, you must offer its source to the users of that service. Third-party material is listed in [NOTICE.md](NOTICE.md).
