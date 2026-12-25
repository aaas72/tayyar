# Installation, Upgrade and Secret Rotation (Production)

Phase 10 production installation. Rationale for the decisions: [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056). Backup, restore, reconciliation and alerts: [RUNBOOK.md](RUNBOOK.md). Disaster recovery: [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md).

This guide was tried by following it to the letter in the local staging environment (Phase 10 test report) and on 2026-12-16 on **an empty Ubuntu 24.04 server** (systemd, Docker Engine from Docker's own repository): installation, firewall, systemd backup, `chattr`, upgrade and disaster recovery onto a second empty server ([INSTALL_REHEARSAL_2026-12](../development/INSTALL_REHEARSAL_2026-12.md)). The rehearsal server was a privileged container in Docker Desktop's Linux virtual machine (arm64); stand-ins were used for the company network, DNS, a real certificate and the relay. Only the steps that depend on these are marked **"to be verified on the company network"**.

## 0. In short

| Location | Contents | Owner / permissions |
|---|---|---|
| `/opt/tayyar` | Git checkout at a version tag (`git checkout v1.0.0`); compose file, Nginx configuration, scripts | root, `0755` |
| `/etc/tayyar/tayyar.env` | Settings (no secrets) | root, `0640` |
| `/etc/tayyar/secrets/` | Secret files | root, directory `0700`, files `0644` |
| `/etc/tayyar/tls/` | Certificate chain and key | root, directory `0700`, files `0644` |
| `/var/lib/tayyar/audit/` | Audit anchor file (`anchors.jsonl`) | `10001:10001`, `0700` |
| `/var/backups/tayyar/` | Encrypted backups | `10001:10001`, `0700` |

Why the secret files are `0644`: Compose mounts the files as they are, and the containers run as non-root users (PostgreSQL 70, Nginx 101, application 10001). What protects the files is the parent directory, which is `0700`.

For brevity in this document:

```bash
dc() { docker compose -p tayyar --env-file /etc/tayyar/tayyar.env -f /opt/tayyar/docker-compose.prod.yml "$@"; }
TAYYAR_VERSION=$(. /etc/tayyar/tayyar.env; echo "$TAYYAR_VERSION")     # image tag
TAYYAR_IMAGES=$(. /etc/tayyar/tayyar.env; echo "${TAYYAR_IMAGES:-tayyar}")   # image names (§4)
```

## 1. Prerequisites

- A Linux server (x86_64 or arm64), Docker Engine 27+ and Compose v2.24+. Time synchronization on (TOTP uses a 30-second window).
- An IP reachable from the company network or VPN, a DNS name (e.g. `git.sirket.local`) and a certificate for this name (company CA or corporate certificate).
- An SMTP relay address (with TLS; STARTTLS 587 or 465).
- Disk: a separately monitored partition for Git storage and PostgreSQL is recommended. A warning comes at 80% disk usage, a critical alert at 90%.
- The server does not need Node.js; helper commands run with the Node inside the API image (below).

## 2. Directories and checkout

```bash
git clone https://github.com/ensarsnr/tayyar.git /opt/tayyar
cd /opt/tayyar && git checkout v1.0.0            # a version tag: see the releases page
install -d -m 0700 /etc/tayyar/secrets /etc/tayyar/tls
install -d -m 0700 -o 10001 -g 10001 /var/lib/tayyar/audit /var/backups/tayyar
install -m 0640 infrastructure/production/tayyar.env.example /etc/tayyar/tayyar.env
```

Fill in `/etc/tayyar/tayyar.env`: `TAYYAR_VERSION` (the version tag without the `v`), `TAYYAR_IMAGES` if you use published images (§4), `APP_ORIGINS` (the address users open, exactly), `GIT_SSH_URL`, SMTP settings, and `NGINX_ALLOWLIST` if needed. The file contains no secrets.

## 3. Firewall

Access is restricted at the network level (ADR-056 §3). Docker opens the ports it publishes with its own chains, and rules in the `INPUT` chain (ufw, firewalld) **do not apply** to these ports. That is why the rules are written to the `DOCKER-USER` chain, which Docker reserves for this purpose.

Published ports: 443 (HTTPS), 80 (only redirects to HTTPS), 2222 (Git SSH). PostgreSQL and the internal API are not published on any port.

The rules are in `infrastructure/firewall/tayyar-firewall.sh` (the rationale for each rule is in the script). `iptables` rules are lost on reboot. That is why a systemd unit runs the script on every boot **before Docker starts**; the published ports are never open without rules, not even for a moment. Docker does not touch a `DOCKER-USER` chain it finds. If the settings are broken, the script refuses without changing any rule and Docker does not start: the system stays closed rather than starting unprotected.

```bash
install -m 0644 infrastructure/firewall/firewall.env.example /etc/tayyar/firewall.env
# /etc/tayyar/firewall.env: EXT (external interface), ALLOW (company and VPN networks),
# RELAY and RELAY_PORT (the SMTP relay), CI_PROXY if needed (CI proxy, ADDRESS:PORT)
cp infrastructure/systemd/tayyar-firewall.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now tayyar-firewall.service
iptables -S DOCKER-USER                   # check
```

The rules in summary:

1. Only the `ALLOW` networks reach the published ports.
2. The SMTP egress network (`tayyar-smtp`) goes out only to the relay.
3. The externally exposed network (`tayyar-edge`: Nginx, git-ssh) accepts connections but does not initiate them.
4. CI jobs (`tayyar-ci`) go out to the internet; they cannot reach private networks, link-local/metadata addresses or the server itself. If the corporate proxy is on the internal network (`CI_HTTP_PROXY`), only it is allowed (`CI_PROXY`).

After a settings change, `systemctl restart tayyar-firewall` is enough. You do not need to restart Docker; the script rebuilds the chain from scratch.

On the rehearsal server (2026-12-16) the following was tried with this unit:

- After a reboot the rules came before Docker.
- `systemctl restart docker` did not delete the rules.
- A broken `ALLOW` line (with a shell command written into it) was refused without being executed, and Docker did not start.

The effect on traffic was measured:

- The allowed address and SSH got through; an address not on the list timed out.
- The API could only go out to the relay's port; the relay's other ports and the internet were closed.
- Nginx could not initiate outbound connections.
- A CI job reached the npm registry; it could not reach the relay (private network), the server itself or the metadata address.
- Image builds and the smoke test worked with the rules on.

**To be verified on the company network:** the same tests with the real company and VPN ranges.

If IPv6 is enabled, the same rules must be written with `ip6tables`; the script covers only IPv4. IPv6 is off by default on Docker bridge networks.

Verification:

- From an address outside the company network, `curl -m 5 https://git.sirket.local` must time out; from inside it must work.
- Not with `docker compose exec`, but with the API's own test: in the admin panel, **Email → Send me a test email** must go through. A connection to an address other than the relay must give `ETIMEDOUT` (example: temporarily point the relay to a wrong IP and send a test email; then revert).

Second line of defense (optional): copy `infrastructure/nginx/allowlist.example.conf`, write the networks, set `NGINX_ALLOWLIST=/etc/tayyar/allowlist.conf`. A client outside the list gets `403`.

## 4. Images

Two ways, both from the same version tag ([ADR-086](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-086)):

- **Published images** (amd64 and arm64). Every release is built by the project's GitHub Actions, passes the same checks and Trivy scan as CI, and is published to GitHub Container Registry. Set `TAYYAR_IMAGES=ghcr.io/ensarsnr/tayyar` in `/etc/tayyar/tayyar.env`, then:

  ```bash
  dc pull api web git-ssh runner migrate
  ```

- **Built on the server** (`TAYYAR_IMAGES` unset; the images are named `tayyar/<name>`). For a modified version, or a server that cannot reach the registry. Base images are pinned by digest.

  ```bash
  cd /opt/tayyar && dc build
  ```

The checkout is needed either way: the compose file, the Nginx configuration and the helper scripts come from it.

## 5. Secrets and certificate

Create the secret files (with the Node in the API image; existing files are not touched, a second run changes no key):

```bash
docker run --rm --user 0 --network none \
  -v /opt/tayyar/scripts:/s:ro -v /etc/tayyar/secrets:/out \
  --entrypoint node "$TAYYAR_IMAGES/api:$TAYYAR_VERSION" \
  /s/deploy.mjs secrets --dir /out --db tayyar
```

Created: PostgreSQL passwords and connection URLs, `mfa_encryption_key`, `git_ssh_internal_token`, `ci_runner_token` (between the API and the CI runner), `backup_encryption_key`, an empty `smtp_password` and an empty `mfa_previous_encryption_key`. If the relay requires authentication, write the password to `smtp_password` (with an editor, not with `printf '%s' '…' > …`, so it does not end up in the shell history) and set `SMTP_USER`. An empty `smtp_password` means "no authentication". Other empty secret files are an error.

**Keep a copy of `mfa_encryption_key` and `backup_encryption_key` outside the server**, in a place with restricted access (the company password vault). Without the MFA key the registered authenticator apps cannot be read; without the backup key the backups cannot be opened.

Certificate: the full chain in `/etc/tayyar/tls/fullchain.pem`, the key in `/etc/tayyar/tls/privkey.pem`, both `0644` (directory `0700`). If the relay's certificate is signed by the company CA, provide the CA file with `EXTRA_CA_CERTS_FILE` and set `NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca_certs`; the certificate is always verified, and verification cannot be turned off.

## 6. First start

```bash
dc up -d --wait
```

Order: PostgreSQL (sets up the roles and the database on first start), `migrate` (`prisma migrate deploy` as `tayyar_migrator`, then exits), API (without DDL privileges), `git-ssh`, CI runner (`runner`, §11), web, Nginx. `dc ps` must show all of them as `healthy`; `migrate` as `Exited (0)`.

The first ADMIN (the activation link is printed to this terminal once):

```bash
dc run --rm admin-create --username admin --email admin@example.com --name "Jane Doe"
```

Open the link and set the password. Two-factor authentication is off for now ([ADR-061](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-061)); if `MFA_ENABLED=true` is in the environment file, MFA is set up on the first login. The command refuses while an ACTIVE ADMIN exists.

## 7. After installation

1. **Audit anchor file.** The API appends the anchors of the audit chain to `/var/lib/tayyar/audit/anchors.jsonl`. After the first anchor (check `dc logs api | grep -i anchor` or see that the file has been created), make it append-only: `chattr +a /var/lib/tayyar/audit/anchors.jsonl`. This way, even if the container is compromised, past anchors cannot be deleted or overwritten (tried on the rehearsal server: the API keeps appending; overwriting and deleting give `Operation not permitted`, also from inside the API container). Also copy the file off the server.
2. **Nightly backup.** Copy `infrastructure/systemd/tayyar-backup.{service,timer}` to `/etc/systemd/system/`, check `WorkingDirectory` and the environment file path, then `systemctl daemon-reload && systemctl enable --now tayyar-backup.timer`. Copying the backup directory off the server is the job of the server backup (3-2-1).
3. **SSH host keys.** They are not in the backup (ADR-056 §14). Take them off the server once; if they are put back after a disaster, users do not get a host key warning:

   ```bash
   docker run --rm --user 0 --network none -v tayyar_git_ssh_host_keys:/k:ro -v /root:/o \
     --entrypoint tar "$TAYYAR_IMAGES/git-ssh:$TAYYAR_VERSION" -C /k -cpf /o/tayyar-ssh-host-keys.tar .
   ```

   Put the file next to the MFA and backup keys, and delete it from the server. Announce the fingerprint to users: `ssh-keyscan -p 2222 git.sirket.local | ssh-keygen -lf -`.
4. **Language.** Without `TAYYAR_DEFAULT_LOCALE` the interface, e-mails and server messages are English for people who have not chosen a language ([ADR-085](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-085)). A Turkish-speaking team sets `TAYYAR_DEFAULT_LOCALE=tr` in `/etc/tayyar/tayyar.env` before the first start; everyone can still switch in the account menu.
5. **Smoke test.** Log in from the browser (with a code if MFA is on); create a project and a repository and `clone`/`push` over HTTPS and SSH; under **Administration → Overview** email must be "on", no alerts, backup age acceptable; **Email → Send me a test email** must arrive.

## 8. Upgrade and rollback

Migrations only go forward. The safe way to roll back is the backup taken right before the upgrade.

**Upgrading from a version before ADR-085:** the fallback language changed from Turkish to English. If your installation does not set `TAYYAR_DEFAULT_LOCALE`, add `TAYYAR_DEFAULT_LOCALE=tr` to `/etc/tayyar/tayyar.env` before the upgrade to keep Turkish for people who have not chosen a language.

```bash
dc run --rm -T backup                         # 1) backup; note the name in the output
cd /opt/tayyar && git fetch --tags && git checkout v1.0.1
sed -i 's/^TAYYAR_VERSION=.*/TAYYAR_VERSION=1.0.1/' /etc/tayyar/tayyar.env
dc build && dc up -d --wait                   # 2) migrate applies the new migrations
                                              #    (published images: dc pull api web git-ssh runner migrate, not dc build)
dc exec nginx nginx -t && dc exec nginx nginx -s reload   # 3) reload the Nginx configuration
```

Step 3 must not be skipped: the Nginx configuration files are mounted into the container as files, and Compose does not recreate the container when a file's contents change; an Nginx that is not reloaded keeps running with the old configuration (no outage). Seen on 2026-12-23 in the development environment: the setting that cuts the "Connect your computer" code out of the access log ([ADR-080](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-080)) did not take effect until the reload.

Rollback if the release notes list no migration: check out the old tag, revert `TAYYAR_VERSION`, `dc up -d --wait` (the old images are still local).

Rollback if there is a migration: go back to the old version, then restore the backup from step 1 into an empty installation ([DISASTER_RECOVERY.md](DISASTER_RECOVERY.md) §3, same steps). Writes made after the upgrade are lost; that is why you should upgrade in an announced maintenance window.

## 9. Secret rotation

General rule: Compose **does not recreate the container when the contents of a secret file change**; the running container keeps the old value. After every change, recreate the services that use that secret with `--force-recreate`. Write the file in place (same path); permissions stay `0644`.

| Secret | Used by | Steps | In staging |
|---|---|---|---|
| TLS certificate (renewal) | nginx | Write the new `fullchain.pem`/`privkey.pem`; `dc up -d --force-recreate nginx`. Check: `openssl s_client -connect git.sirket.local:443 </dev/null 2>/dev/null \| openssl x509 -noout -enddate` | Tried: after the file changed the old certificate kept being served, after `--force-recreate` the new one |
| `smtp_password` | api | Update the file; `dc up -d --force-recreate api`; test email | Not tried (the staging relay has no authentication) |
| `git_ssh_internal_token` | api, git-ssh | `openssl rand -base64 48 \| tr -d '\n=' \| tr '+/' '-_' > …/git_ssh_internal_token`; `dc up -d --force-recreate api git-ssh`; one `clone` over SSH | Tried: with only `git-ssh` recreated, SSH `clone` was refused; with both recreated it worked |
| Application DB password (`tayyar_app`) | api | See (a) below | Tried: the old password was refused over the network, the API was `healthy` with the new password; no password in the PostgreSQL log |
| Migration DB password (`tayyar_migrator`) | migrate, backup, restore, reconcile | See (a) below, with `tayyar_migrator` / `migration_database_url`; there is no long-running service to recreate, the next `dc run` reads the new value. Test with a `dc run --rm reconcile` | Same path as (a); not tried separately |
| MFA key | api, mfa-rekey | See (b) below | Tried: k1→k2 with `mfa-rekey`, k2→k3 through logins; without the old key the login was refused |
| Backup key | backup, restore | Write the new key; keep the old key in the vault **for the old backups** (until the retention period, default 90 days, ends). To open an old backup, the old key file is given to the restore | Not tried |

**(a) PostgreSQL role password.** So that the password never enters a command line or a log, `psql`'s `\password` command is used (it hashes the password with SCRAM on the client and sends that):

```bash
umask 022
openssl rand -hex 32 > /etc/tayyar/secrets/tayyar_app_password.new
dc exec postgres psql -U tayyar -d tayyar -c '\password tayyar_app'    # paste twice: the contents of the .new file
mv /etc/tayyar/secrets/tayyar_app_password.new /etc/tayyar/secrets/tayyar_app_password
# in the database_url file, replace the password with the same value (with an editor)
dc up -d --force-recreate api
```

`dc ps` must show the API as `healthy`. A network connection with the old password is now refused. (Connections to `127.0.0.1` from inside the container are passwordless `trust` in the official PostgreSQL image; a test from there gives a false result.) The role password file (`tayyar_app_password`) is read only on the first installation (empty database); keeping it current is for a reinstallation.

**(b) MFA encryption key** (ADR-056 §12). While the key changes, the old key is still read for a while; users notice nothing:

1. Copy the old key to the `mfa_previous_encryption_key` file. In the environment file, `MFA_PREVIOUS_ENCRYPTION_KEY_ID` = the old ID (e.g. `k1`), `MFA_ENCRYPTION_KEY_ID` = the new ID (e.g. `k2`).
2. New key: `openssl rand -base64 32 > /etc/tayyar/secrets/mfa_encryption_key`. Put the new key in the vault (do not delete the old one yet).
3. `dc up -d --force-recreate api`. The secrets of users who log in move to the new key.
4. `dc run --rm mfa-rekey`: moves all the remaining ones and writes `system.mfa.rekeyed` to the audit log. If the output is `no secret left under another key`:
5. Empty the `mfa_previous_encryption_key` file (`: > …`), set `MFA_PREVIOUS_ENCRYPTION_KEY_ID=` empty, `dc up -d --force-recreate api`. Delete the old key from the vault when the backup retention period ends (the MFA secrets in backups up to that date are encrypted with the old key).

A secret encrypted with an unknown key ID cannot be read, and that user's MFA step is refused with `500` (fail closed; `MFA secret encrypted with unknown key id …` in the API log, the key itself is not written). `mfa-rekey` counts these and exits with `1`. Usually it is the wrong key file: putting the right key back fixes it. If the key is really lost, those users' MFA is reset from the admin panel.

## 10. Troubleshooting

- **`migrate` Exited (1):** `dc logs migrate`. The API does not start (dependency). Fix the migration, then `dc up -d --wait`.
- **API `unhealthy`, `config:` in the log:** a configuration error; the message says which variable is wrong, without writing its value.
- **No `SMTP_PASSWORD: … is empty`, but email is not sent:** the last error under **Administration → Email**. An `ESOCKET`/certificate error is usually a missing `EXTRA_CA_CERTS_FILE`.
- **I changed a secret, nothing happened:** `--force-recreate` (the general rule above).

## 11. CI runner (Phase 12, ADR-060)

The `runner` service runs every job in a throw-away container. The Docker socket is mounted only into it; it is not given to the API or the other services.

- **Socket group:** the runner is not root (UID 10001); so that it can read the socket, it is given the socket's group: in the env file, `DOCKER_SOCKET_GID=$(stat -c %g /var/run/docker.sock)`.
- **Settings (env file):** `CI_RUNNER_MAX_JOBS` (concurrent jobs, default 2), `CI_RUNNER_NAME`, `CI_HTTP_PROXY` and `CI_NO_PROXY` (if jobs must reach the internet through a corporate proxy), `CI_JOB_RUNTIME` (below), `CI_JOB_DISK_MB` (the most data a job may write to its container, default 10 240 = 10 GB; usage is measured every 15 seconds and a job that exceeds it is stopped; a job that writes very fast may go a little over the limit in between. Rationale: the containers use the same disk as the database and the repositories). The other job limits are fixed in the code: 4 GB memory, 2 CPUs, 1 024 processes, the job's duration (at most 60 min). A job's log is cut at 4 MB; the rest is not kept on the runner either. Moving Docker's data directory (`/var/lib/docker`) to a separate partition is still recommended: the limit multiplies by the number of jobs running at the same time.
- **Internet access (open question Q9):** jobs must reach package registries for `npm ci`/`pip install`, and the Docker image registry. If the server has no internet access, a proxy (`CI_HTTP_PROXY`) or a local mirror is needed; images can be downloaded in advance with `docker pull` (the runner does not pull again an image that is present locally).
- **Images:** only images on the allow list on the **Administration → CI** page run (default `node:20/22/24`, `python:3.12/3.13` and their `-slim`/`-alpine` variants).
- **Verification:** **Administration → CI** must show the runner as "online". In a test repository with `.tayyar/ci.yml`, this step must fail (the internal network is unreachable): `wget -T 5 -q -O- http://api-internal:3101 || echo engelli`; `wget -T 5 -q -O- http://10.0.0.1 || echo engelli` (an address on the company network). `engelli` ("blocked") must appear in the output.
- **Residual risk and a separate virtual machine:** the Docker socket is equivalent to root on the server; an escape from a container takes over the server. When load or risk grows, the runner moves to a separate virtual machine: the same image and `ci_runner_token`; the API's internal listener is opened to that machine over a private network and only to its address (this opening is done with a separate ADR). For extra isolation, gVisor can be installed on the host and `CI_JOB_RUNTIME=runsc` set (jobs get a little slower).
- **Alert:** if jobs have been waiting in the queue for more than 15 minutes and no runner is online, ADMINs get a "No CI runner" alert (Administration → Overview → Alerts); it closes when a runner reconnects.
- **Stopping:** `dc stop runner` ends running jobs with the error "The runner stopped; the job was interrupted."; queued jobs wait. A job not picked up within a day ends with an error.


## 12. Pages (Phase 15, ADR-066)

Static sites from repositories are published at their own addresses: `https://<label>.<PAGES_DOMAIN>`, pull request previews at `https://<label>--pr-<number>.<PAGES_DOMAIN>`. So that a site's JavaScript cannot reach the application's session, every site runs on **a separate host name**; that is why the DNS and certificate steps below are mandatory. If `PAGES_DOMAIN` is empty, the feature is off (the settings show "Pages is not configured on this server").

- **Choosing the domain:** If possible, choose **a separate registered domain** from the application (e.g. `sirket-pages.local`); a subdomain of the application (e.g. `pages.git.sirket.local`) also works, but then a site's JS can leave harmless cookies on the parent domain. The application's address cannot be under `PAGES_DOMAIN` (the API does not start).
- **DNS:** a wildcard record for `*.<PAGES_DOMAIN>` pointing to the server's address (company DNS).
- **Certificate:** a wildcard certificate for `*.<PAGES_DOMAIN>`; `PAGES_TLS_CERT_FILE` and `PAGES_TLS_KEY_FILE` in the env file (permissions as for the main certificate). If not given, the main certificate is used; then its SAN must contain the wildcard name.
- **Env file:** `PAGES_DOMAIN=sirket-pages.local`. Optional: `PAGES_PORT` (if HTTPS is published on a port other than 443, e.g. `8443` in staging), `PAGES_MAX_SITE_BYTES` (default 200 MB), `PAGES_MAX_FILES` (default 20 000). Nginx generates the site block from `PAGES_DOMAIN` at startup (`infrastructure/nginx/templates/pages.prod.conf.template`); after a change, `dc up -d --wait`.
- **Disk:** Published builds live in the `git_storage` volume under `pages/` (the last 5 builds per site + previews of open pull requests; each at most 200 MB). **They are not in the backup** (they are regenerated from the source; [DISASTER_RECOVERY](DISASTER_RECOVERY.md) §5).
- **Verification:**
  1. In a test repository, turn on Settings → Pages (source: Branch, folder `/`); within a few seconds "Live" must appear.
  2. When the address is opened in a new tab, it must go to the application and come back, and the page must show (login handshake).
  3. On the site address, `curl -sI https://<label>.<PAGES_DOMAIN>/api/v1/user` → `302` (the application's API does not exist on the site name); on the application address, `curl -sI https://<app>/_pages/x/` → `404`.
  4. In the browser developer tools, the site tab must **not show** the `__Host-tayyar_session` cookie; only `__Host-tayyar_pages` must be there.
- **Abuse:** If a site publishes inappropriate content, a system ADMIN stops it with a reason without being a repository member: `PUT /api/v1/admin/repos/<ns>/<repo>/pages {"enabled": false, "reason": "…"}` (audit: `admin.pages_suspended`); site logins end immediately.
- **Development stack:** `http://<label>.pages.localhost:8080` (browsers resolve `*.localhost` to this machine); if `STACK_PAGES_DOMAIN=` is given empty, it is off.
