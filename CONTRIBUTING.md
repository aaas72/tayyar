# Contributing

Thank you for looking at Tayyar. The project is young and maintained in spare time, so small, focused contributions are the easiest to review.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Before you write code

- For anything larger than a bug fix, open an issue first and describe what you want to change and why.
- `docs/` is the binding specification. A change that contradicts the architecture documents needs a new architecture decision record (`docs/decisions/ARCHITECTURE_DECISION_RECORDS.md`) in the same pull request.
- Issues, pull requests, code comments and documents are in English. A new interface text goes into both dictionaries (`apps/web/src/i18n/messages/{tr,en}`); see the development guide.

## Setting up

See the [development guide](docs/development/DEVELOPMENT.md).

## Rules the checks enforce

- Never run `git` or any other process through a shell: no `exec`, `execSync` or `shell: true`. Use the `GitRunner`.
- No `$queryRawUnsafe` / `$executeRawUnsafe`.
- No secrets in the repository, in logs or in audit metadata.
- No external telemetry packages; no new dependency without a reason.
- No inline `style={{}}` in the web app (the CSP forbids it).

## Before you open a pull request

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e
```

The end-to-end tests need Docker (PostgreSQL) and a local `git`. Add tests for what you change; report failures as failures.

Commit messages and pull request titles follow [Conventional Commits](https://www.conventionalcommits.org/).

`main` is protected: every change, the maintainer's included, goes through a pull request. The three CI jobs (tests and build, Docker images, secret scan) must pass on a branch that is up to date with `main`, and pull requests are squash-merged, so the title becomes the commit message.

## License

By contributing you agree that your contribution is licensed under the [GNU Affero General Public License, version 3](LICENSE).

## Security problems

Do not open a public issue; see [SECURITY.md](SECURITY.md).
