# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately through GitHub: on the repository page, **Security → Report a vulnerability**. Include what you found, how to reproduce it, and which version or commit you tested. You should hear back within a few days.

Please give us a reasonable time to fix the problem before you publish details.

## What counts

Anything that lets someone read, change or destroy data they should not reach, bypass authentication or authorization, run commands on the server or in another user's browser, or read secrets from logs, the audit log or the database.

The design documents say what the platform promises; a behaviour that contradicts them is a bug worth reporting:

- [Security architecture](docs/architecture/SECURITY_ARCHITECTURE.md) (in Turkish): threat model, authentication, authorization, tokens, audit.
- [Git engine design](docs/architecture/GIT_ENGINE_DESIGN.md) (in Turkish): how `git` is run.

## Supported versions

The project is pre-1.0. Fixes go to the `main` branch; there are no maintained release branches yet.

## If you run Tayyar

- Keep it behind your VPN or company network; it is designed as an internal service.
- Follow the [installation guide](docs/operations/INSTALL.md): TLS, secrets from files, the firewall rules, backups.
- Consider `MFA_ENABLED=true`, at least for administrators.
