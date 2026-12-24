# Phase 9 Security Scan: OWASP ZAP (P9-11)

**Date:** 2026-12-07 · **Tool:** OWASP ZAP `ghcr.io/zaproxy/zaproxy:stable` (Docker) · **Target:** local Docker stack (`docker compose --profile full`, Nginx `127.0.0.1:8080`, `NODE_ENV=production`), commit `8d2dc81` plus the fixes in this report.

**Result:** **No** critical or high-risk findings (exit criterion I10). All medium-risk findings were fixed and verified with a rescan. The remaining low and informational findings were accepted below, with the rationale.

## 1. Scope and method

| Scan | Identity | Scope | Result |
|---|---|---|---|
| Full scan (`zap-full-scan.py`) | none | `/` spider (3 min) + active scan (at most 15 min) | FAIL 0 · WARN 2 · PASS 141 |
| Full scan (`zap-full-scan.py`) | `PROJECT_MANAGER` session | `/dashboard` spider + active scan | FAIL 0 · WARN 3 · PASS 140 |
| Deep scan (ZAP automation plan) | `PROJECT_MANAGER` session + CSRF token | 76 page/API GETs, 15 write endpoints (real JSON bodies), 163 URLs found by the spider; active scan 60 min | High 0 · Medium 3 (fixed) |
| Verification (`zap-baseline.py`) | none | `/login` and `/api/v1/auth/features` after the fixes | Medium 0 |

Notes:

- Because the classic ZAP spider cannot follow the links in Next.js pages (generated on the client side), the authenticated full scan reached only two pages. That is why, for the deep scan, the endpoint list was extracted from the controllers and given to ZAP directly.
- In the deep scan, the session cookie, the CSRF token and the `Origin` header were added to every request with ZAP's replacer rule; this way the active scan also attacked the bodies of the write endpoints without stopping at the CSRF wall.
- The application is limited to 300 requests per minute per IP (SECURITY §7). The active scan was kept below this limit with a single thread and a 210 ms delay per request (no `429` was seen during the scan). At this speed the active scan reached the 60-minute upper limit; so not every rule may have been fully applied to every endpoint.
- Excluded: logout, deleting sessions/tokens, changing/resetting the password, MFA endpoints (they break the test session), delete operations, Git transport endpoints (`/api/git/…`, which have separate protocol tests: `git-http.e2e-spec.ts`, `git-ssh.e2e-spec.ts`).
- Test account and data: a temporary `PROJECT_MANAGER` user, a test project named `zap-…` and a `demo` repository. No real company data was used.

## 2. Findings and actions

| # | Finding (ZAP rule) | Risk | Location | Status |
|---|---|---|---|---|
| 1 | CSP: Wildcard Directive (10055): `worker-src` was undefined and fell back to `'strict-dynamic'` in `script-src` | Medium | all pages | **Fixed:** `worker-src 'none'` in the page CSP (the UI runs no workers). Unit test: `proxy.test.ts` |
| 2 | CSP: Wildcard / `script-src` / `style-src` unsafe-inline (10055): API responses and Nginx's own `/api` → `/api/` redirect page had only Nginx's base CSP | Medium | `/api`, API JSON responses | **Fixed:** the API puts `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` on every response (endpoints that serve files overwrite it with their own headers; the sandbox CSP is kept on the raw file). A bare `/api` now goes to the API and returns `404` with this CSP. e2e: `security-phase9.e2e-spec.ts` |
| 3 | Information Disclosure - Sensitive Information in URL (10024): forms that take a password/code had no `method`; if submitted before the page loads, the browser sends the fields as a GET query (`/login?login=…&password=…`) and the password ends up in the URL, the browser history and the Nginx access log | Informational (ZAP) / **medium** by our assessment | login, MFA, password reset/set, security settings forms | **Fixed:** `method="post"` on 10 forms. Test: `credential-forms.test.ts`. Live: POST `/login` without JS → 200, no password in the log |
| 4 | POST to `/_next/static/` files → Next.js `500` | (no ZAP alert; 70 500s in the Nginx log) | static files | **Fixed:** Nginx accepts only GET/HEAD on this path, others get `403` |
| 5 | Cross-Origin-Resource-Policy Header Missing (90004) | Low | all responses | **Fixed:** Nginx adds `Cross-Origin-Resource-Policy: same-origin` |
| 6 | Cross-Origin-Embedder-Policy Header Missing (90004) | Low | pages | **Accepted:** all resources come from the same origin and the application uses no feature that needs cross-origin isolation (`SharedArrayBuffer` etc.). `require-corp` would bring the risk of silent breakage if an external resource is added later. |
| 7 | Cross Site Scripting Weakness (Persistent in JSON Response) (40014) | Low | branch name, branch protection pattern | **Accepted:** Git allows branch names like `<script>…</script>`. The API returns them with `application/json` + `nosniff` + the CSP above; the web renders them only as text with React (I11). There is no executable XSS path. |
| 8 | Absence of Anti-CSRF Tokens (10202) | Informational/Low | `/login` form | **Accepted:** the login form sends JSON with `fetch`; on endpoints without a session, the CSRF protection is the `Origin`/`Referer` check (SECURITY §7). e2e: `auth.e2e-spec.ts`, `security-phase9.e2e-spec.ts` |
| 9 | Private IP Disclosure (2) | Low | `/api/v1/auth/sessions` | **False positive:** the user sees the IP of their own sessions (by design, SECURITY §5.3). |
| 10 | Non-Storable Content, Authentication Request Identified, User Agent Fuzzer | Informational | — | Expected behavior (`no-store`, login request). |

## 3. Other security tests in this phase (P9-11)

- **Dependency audit:** `pnpm audit --audit-level high` runs in CI on every push. The `effect` (GHSA-7589-6fvf-x4pw, high) and `minimatch` (GHSA-3924-r96c-gp9w, low) findings were closed with overrides; `pnpm audit` is clean.
- **Admin route coverage test** (`admin-route-coverage.spec.ts`): every `v1/admin` controller in the source is on the list, every route requires a system role, none is reachable as `@Public` or with a PAT, and `AUDITOR` can call only the allowed write route (audit chain verification). Mutation test: adding `AUDITOR` to the test-email endpoint broke the test.
- **Phase 9 CSRF/Origin regression** (`security-phase9.e2e-spec.ts`): the reconcile, test email, audit verification and notification preference endpoints return `403` and write nothing without a CSRF token, with another session's token, or with a foreign or missing `Origin`; "forgot password" requires `Origin`; admin endpoints refuse PATs (including `api:write`); user text is returned only as JSON.

## 4. Running it again

```bash
docker compose --profile full up -d --build --wait
# Unauthenticated full scan (reports are written to the current directory)
docker run --rm -v "$PWD":/zap/wrk:rw ghcr.io/zaproxy/zaproxy:stable \
  zap-full-scan.py -t http://host.docker.internal:8080/ -m 3 -I -r zap.html -J zap.json \
  -z "-config scanner.maxScanDurationInMins=15 -config replacer.full_list(0).description=origin -config replacer.full_list(0).enabled=true -config replacer.full_list(0).matchtype=REQ_HEADER -config replacer.full_list(0).matchstr=Origin -config replacer.full_list(0).regex=false -config replacer.full_list(0).replacement=http://127.0.0.1:8080"
```

For the authenticated deep scan, the session cookie and CSRF token of a temporary test user are given to the replacer rules in the ZAP automation plan; because the plan file contains session data, it is not put in the repository, and the user is suspended after the scan. The raw ZAP reports are not kept in the repository either, because they contain request headers.
