# Phase 2 Test Report: Authentication

> **Date:** 2026-12-03 · **Scope:** P2-01 – P2-17 ([plan](PHASE_2_IMPLEMENTATION_PLAN.md)) · **Status:** Awaiting product owner approval. Phase 3 has not been started.

## 1. Summary

All Phase 2 decisions (ADR-029 – ADR-037) were implemented and tested. Work covered: server-side sessions in PostgreSQL, Argon2id, CSRF and Origin checks, progressive brute-force delay, TOTP MFA and recovery codes, administrator user operations, single-use activation and reset links, PATs, audit (append-only), periodic cleanup, the first-`ADMIN` CLI, web screens and nonce-based CSP.

| Package | Tests | Result |
|---|---|---|
| `scripts` (forbidden API checker) | 4 | ✅ 4/4 |
| `packages/shared` (zod schemas, password policy) | 27 | ✅ 27/27 |
| `apps/api` unit | 67 | ✅ 67/67 |
| `apps/api` e2e (real PostgreSQL 18, with the `tayyar_app` role) | 124 | ✅ 124/124 |
| `apps/web` (components, API client, CSP/proxy) | 55 | ✅ 55/55 |
| Browser smoke test (`apps/web/scripts/ui-smoke.mjs`, Chrome) | 13 steps | ✅ (see §4) |

`pnpm lint` (including the forbidden API check), `pnpm typecheck`, `pnpm db:drift`, `pnpm build` clean.

To run the tests:

```bash
pnpm db:up && pnpm db:migrate
pnpm lint && pnpm test && pnpm test:e2e && pnpm build
```

## 2. Completion criteria (A1–A17) and tests

File names are under `apps/api/test/` unless stated otherwise.

| # | Criterion | Tests | Result |
|---|---|---|---|
| A1 | Failed login: all the same `401`, no password in the audit log | `auth.e2e-spec.ts` › *A1: every failure gives the same 401 and is audited without the password* (wrong password, nonexistent user, not activated, suspended user); *rejects unknown fields and oversized passwords*; web: `login.test.tsx` › *shows a generic error on bad credentials and clears the password* | ✅ |
| A2 | Brute force | `auth.e2e-spec.ts` › *A2: 5 wrong passwords lock the account progressively; no password check while locked*, *unknown usernames lock the same way*, *limits login to 20 requests per minute per IP*; unit: `login-attempts.service.spec.ts` (1/2/4/8/15 min); web: *shows the lock-out wait from Retry-After* | ✅ |
| A3 | Session fixation | `auth.e2e-spec.ts` › *session fixation: a cookie brought to login is revoked and replaced* | ✅ |
| A4 | Session rotation | `mfa.e2e-spec.ts` › *right code -> new ACTIVE session; the pending token dies…*, *ADMIN: enrollment session -> … rotated ACTIVE session*, *ends every other session and rotates the current one*; `auth.e2e-spec.ts` › *the CSRF token changes when the session is rotated* | ✅ |
| A5 | CSRF | `auth.e2e-spec.ts` › *logout without, with a wrong, or with another session's token is 403*, *rejects login without Origin and Referer*, *rejects a foreign Origin, even with a valid Referer*; `admin-users.e2e-spec.ts` › *admin routes need the CSRF token*, *completing a reset needs an allowed Origin*; `mfa.e2e-spec.ts` › *verify needs the CSRF token and an allowed Origin*; `pat.e2e-spec.ts` › *a Bearer header does not bypass the Origin check*; web: `api.test.ts` › *sends the CSRF header on mutations only* | ✅ |
| A6 | Expired session | `auth.e2e-spec.ts` › *expires after the idle timeout (8h)*, *activity extends the idle window but never the absolute limit (7d)*, *an MFA enrollment session … expires after 15 minutes*, *logout with the right token ends the session*; `mfa.e2e-spec.ts` › *the pending session expires after 5 minutes*, *elevated roles get a 1 hour idle limit after MFA* | ✅ |
| A7 | Suspension | `admin-users.e2e-spec.ts` › *suspension ends sessions and PATs and blocks login; reactivation does not revive them*; `auth.e2e-spec.ts` › *A7 (part)…*; `pat.e2e-spec.ts` › *A7: suspension invalidates the PAT…*, *a PAT stops working as soon as the user is not ACTIVE*. SSH key block: at the design level (§6), because SSH comes in Phase 5 | ✅ (except SSH) |
| A8 | MFA verification | `mfa.e2e-spec.ts` › *pending session: only verify, session info and logout*, *right code … cannot be replayed*, *accepts ±1 step of clock drift but not 2*, *the 5th wrong code ends the pending session*; unit: `crypto.spec.ts` (RFC 6238 vectors); web: `login.test.tsx` › `MfaVerifyForm` (4 tests) | ✅ |
| A9 | Recovery code reuse | `mfa.e2e-spec.ts` › *a code works once; reuse is rejected*, *two parallel uses of one code: exactly one succeeds*, *regenerating … invalidates every earlier code* | ✅ |
| A10 | Reset token reuse | `admin-users.e2e-spec.ts` › *activation sets the password once; the link cannot be reused*, *two concurrent uses of one link: exactly one succeeds*, *unknown, forged and expired tokens get the same answer*, *a new link revokes the previous one…*, *a link of a suspended user does not work*; web: `setup-password-form.test.tsx` › *explains a used or expired link* | ✅ |
| A11 | Unauthorized password reset | `admin-users.e2e-spec.ts` › *no session: 401 everywhere*, *USER / PROJECT_MANAGER / AUDITOR gets 403 on every admin user route*, *an ADMIN who has not set up MFA cannot use admin routes*, *an ADMIN cannot reset, suspend or demote themselves*; `pat.e2e-spec.ts` › *PATs are refused on auth/\* and admin/\* routes, even an ADMIN's*; web: `admin-users.test.tsx` › *is not shown to non-ADMIN roles* | ✅ |
| A12 | Mandatory MFA | `auth.e2e-spec.ts` › *A11 (part): an ADMIN without MFA only gets an enrollment session*; `mfa.e2e-spec.ts` › *ADMIN and AUDITOR cannot disable MFA*, *… an ADMIN target must enroll again*; `pat.e2e-spec.ts` › *an ADMIN in MFA enrollment cannot create tokens*; web: `security-settings.test.tsx` › *does not offer to disable MFA for ADMIN and AUDITOR*, `mfa-setup-flow.test.tsx` | ✅ |
| A13 | Password change | `mfa.e2e-spec.ts` › *rejects a wrong current password (401) and policy violations (400)*, *MFA users must add a valid code*, *ends every other session and rotates the current one*; web: `security-settings.test.tsx` › *asks for an MFA code on password change…* | ✅ |
| A14 | Audit immutability | `schema.e2e-spec.ts` › *tayyar_app cannot UPDATE, DELETE or TRUNCATE*, *even the table owner (tayyar_migrator) is stopped by the triggers*; `audit.e2e-spec.ts` (same transaction: commit and rollback) | ✅ |
| A15 | Secret values are not logged | `logs.e2e-spec.ts`: runs the flows that produce a password, session/CSRF/activation/reset/PAT tokens, a TOTP secret and recovery codes (18+ values) with logging on, and verifies that the captured output contains none of them; unit: `audit.service` refuses secret metadata keys | ✅ |
| A16 | First `ADMIN` | `admin-create.e2e-spec.ts` (4 tests: creation + namespace + link + audit, refusal while an active `ADMIN` exists, argument validation, usage message) | ✅ |
| A17 | Existing tests | All Phase 1 tests (`app`, `db-roles`, forbidden-API, health component) pass unchanged; CI green (§5) | ✅ |

## 3. Mutation checks

To see that the tests really protect, the security checks were broken on purpose; after the check the code was reverted and all tests passed again.

| Check broken | Tests that failed |
|---|---|
| API: CSRF token check and the TOTP `last_used_step` condition removed | 4 (CSRF and replay tests) |
| API: password written to the log | A15 |
| Web: `X-CSRF-Token` not sent on mutations | 3 |
| Web: `?next=` open redirect protection removed | 6 |
| Web: the MFA disable form shown to ADMIN | 1 |

## 4. Browser smoke test (P2-15, P2-16)

`apps/web/scripts/ui-smoke.mjs` drives a real Chrome (DevTools Protocol) against a production build (`next start`) and a running API. Steps:

1. Protected page without a session → `/login?next=…`
2. Wrong password → generic error, the password field is cleared
3. `ADMIN` login without MFA → `MFA_ENROLLMENT`; `/admin/users` → `/mfa-setup`
4. The QR code (a `data:` PNG generated in the browser) is visible; a wrong code is refused; 10 recovery codes with the right TOTP; cannot continue without the "I have saved the codes somewhere safe." confirmation
5. The `ADMIN` creates a user; the activation link is shown once; the user is listed by search
6. Protected page after logout → `/login`
7. Activation link: the token is removed from the URL, the password policy is shown live, the password is set
8. Reusing the same link is refused
9. New `USER` login → `next` is kept; a PAT is created and shown once; session list
10. `USER` `/admin/users` → redirected (the API also returns `403`)
11. `localStorage`, `sessionStorage` empty; the session cookie cannot be read from JS (`HttpOnly`)
12. Negative: an inline `onerror` handler injected into the page **does not run**, and is reported as a CSP violation
13. **0 CSP violations** and no unexpected console errors throughout the flow

This test caught two real bugs, which were fixed: in the login form the password field was not cleared because `event.currentTarget` was `null` after `await`; when a second link was pasted in the same tab, the password form did not refresh (because only the `#fragment` changed). It was also seen that the user list had no pagination control, which was added.

CSP header check (production build): on all 8 pages, every `<script>` and `<style>` tag carries the request nonce, a different nonce in every response, no inline `style=`. Because Next.js's built-in 404 page uses inline styles, our own `not-found` and `global-error` pages were added.

The smoke test does not run in CI (it needs Chrome and a running API); it creates users in the target database, so it must only be run against the development database.

## 5. CI

GitHub Actions (`.github/workflows/ci.yml`): lint, typecheck, schema drift check, unit tests, e2e against a PostgreSQL service, build, Docker images (non-root check), gitleaks. Last run (run 47160832368, commit `d66d3e8`): **all three jobs succeeded** (lint/typecheck/test/build, Docker images, gitleaks). The issue gitleaks found in the previous run is in §6.

## 6. Known limitations and items left for later phases

| Topic | Status |
|---|---|
| SSH keys of a suspended user | SSH access comes in Phase 5. The suspension state (`users.status`) was designed as the single source the SSH authorization will check; its test is in Phase 5. |
| Common password list | A short list embedded in the code; the large offline list in Phase 9 (SECURITY §5.1). |
| Argon2 duration | ~76 ms on the development Mac (target 250–500 ms). The parameters were left as documented; they will be measured and tuned on the production server. |
| `Secure` cookie and plain HTTP | Chrome and Firefox treat `127.0.0.1`/`localhost` as a secure context. Safari may not accept a `Secure` cookie over plain HTTP; TLS is mandatory in production (Phase 10). |
| PAT repository scopes | `repository:read/write` with Git HTTPS in Phase 5. |
| Test data | E2E tests create random users in the development database; they are not deleted because of the foreign keys of the audit entries and the append-only rule. |
| Interpretation of Q2 | The identity source is local users (ADR-036); LDAP/SSO requires a new ADR. |
| Web pages are not cached | A deliberate choice for the nonce CSP (ADR-037). |
| gitleaks finding (774d48a) | A real activation token copied from the local smoke test had ended up in a web test fixture (development database, single-use test account). The gitleaks scan in CI caught it. The token was revoked, the account suspended, the fixture replaced with a fake value, and the finding in the history was written to `.gitleaksignore` with a rationale. The history was not rewritten (a force push requires the product owner's approval). |
