# Phase 13: Secret Scanning on Push Implementation Plan

> **Status:** Implemented, approved by the product owner (2026-12-12) ([test report](PHASE_13_TEST_REPORT.md)) · **Date:** 2026-12-12 · **Approval:** product owner (Phase 12 approval and "you can start the work"; the order had been discussed on 2026-12-08)
> Related: [ADR-064](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-064) · [ADR-040](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-040) §7 · [ADR-060](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-060) §8 · [GIT_ENGINE_DESIGN](../architecture/GIT_ENGINE_DESIGN.md) §9 · [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §6

Phase 13 stops a push that contains an API key, a password or a `.env` file before it reaches the server and other clones. It tells the person who pushed, in Turkish, what was found where (without showing the value) and what they need to do.

## 1. Decisions

| # | Decision | Source |
|---|---|---|
| 1 | Scanning in the pre-receive decision, after branch protection; only the added lines of the commits brought by this push | ADR-064 §1 |
| 2 | Our own rule list (no dependency); placeholders, lock files, minified and binary files do not count | §2 |
| 3 | Rejection on a finding; at most 20 findings, masked preview, remediation steps in Turkish | §3 |
| 4 | `tayyar:allow-secret` line marker; can be turned off in the repository settings (on by default, audited) | §4 |
| 5 | 30 s / 64 MB / 4 KB line limit; if exceeded, accepted with a warning and audited | §5 |
| 6 | The audit log has the rule, path, line, commit; no value | §6 |

## 2. Data model (migration `phase13_secret_scan`)

| Table | Change |
|---|---|
| `repositories` | + `secret_scan_enabled boolean not null default true` |

## 3. API

| Endpoint | Change | Permission |
|---|---|---|
| `GET …/repos/:ns/:repo` | `secretScanEnabled` in the response | `repository.read` |
| `PATCH …/repos/:ns/:repo` | `secretScanEnabled` field; a change writes the `repository.secret_scan_changed` audit record | `repository.settings` |
| Internal: `POST /internal/hooks/pre-receive` | secret scanning is added to the decision | hook token |

## 4. Work items

| ID | Work | Test |
|---|---|---|
| P13-01 | Rule engine: rules, placeholder filtering, entropy, `tyrp_` validation, masking, line marker, file skipping | unit: true/false positives for every rule |
| P13-02 | Diff reader: splits the `git log -p -U0 --not --all` output into commits/files/lines; limits | unit (sample output) + e2e |
| P13-03 | pre-receive integration, Turkish message, audit | e2e: rejection, acceptance with the marker, an existing commit is not rescanned, no value in the audit log |
| P13-04 | `secret_scan_enabled` column, PATCH, audit | e2e: permissions, acceptance when off |
| P13-05 | Repository settings: scanning toggle in the "Security" card | component test |
| P13-06 | Docs: SECURITY §6, GIT_ENGINE §9, "push rejected" help in the README | – |
| P13-07 | Smoke test: rejection of a push containing a secret, acceptance with the marker; test report | smoke test, 0 CSP violations |

## 5. Exit criteria

| # | Criterion |
|---|---|
| M1 | A push containing a secret in a known format is rejected; the message has file:line and the rule, no value |
| M2 | Placeholders and `.env.example` do not stop the push |
| M3 | A line marked with `tayyar:allow-secret` does not stop the push |
| M4 | In a repository with scanning off, the push is accepted; turning it on/off is in the audit log |
| M5 | Commits already on the server are not rescanned (creating a new branch with an old secret is not rejected) |
| M6 | No secret value in the audit log or logs (searched for by a test) |
| M7 | When a limit is exceeded, the push is accepted with a warning and written to the audit log |
