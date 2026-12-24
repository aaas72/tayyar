# Phase 13 Test Report: Secret Scanning on Push

> **Date:** 2026-12-12 · **Scope:** P13-01 – P13-07 ([plan](PHASE_13_IMPLEMENTATION_PLAN.md), [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064)) · **Status:** Approved by the product owner (2026-12-12)

## 1. Summary

Every push is scanned for secrets before it is stored on the server. Scanning is done in the pre-receive decision, after branch protection. Only the added lines of the commits brought by this push are read: `git log -p -U0 <new tips> --not --all`, with the objects in quarantine.

- **Rules** (no dependency, `modules/secret-scan/secret-rules.ts`):
  - private key blocks;
  - AWS (access and secret key), GitHub, GitLab, Slack (token, webhook), Google API, Stripe live key, OpenAI, Anthropic, npm, SendGrid, Twilio;
  - Tayyar token (verified with its checksum);
  - connection URLs with a password (except a local database and username = password);
  - high-entropy values assigned to a variable with a secret-sounding name;
  - filled-in `.env` files.
- **Not counted:** placeholders (`changeme`, `<…>`, `${…}`, `your_…`, `example` …), `.env.example`/`.sample`/`.template`, lock files, `*.min.js`, source maps and `node_modules`.
- **Result:**
  - On a finding the push is rejected.
  - Written to the Git client in Turkish: at most 20 findings (commit, file:line, rule, first 4 characters and length) and what to do.
  - The value is nowhere: masked in the message; the audit log has the rule, path, line and commit; the log only has the rule names.
- **Ways out:**
  - the `tayyar:allow-secret` marker on the line;
  - turning it off from the "Security" card in the repository settings (MAINTAINER and above; on by default; `repository.secret_scan_changed` audit record).
- **Limits:**
  - If the scan exceeds 30 s / 64 MB, the push is accepted with a warning and `git.push.secret_scan_incomplete` is written to the audit log. Lines longer than 4 KB are skipped.
  - If Git cannot read the objects, the push is rejected (`secret_scan_failed`), like the hook itself.

Migration: `20261212090000_phase13_secret_scan` (`repositories.secret_scan_enabled`, default `true`). No new dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` | 280 | ✅ 280/280 |
| `apps/api` unit (Phase 13: +32; rules, placeholders, masking, marker, file skipping, speed on hostile lines, diff reader) | 549 | ✅ 549/549 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 13: +6, 1 new file; the hook test was switched to a real commit) | 658 | ✅ 656/656, 2 skipped (Docker tests, as in Phase 12) |
| `apps/runner` | 40 | ✅ 36/36, 4 skipped (without Docker) |
| `apps/web` (Phase 13: +1; Security card) | 368 | ✅ 368/368 |
| Browser smoke test (development, Chrome; secret rejection and acceptance with the marker added to the push step) | 33 steps | ✅ 33/33, 0 CSP violations, 0 unexpected console errors |
| gitleaks (new files; test secrets are assembled at run time) | – | ✅ no findings |

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| M1 | A push containing a secret in a known format is rejected; the message has file:line and the rule, no value | e2e `M1, M6` (AWS key and URL with a password, two findings, ref unchanged); smoke test (HTTPS push via the web origin) |
| M2 | Placeholders and `.env.example` do not stop the push | e2e `M2, M3`; unit "ignores …" (12 cases) |
| M3 | A line marked with `tayyar:allow-secret` does not stop the push | e2e `M2, M3`; unit; smoke test |
| M4 | In a repository with scanning off, the push is accepted; turning it on/off is in the audit log | e2e `M4` (DEVELOPER 403, MAINTAINER turns it off/on, audit `enabled`); web component test |
| M5 | Commits already on the server are not rescanned | e2e `M5` (a new branch and tag from a commit with an old secret are accepted) |
| M6 | No secret value in the audit log or logs | e2e `M1, M6` (all audit records of the repository and the client output are searched); unit (no value in the finding object) |
| M7 | When a limit is exceeded, the push is accepted with a warning and written to the audit log | e2e `M7`; rejection on failure: e2e "fail closed" |

## 3. Known limitations

- A secret in an unknown format may not be caught; scanning is an accident preventer, not a guarantee (ADR-064, Consequences).
- Past commits are not scanned afterwards; changes made from the web (README, merge) are not scanned; commit messages are not scanned (ADR-064 §7).
- The messages are in Turkish; they arrive as UTF-8 even with `LC_ALL=C` on the Git client (the smoke test ran in this environment).
