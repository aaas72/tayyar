# Installation rehearsal on a clean server (2026-12-16)

The next task before go-live ([PROJECT_STATUS](../PROJECT_STATUS.md), "Pre-launch work"). Goal: do [INSTALL.md](../operations/INSTALL.md) and [DISASTER_RECOVERY.md](../operations/DISASTER_RECOVERY.md) work when followed to the letter on an empty Linux server? Staging (macOS, Docker Desktop) could not try the server-specific steps (firewall, systemd, `chattr`).

## Environment

- **Server:** Ubuntu 24.04, systemd, Docker Engine 29.10 and Compose (from Docker's own apt repository). A privileged container in Docker Desktop's Linux virtual machine; 10 cores, 7.7 GB memory, arm64. It has its own `iptables`, network namespace and ext4 disk.
- **Repository:** fetched onto the server with `git clone`, `c71f1a9` and earlier.
- **Company stand-ins:**
  - CA: a test CA. The server certificate carried the names `127.0.0.1`, `git.prova.test` and `*.pages-prova.test`.
  - SMTP relay: outside the server, Mailpit on a separate address (STARTTLS mandatory, its certificate from the test CA; verified with `EXTRA_CA_CERTS_FILE`).
  - User network: the Mac's address was the only allowed network. Another address on the same network stood in for "outside the company".
- **Version:** the repository had no version tag (finding 3), `TAYYAR_VERSION=1.0.0-rc1`, `1.0.0-rc2` for the upgrade.

## Steps and results

| Step | Result |
|---|---|
| §2 directories, environment file | With the permissions in the document (`0700`, `10001:10001`). `git checkout v0.10.0` failed: no tag |
| §4 images | Built. 122 s on the second server with an empty Docker |
| §5 secrets | 11 files. The second run touched none of them |
| §6 first start | All healthy in 31 s, `migrate` `Exited (0)`. The only listening ports were 443, 80, 2222 |
| §6 first ADMIN | Link in the terminal. With MFA off, the command printed "MFA is set up on first login" (finding 5) |
| Smoke test (HTTPS, CI, Pages, email, SSH) | **52/52**, 0 CSP violations |
| §3 firewall | At first everything was open. After the rules, all as intended (table below) |
| §7.1 anchor + `chattr +a` | The API appends. Overwriting and deleting give `Operation not permitted`, also from inside the API container |
| §7.2 systemd backup | Encrypted backup in 5 s with `systemctl start`. The timer runs every night at 02:30 |
| §7.3 SSH host keys | Exported with the command in the document; same fingerprint after the disaster |
| DR §3, second empty server | Counts and all refs identical, chain intact, reconciliation clean, smoke test 52/52. About 3 min from an empty server to a working state. Details: [DISASTER_RECOVERY §4b](../operations/DISASTER_RECOVERY.md) |
| Audit sealing after the restore | **Stopped** (finding 1) |
| §8 upgrade (backup → new version → build → start) | Build 77 s, the old version kept running meanwhile. Downtime 36 s. The new migration was applied, sealing started again (119 entries, anchor appended, chain intact) |
| Reboot | The stack came up by itself. **The firewall rules were lost** (finding 2) |

Effect of the firewall (after the reboot, same result with the new unit):

| Test | Without rules | With rules |
|---|---|---|
| Allowed address → HTTPS, SSH | open | open |
| Other address → HTTPS | open | timeout |
| API (`tayyar-smtp`) → relay:587 | open | open |
| API → another port of the relay, internet | open | closed |
| Nginx (`tayyar-edge`) → internet | open | closed |
| CI job → npm registry | open | open |
| CI job → private network (relay), the server itself, Docker bridge | open | closed |
| CI job → metadata address | closed | closed |

## Findings

| # | Finding | Impact | Fix | Evidence |
|---|---|---|---|---|
| 1 | Audit sealing stopped after a restore. The sealing horizon was the transaction number of the old PostgreSQL cluster; the new cluster counted its numbers from the start | New entries are not sealed or anchored until the new counter catches up with the old one. In production this could take months. A changed entry goes unnoticed during that time | A horizon in the future is discarded and a new one is written (`d16271b`, migration `20261216120000_audit_seal_restored_horizon`) | e2e `audit-chain` "a horizon restored from another cluster": timeout without the fix, 12/12 with it. In the field: after the upgrade, 119 entries were sealed in the second round |
| 2 | The firewall rules were lost on reboot. The document only said "use your distribution's tool" | On every reboot the server would have opened to all networks unnoticed | `infrastructure/firewall/tayyar-firewall.sh` and `tayyar-firewall.service` (`c4044c5`). The rules are set up before Docker starts. The settings are validated and not run in a shell. If the settings are broken, Docker does not start (it stays closed, not open). INSTALL §3 rewritten | Rehearsal: reboot (rules 20 ms before Docker), `systemctl restart docker` (rules stayed), an `ALLOW` with a shell command in it (refused, Docker did not start), then the table above |
| 3 | No version tag in the repository. The document said `v0.10.0` | The guide gets stuck at the first step. Which code is running stays unclear | Documents and the example environment file use `v1.0.0` / `1.0.0`. **The tag will be created at go-live** (with the product owner's approval) | – |
| 4 | The example environment file lacked the settings for Pages, the CI disk limit, the runner name and the resource limits | Pages is forgotten during installation and never turned on | Added (`6bc7f29`) | Compared the Compose variables with the example file |
| 5 | With MFA off, `admin-create` printed "MFA is set up on first login" | Misleading | The message depends on the setting (`3b23670`) | unit `admin-create.spec` |
| 6 | In DR, `chattr +a` was not redone when the anchor file was put back | The anchor file is unprotected after a disaster | DISASTER_RECOVERY §3 step 9 | – |
| 7 | Three tests failed under load or when run together with other files: `common-passwords` (70 thousand separate `expect`s), `pages-settings` (1 s wait), `email` (other files' "new credential" emails got ahead of it in the queue) | The gate and e2e raise false alarms | A single `expect` (9 s → 0.7 s), wait 5 s (`c71f1a9`); `email` sends only its own users' rows (`07d50e4`) | Web package 473/473 three times in a row; full e2e 754/754 |

A note that is not a product defect: in nested Docker, the containerd snapshot driver did not work on top of overlay; the rehearsal switched to `overlay2`. This does not happen on a real server.

## Test status

Gate: shared 420, api unit 696, web 473, runner 41 + 6. Full e2e 754/754 (2 skipped), lint, typecheck, shellcheck clean.

## Not verified

- **Real company network:** VPN ranges, DNS, corporate certificate, a relay with authentication (`smtp_password`). These are marked in INSTALL as **"to be verified on the company network"**.
- **x86_64:** the rehearsal was done on arm64. The pinned base images (`node:24-alpine`, `postgres:18-alpine`, `nginx-unprivileged`) are multi-architecture index digests; they contain both.
- **Real server resources and real-size data:** to be measured in the load test.
- **IPv6:** the script covers only IPv4 (INSTALL §3).
