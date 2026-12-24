# Phase 2: Authentication Implementation Plan

> **Status:** Approved, in progress · **Date:** 2026-12-03 · **Approval:** product owner, "Phase 2 Authentication approval"
> Related: [SECURITY_ARCHITECTURE §5, §7, §8](../architecture/SECURITY_ARCHITECTURE.md#5-authentication) · [DATABASE_DESIGN §2.1, §6](../architecture/DATABASE_DESIGN.md#6-phase-2-migration-design) · [DEVELOPMENT_ROADMAP](DEVELOPMENT_ROADMAP.md#phase-2-authentication) · [PROJECT_STATUS](../PROJECT_STATUS.md)

Phase 2 provides user creation, login, sessions, MFA, password operations and user suspension. Full RBAC (project and repository permissions) is in Phase 3. In Phase 2 there is only a **system role** check.

## 1. Binding decisions (product owner, 2026-12-03)

| # | Decision | Record |
|---|---|---|
| 1 | PostgreSQL-based server-side session; no JWT / `localStorage` | [ADR-011](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-011) |
| 2 | Argon2id (`@node-rs/argon2`) | [ADR-023](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-023) |
| 3 | Username 3–32, lowercase ASCII, unique | [ADR-024](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-024) |
| 4 | Simple and controlled periodic tasks | [ADR-030](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-030) |
| 5 | Single-use reset token initiated by an `ADMIN` | [ADR-031](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-031) |
| 6–7 | Company owner `AUDITOR`, system administrator `ADMIN` | [ADR-026](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-026) |
| 8 | Project creation: `ADMIN`, `PROJECT_MANAGER` | [ADR-035](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-035) |
| 9 | Open registration off (first `ADMIN` via the CLI) | [ADR-036](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-036) |
| 10 | SSH: host 2222 → container 22 | [ADR-013](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-013) (Phase 5) |
| 11–12 | RPO ≤ 1 hour, RTO ≤ 4 hours | [ADR-034](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-034) (Phase 9–10) |
| 13 | Next.js telemetry off in development, Docker and CI | [ADR-008](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-008) |

## 2. API surface (`/api/v1`)

| Endpoint | Identity | Description |
|---|---|---|
| `POST /auth/login` | – (Origin) | `{ login, password }` → `ACTIVE` / `MFA_REQUIRED` / `MFA_ENROLLMENT_REQUIRED` + cookie |
| `POST /auth/logout` | session (any state) | Revokes the current session |
| `GET /auth/session` | session (any state) | User, session state, CSRF token |
| `POST /auth/mfa/verify` | `MFA_PENDING` | TOTP or recovery code → new `ACTIVE` session |
| `POST /auth/mfa/totp/setup` | `ACTIVE` / `MFA_ENROLLMENT` | `{ password }` → secret + `otpauth://` URI |
| `POST /auth/mfa/totp/confirm` | `ACTIVE` / `MFA_ENROLLMENT` | `{ code }` → recovery codes (once) + new session |
| `POST /auth/mfa/totp/disable` | `ACTIVE` | `{ password, code }`; `403` for roles where MFA is mandatory |
| `POST /auth/mfa/recovery-codes` | `ACTIVE` | `{ password, code }` → new codes |
| `POST /auth/password/change` | `ACTIVE` | `{ currentPassword, newPassword, code? }` → other sessions revoked, the session is renewed |
| `POST /auth/password/reset` | – (Origin) | `{ token, newPassword }` → activation / reset, all sessions revoked |
| `GET /auth/sessions`, `DELETE /auth/sessions/:id` | `ACTIVE` | Session list / revoking a single session |
| `GET/POST /auth/tokens`, `DELETE /auth/tokens/:id` | `ACTIVE` (session) | PAT listing, creation (value shown once), revocation |
| `GET /admin/users`, `POST /admin/users` | `ADMIN` | List; creation → activation token (once) |
| `POST /admin/users/:id/suspend`, `/reactivate` | `ADMIN` | Suspension (sessions + PATs revoked) / reversal; cannot be applied to oneself |
| `POST /admin/users/:id/role` | `ADMIN` | System role; cannot be applied to oneself; the target's sessions are revoked |
| `POST /admin/users/:id/password-reset` | `ADMIN` | Reset token (once), earlier tokens invalidated |
| `POST /admin/users/:id/mfa-reset` | `ADMIN` | `{ reason }`; cannot be applied to oneself; sessions + PATs revoked |
| `GET /admin/audit-logs` | `ADMIN`, `AUDITOR` | Paginated, read-only |

Default rule: every endpoint requires an `ACTIVE` session. A PAT (`Authorization: Bearer`) is accepted only on explicitly allowed endpoints; the `auth/*` and `admin/*` endpoints do not accept PATs. Every state-changing request goes through the Origin check, and those with a session also through the CSRF token check.

## 3. Work items

| ID | Task | Test |
|---|---|---|
| P2-01 | Recording the decisions in the ADRs and documents, this plan, `PROJECT_STATUS.md` | Link check |
| P2-02 | Next.js telemetry off in development (web scripts), Prisma `CHECKPOINT_DISABLE` | Script contents |
| P2-03 | Prisma schema + `phase2_auth` migration (§6), hand-written SQL, `migrate diff` drift check in CI | e2e: CHECKs, refusal of UPDATE/DELETE/TRUNCATE on audit_logs |
| P2-04 | Config (`APP_ORIGINS`, `TRUSTED_PROXIES`, `MFA_ENCRYPTION_KEY(_FILE)`, `SCHEDULER_ENABLED`), crypto helpers (token, SHA-256, AES-256-GCM, base32, TOTP), request context (IP, UA, request id) | Unit: RFC 6238 vectors, encryption, config |
| P2-05 | `AuditService` (same transaction, no secret data) | Unit + e2e |
| P2-06 | `PasswordService` (Argon2id, policy, dummy verification) | Unit |
| P2-07 | `SessionService`, `AuthGuard`, `OriginGuard`/CSRF, `SystemRoleGuard`, throttler | Unit + e2e |
| P2-08 | Login / logout / session, progressive delay, failed login records | e2e |
| P2-09 | Administrator user operations + personal namespace | e2e |
| P2-10 | Password change, completing activation / reset | e2e |
| P2-11 | MFA: TOTP setup, verification, recovery codes, mandatory MFA, administrator reset | e2e |
| P2-12 | PAT: creation, listing, revocation, Bearer verification | e2e |
| P2-13 | Scheduled cleanup jobs (`@nestjs/schedule` + advisory lock) | e2e |
| P2-14 | CLI: first `ADMIN` (`admin:create`) | e2e |
| P2-15 | Web: login, MFA, password setup, security settings, user management screens | Component tests |
| P2-16 | Nonce-based CSP (web) | e2e / header check |
| P2-17 | `PROJECT_STATUS.md`, Phase 2 test report | – |

New dependencies: `@node-rs/argon2` (ADR-023), `@nestjs/throttler`, `@nestjs/schedule` (first-party, ADR-030), `qrcode` on the web for the QR code. TOTP and base32 are written without dependencies.

## 4. Completion criteria and test mapping

Every feature has a positive and a negative test. The critical scenarios the product owner asked for:

| # | Scenario | Expected |
|---|---|---|
| A1 | Failed login (wrong password, nonexistent user, password not set, suspended user) | All give the same `401` body; `auth.login.failed` audit entry; no password in the audit log |
| A2 | Brute force: 5 wrong attempts on the same account | The 6th attempt gets `429` even with the right password; the same behavior for a nonexistent username; `429` when the IP limit is exceeded |
| A3 | Session fixation | A cookie that came before login is invalid after login; the new cookie is different |
| A4 | Session rotation | The token changes on MFA verification and password change, the old token gets `401` |
| A5 | CSRF | On a POST with a session, missing / wrong token → `403`; foreign `Origin` → `403` (including login); right token + origin → success |
| A6 | Expired session | `401` if the idle or absolute time has passed; a revoked session gets `401` |
| A7 | User suspension | Sessions `401`, PAT `401`, new login `401`, audit entry; on reversal the old sessions and PATs stay invalid |
| A8 | MFA verification | Right code → `ACTIVE`; wrong code → `401`; reuse of the same code is refused; 5 errors → session revoked; a protected endpoint with an `MFA_PENDING` session gets `401/403` |
| A9 | Recovery code reuse | The first use succeeds, the second use is refused |
| A10 | Reset token reuse | The second use is refused; an expired token and a token invalidated by a new one are refused |
| A11 | Unauthorized password reset | Without a session `401`; `USER`/`AUDITOR`/`PROJECT_MANAGER` `403`; with a PAT `401`; an `ADMIN` without MFA (`MFA_ENROLLMENT`) is refused |
| A12 | Mandatory MFA | An `ADMIN` without MFA can only do the setup on login; an `ADMIN` cannot turn off MFA |
| A13 | Password change | Other sessions `401`; wrong current password `401`; policy violation `400` |
| A14 | Audit immutability | UPDATE/DELETE/TRUNCATE as `tayyar_app` are refused |
| A15 | Secret values are not logged | The log output captured during the tests contains no password, session/reset/PAT token or TOTP secret |
| A16 | First `ADMIN` | The CLI creates the first admin and the activation token; refuses while an active `ADMIN` exists |
| A17 | Existing tests | All Phase 1 tests pass, CI green |
