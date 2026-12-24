# Phase 10 Security Scan: ZAP (TLS), TLS and Image Scanning (P10-04, P10-09, P10-10)

**Date:** 2026-12-08 · **Target:** local staging stack (`docker-compose.prod.yml` + `docker-compose.staging.yml`, Nginx `https://127.0.0.1:8443`, certificate signed by the staging CA) · **Tools:** OWASP ZAP `ghcr.io/zaproxy/zaproxy:stable`, Trivy 0.69.3 (pinned by digest), OpenSSL, curl, Node `tls`.

**Result:** FAIL 0, WARN 0 in ZAP. No high or critical vulnerability with an available fix in the four images. TLS 1.0/1.1 are refused. 0 CSP violations in the browser smoke test.

## 1. ZAP full scan (HTTPS, unauthenticated)

| Scan | Scope | Result |
|---|---|---|
| `zap-full-scan.py -t https://host.docker.internal:8443/ -m 3` | spider 3 min (23 URLs) + active scan (at most 15 min) | FAIL 0 · WARN 0 · PASS 113 · informational: User Agent Fuzzer |

Notes:

- As in Phase 9, the `Origin` header was added with a replacer rule (`https://127.0.0.1:8443`). This way the active scan did not stop at the Origin check.
- **The DOM XSS rule (40026) was not run in this scan.** The rule opens a browser inside the ZAP container, and ZAP died at this point in every attempt (three attempts; also with `--shm-size=2g`). The rule was skipped with `IGNORE` in the rules file (`SKIP: Cross Site Scripting (DOM Based) [40026]`). The Phase 9 scan included this rule. In Phase 10 there is no new path in the UI code that writes data into the DOM (the only new part is the Alerts section on the Overview page; the text is rendered with React, without `dangerouslySetInnerHTML`). The page CSP is nonce + `strict-dynamic`.
- Phase 9's authenticated deep scan was not repeated. The only endpoint Phase 10 added to the application is `GET /api/v1/admin/alerts` (read only, ADMIN/AUDITOR). The admin route coverage test (`admin-route-coverage.spec.ts`) verifies it. Since the layer that actually changed is Nginx (TLS, headers), the scan was aimed at it.
- Command (the reports are not kept in the repository because they contain request headers):

  ```bash
  printf '40026\tIGNORE\t(DOM XSS: ZAP daemon dies here)\n' > rules.tsv
  docker run --rm --shm-size=2g -v "$PWD":/zap/wrk:rw ghcr.io/zaproxy/zaproxy:stable \
    zap-full-scan.py -t https://host.docker.internal:8443/ -m 3 -I -c rules.tsv -r zap.html -J zap.json \
    -z "-config scanner.maxScanDurationInMins=15 -config replacer.full_list(0).description=origin -config replacer.full_list(0).enabled=true -config replacer.full_list(0).matchtype=REQ_HEADER -config replacer.full_list(0).matchstr=Origin -config replacer.full_list(0).regex=false -config replacer.full_list(0).replacement=https://127.0.0.1:8443"
  ```

## 2. Found and fixed during the scan

| # | Finding | How it was found | Status |
|---|---|---|---|
| 1 | `Content-Security-Policy` and `X-Content-Type-Options` **twice** in `/raw` and API responses (one from the application, one from Nginx). With two CSPs the browser applies both (the stricter one wins); not a vulnerability, but wrong. | Browser smoke test (HTTPS) | **Fixed** (f02fdb1): Nginx security headers are added with a `map` over `$upstream_http_*`; if the application sent the header, Nginx does not add it. |
| 2 | Trivy: `tar` etc. inside the npm of the Node base image (20 findings) and Alpine packages (7 findings), high | Image scan | **Fixed**: `apk upgrade` in the runtime images, npm/npx/corepack/yarn removed. The `migrate` image is a separate, lean stage. CI scans on every push. |
| 3 | MFA key rotation was in the document but not in the code (only the current key was read) | While writing the secret rotation procedure | **Fixed** (9aef46e): ADR-056 §12, `mfa-rekey`, e2e test, two rotations in staging. |
| 4 | SSH host keys are not in the backup; after a disaster users would get a host key warning | Preparing the DR drill | **Closed with a procedure**: the keys are taken off the server once (ADR-056 §14, DISASTER_RECOVERY.md). In the drill the fingerprint stayed the same. |

## 3. TLS and headers (J1)

| Check | Result |
|---|---|
| TLS 1.0, TLS 1.1 | Handshake refused (curl `--tls-max`, Node `tls`) |
| TLS 1.2, TLS 1.3 | Working; HTTP/2 (ALPN `h2`) |
| Client connecting without the staging CA | Certificate verification fails (expected) |
| `http://…:8088/x?y` | `308` → `https://127.0.0.1:8443/x?y` |
| `Strict-Transport-Security` | `max-age=31536000`, only on HTTPS responses |
| Page headers | CSP (nonce, `strict-dynamic`), `X-Frame-Options: DENY`, COOP and CORP `same-origin`, `nosniff`; none of them twice |
| Allow list (`NGINX_ALLOWLIST`) | A client outside the list gets `403`, one on the list `200` |
| Git HTTPS (`clone`/`push`, PAT) and SSH | Working (smoke test, DR drill) |

## 4. Image scanning (Trivy)

Trivy 0.69.3, pinned with digest `sha256:bcc376de8d77…58d1c` (0.69.4–0.69.6 were compromised in a supply chain attack in March 2026; see GHSA-69fq-xp46-6x23). The scans run on the `docker save` output; the Docker socket is not given to the scanner. Criterion: a high or critical vulnerability with an available fix (`--ignore-unfixed`).

| Image | Size | Result (2026-12-08, after a rebuild without cache) |
|---|---|---|
| `api` | 440 MB | 0 |
| `web` | 314 MB | 0 |
| `git-ssh` | 274 MB | 0 |
| `migrate` | 1.54 GB | 0 |

Known limitation: the `migrate` image also carries the development dependencies for the Prisma CLI (1.54 GB). It runs only during installation and upgrade, then exits; its only network is `data`.

## 5. Other checks

- **Secrets not in the environment (J2):** the `docker inspect` environment variables of every container were scanned; no secret values, only `*_FILE` paths. No secrets in the image layers (gitleaks in CI, across the repository).
- **Hardening (J4):** all services run as a non-root user, with a read-only root filesystem, `cap_drop: ALL`, `no-new-privileges`, memory/CPU/process limits, log rotation (10 MB × 5).
- **SMTP (J6):** STARTTLS and certificate verification; sending with the wrong CA was refused with `ESOCKET`, and on retry with the right CA the mail was delivered.
- **Browser smoke test (HTTPS):** 29 steps (login, MFA, project, repository, pull request, admin screens, Git HTTPS and SSH); 0 CSP violations, 0 console errors.
