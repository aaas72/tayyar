# Operations Guide (Runbook): Backup, Restore, Reconciliation, Email

How to carry out the maintenance tasks introduced in Phase 9. Rationale for the decisions: [ADR-048](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-048) (email), [ADR-049](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-049) (audit chain) and [ADR-050](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-050) (backup). Security incidents and secret rotation: [security/](../security/README.md).

In production (Phase 10) the maintenance commands are ready-made services in compose's `ops` profile and mount their secrets themselves: `dc run --rm -T backup`, `dc run --rm -T restore <name>`, `dc run --rm reconcile`, `dc run --rm mfa-rekey`; installation, upgrade and secret rotation: [INSTALL.md](INSTALL.md), disaster recovery: [DISASTER_RECOVERY.md](DISASTER_RECOVERY.md). The `docker compose run … -v …` examples below are for the Phase 9 development stack; the behavior and output are the same.

## General rules

- Commands run without a shell; passwords are in a file or an environment variable, not in argv. No secret is written in command output; sharing the output is safe.
- Secret files (`BACKUP_ENCRYPTION_KEY_FILE`, `BACKUP_DATABASE_URL_FILE`, `SMTP_PASSWORD_FILE`) have `0600` permissions and are never committed to Git.
- The result of every command is written to the `maintenance_runs` table; the **Overview** and **Maintenance** pages in the admin panel show the latest runs.

## 1. Backup

### Settings (read only by the maintenance commands, not by the API)

| Variable | Meaning |
|---|---|
| `BACKUP_DIR` | The directory backups are written to (absolute path). Each backup is a subdirectory: `db.dump.enc`, `repos/<id>.bundle.enc`, `manifest.json`. |
| `BACKUP_ENCRYPTION_KEY_FILE` | 32 random bytes, base64. The value cannot be given as an environment variable, only as a file. |
| `BACKUP_DATABASE_URL` or `BACKUP_DATABASE_URL_FILE` | Connection as the schema owner (`tayyar_migrator`). If not given, `MIGRATION_DATABASE_URL`. |
| `BACKUP_RETENTION_DAYS` | Default 90 (31–3650). Older backup directories are deleted at the end of the command. |
| `BACKUP_FREEZE_GRACE_SECONDS` | Wait after the freeze for running writes to finish, default 5. |
| `PG_DUMP_COMMAND`, `PG_RESTORE_COMMAND` | JSON argv array, the first element an absolute path. Default `/usr/bin/pg_dump`, `/usr/bin/pg_restore` (the API image has the PostgreSQL 18 client). |

Create the key once and keep it **outside the server as well**; without the key no backup can be opened:

```bash
umask 077
openssl rand -base64 32 > /etc/tayyar/secrets/backup_key
```

### Running in the Docker stack

The API image contains the backup command. The backup directory and the secret files are mounted with `docker compose run`; the running `api` container and the `git_storage` volume stay as they are:

```bash
docker compose run --rm --no-deps -T \
  -v /var/backups/tayyar:/backups \
  -v /etc/tayyar/secrets:/run/secrets/tayyar:ro \
  -e BACKUP_DIR=/backups \
  -e BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/tayyar/backup_key \
  -e BACKUP_DATABASE_URL_FILE=/run/secrets/tayyar/backup_database_url \
  api node dist/cli/backup.js
```

The `backup_database_url` file contains `postgresql://tayyar_migrator:<password>@postgres:5432/<database>`. The container user (`10001`) must be able to write to the backup directory and read the secret files.

In development: add `BACKUP_DIR` and `BACKUP_ENCRYPTION_KEY_FILE` to `.env` and run `pnpm backup`. If there is no local `pg_dump` 18, use the one in the container: `PG_DUMP_COMMAND=["/usr/local/bin/docker","exec","-i","-e","PGUSER","-e","PGPASSWORD","-e","PGDATABASE","tayyar-postgres-1","pg_dump"]` (the absolute path of docker depends on the system; `which docker`).

### What happens

1. The write freeze goes on, and `BACKUP_FREEZE_GRACE_SECONDS` is waited out. Meanwhile pushes and writes in the web UI get `503` ("maintenance"); reads continue.
2. One consistent database dump with `pg_dump`, and a `git bundle` for each repository (including those in the trash).
3. The freeze is lifted; it is lifted even on an error. The duration is in the output and in the manifest (5.1 s with 5 repositories in the Phase 9 stack test).
4. The files are encrypted with AES-256-GCM, the manifest is signed, and backups past the retention period are deleted.

Example output:

```
backup: write freeze on; waiting 5 s for running writes
backup: database dumped (124277 bytes)
backup: write freeze off after 5.1 s
backup: backup 2026-12-07T17-34-14-426Z done: 5 repositories, 132279 bytes before encryption
```

### Scheduling

The frequency has not been set by the product owner yet (RPO/RTO deferred, ADR-050 §1). Example systemd timer (once a day, at night):

```ini
# /etc/systemd/system/tayyar-backup.service
[Service]
Type=oneshot
WorkingDirectory=/opt/tayyar
ExecStart=/usr/bin/docker compose run --rm --no-deps -T -v /var/backups/tayyar:/backups -v /etc/tayyar/secrets:/run/secrets/tayyar:ro -e BACKUP_DIR=/backups -e BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/tayyar/backup_key -e BACKUP_DATABASE_URL_FILE=/run/secrets/tayyar/backup_database_url api node dist/cli/backup.js

# /etc/systemd/system/tayyar-backup.timer
[Timer]
OnCalendar=*-*-* 03:15
Persistent=true
[Install]
WantedBy=timers.target
```

Copying `BACKUP_DIR` off the server (3-2-1, an immutable copy) is the job of the server backup.

### If something goes wrong

- If the exit code is not 0, the backup card in the admin panel is red; the error appears in Turkish, with the technical text in parentheses.
- "a write freeze is already in place": another backup or restore is running or was interrupted. Make sure no other maintenance command is running, then delete the `GIT_STORAGE_ROOT/write-freeze` file (writes get `503` until then).
- A half-finished backup directory is deleted by the command; older backups are not affected.

## 2. Restore

Done only into an **empty** database and an **empty** Git storage; a non-empty target is refused without anything being changed. First the manifest signature and the digests of all files are verified, then the target is checked.

1. Stop the API: `docker compose stop api git-ssh`.
2. Prepare the empty database as the superuser (the same privileges as `01-roles.sql`):

   ```sql
   CREATE DATABASE "tayyar_yeni" OWNER tayyar_migrator;
   \c tayyar_yeni
   REVOKE ALL ON DATABASE "tayyar_yeni" FROM PUBLIC;
   GRANT CONNECT ON DATABASE "tayyar_yeni" TO tayyar_app;
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   ALTER SCHEMA public OWNER TO tayyar_migrator;
   GRANT USAGE ON SCHEMA public TO tayyar_app;
   ```

3. Prepare an empty storage: a new Docker volume (owner `10001:10001`, mode `0700`) or an empty directory.
4. Restore. Target storage `GIT_STORAGE_ROOT`, target database `BACKUP_DATABASE_URL(_FILE)`:

   ```bash
   docker compose run --rm --no-deps -T \
     -v /var/backups/tayyar:/backups \
     -v /etc/tayyar/secrets:/run/secrets/tayyar:ro \
     -v tayyar-yeni-storage:/srv/restore -e GIT_STORAGE_ROOT=/srv/restore \
     -e BACKUP_DIR=/backups \
     -e BACKUP_ENCRYPTION_KEY_FILE=/run/secrets/tayyar/backup_key \
     -e BACKUP_DATABASE_URL_FILE=/run/secrets/tayyar/restore_database_url \
     api node dist/cli/restore.js 2026-12-07T17-34-14-426Z
   ```

   Expected output:

   ```
   restore: backup 2026-12-07T17:34:14.426Z verified: database and 5 bundles
   restore: database restored
   restore: 5 repositories restored, 0 empty, 0 missing in the backup, fsck failures: 0
   restore: done; reconcile clean
   ```

5. Start the application with the new database and storage (`POSTGRES_DB` and the `git_storage` volume), and verify by logging in and cloning a repository. The audit log comes back unchanged; the restore itself is added as `maintenance.restore` and `maintenance.reconcile`.

Reasons for refusal: the signature or a digest does not match (a file changed, wrong key), the target database has tables, `repositories/` or `trash/` in the target storage is not empty, there is a freeze file in the target. If an error happens during the restore, the target storage stays frozen; delete the target and start over.

## 3. Reconciliation

Compares the database with the Git storage on disk; the refs on disk are the source of truth. Runs once a week inside the API, and also with **Overview → Reconcile → Run now** in the admin panel; both only produce a **report**.

```bash
docker compose run --rm --no-deps -T [secret mounts as for the backup] api node dist/cli/reconcile.js           # report
docker compose run --rm --no-deps -T [secret mounts as for the backup] api node dist/cli/reconcile.js --apply   # repair
```

| Finding | What `--apply` does |
|---|---|
| Repository in the database but not on disk | Nothing; a restore from backup is needed |
| Directory on disk without a row in the database | Moves a directory whose name is a repository ID and which is older than 1 hour to `trash/`. Directories whose name is not an ID are only reported. |
| Directory in `trash/` without a row | Nothing: review it and delete it by hand. Reconciliation deletes nothing, so the report after `--apply` also shows this directory. |
| Open pull request's head object is missing | Fixes it from the pull request ref; if the ref is missing too, reports it |
| Published release without its tag | Reports it |
| Unfinished push older than 24 hours | Reports it |

## 4. Email (SMTP)

| Variable | Meaning |
|---|---|
| `SMTP_HOST` | If empty, email is off: "Forgot password" is not shown, notifications stay in the app only, the invitation link is shown to the administrator. |
| `SMTP_PORT`, `SMTP_SECURITY` | `tls` (465), `starttls` (587, default), `none` (in production only to localhost; the API does not start with another host). Certificate verification cannot be turned off. |
| `SMTP_USER`, `SMTP_PASSWORD_FILE` | The password is read only from the file; it does not appear in responses or logs. |
| `MAIL_FROM` | Sender address. |
| `APP_PUBLIC_URL` | The root of the links in emails; if not set, the first entry of `APP_ORIGINS`. |

- **Test:** on the Administration → Overview → Email card, "Send me a test email" sends to the administrator's own address (audit `admin.email.test`).
- **Monitoring:** the same card shows the numbers sent and failed in the last 24 hours. Temporary errors are retried 5 times at intervals of 1, 5, 15 and 30 minutes; a permanent rejection (`5xx`) fails immediately. The body of a sent email is deleted.
- **Development:** `pnpm mail:up` starts Mailpit (UI at http://127.0.0.1:8025). In `.env`: `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`, `SMTP_SECURITY=none`, `MAIL_FROM=…`. No real mail is sent.
- **Docker stack:** the `api` service does not have the SMTP variables and an egress network to SMTP yet. The company relay and the `egress-smtp` network will be added in Phase 10 (ADR-048 §8). Until then email is off in the Docker stack.

## 5. Audit chain

- Entries are sealed every 5 minutes, and verified once a day and with **Audit log → Verify now**. If the result is "Problem found", the first broken sequence number and the reason are shown: move on to incident response in [security/](../security/README.md).
- If `AUDIT_ANCHOR_FILE` is not set, the panel warns: if someone with full access to the database recomputes the chain from the start, this goes unnoticed. In production the anchor file must live on an immutable target outside the platform (Phase 10).
- An export (CSV/NDJSON) is at most 100 000 rows and is itself recorded as `audit.exported`.

## 6. Alerts (Phase 10, ADR-056 §7)

The API checks the conditions below every 15 minutes (and 1 minute after startup). When a condition starts, an alert opens; when it ends, the alert closes; both are written to the audit log (`system.alert.opened` / `system.alert.resolved`) and an email goes to all active ADMINs. When an open alert becomes critical, and every 24 hours, a reminder email arrives. List: Administration → Overview → Alerts (ADMIN, AUDITOR; `GET /api/v1/admin/alerts`).

| Alert | Condition | What to do |
|---|---|---|
| Disk usage | Git storage disk at 80% (warning) / 90% or free space below `GIT_MIN_FREE_BYTES` (critical) | Free up space or grow the disk; the trash deletes repositories whose period has expired |
| Write freeze in place | The `write-freeze` file is older than 30 minutes | An interrupted backup/restore: §1 "If something goes wrong" |
| Backup | The last backup failed (critical) or there has been no successful backup for `ALERT_BACKUP_MAX_AGE_HOURS` (26) hours (warning); `0` turns it off | Check the timer and the backup log (§1) |
| Audit chain | The last verification found an inconsistency | §5; handle it as an incident |
| E-mail cannot be sent | A failed email in the last 24 hours | §4 |
| Reconcile findings | The last reconciliation reported findings or failed | §3 |
| Repository integrity | The last integrity check (`git fsck`) found a broken repository (critical) or could not complete (warning) | The "Integrity check" row under Administration → Maintenance gives the IDs of the broken repositories. Restore the repository from backup (§2) or push it again from a sound clone; then verify with **Run integrity check**; the alert closes with a clean check ([ADR-081](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-081)) |
| No CI runner | CI jobs have been waiting in the queue for more than 15 minutes and no runner is online | [INSTALL §11](INSTALL.md#11-ci-runner-phase-12-adr-060): `dc ps runner`, `dc logs runner` |

If email is off (no SMTP), alerts appear only in the panel. If SMTP itself is broken, the "E-mail cannot be sent" alert cannot arrive by email either; check the panel and the container logs regularly.

## 7. Vulnerability database (Phase 22, ADR-074)

Dependency alerts are computed from local OSV data; without the data no alerts are produced, and the repositories' "Security" tab says so. Status: Administration → Overview → "Vulnerability database" (last update per ecosystem, source, number of records, last error; "stale" if older than 7 days).

- **If the server has outbound internet access:** `ADVISORY_SYNC_ENABLED=true` in the env file. Once a day the API downloads `npm/all.zip` and `PyPI/all.zip` from under `ADVISORY_SOURCE_URL` (default `https://osv-vulnerabilities.storage.googleapis.com`), with GET only; if nothing changed (ETag), it does not download. Outbound HTTPS to this address must be allowed in the firewall. If an internal mirror is used, `ADVISORY_SOURCE_URL` is changed, with the same directory structure. "Update now" on the card starts it immediately.
- **If there is no outbound access:** download the archives on a machine that can reach the internet (`curl -fLO https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip`, the same for PyPI) and upload them on the card after choosing the ecosystem (at most 512 MiB; the npm archive was ~224 MB in 2026-12). Or on the server:

```bash
dc run --rm --no-deps -T -v /tmp/npm-all.zip:/tmp/all.zip:ro api node dist/cli/advisories-import.js npm /tmp/all.zip
```

  The command replaces the ecosystem's data in one transaction, then re-matches all repositories; the exit code is `1` when it is refused. In development: `pnpm advisories:import npm <file>` (a relative path is relative to the repository root).
- **If something goes wrong:** a broken archive or one for the wrong ecosystem is refused, and the old data stays as it is; the reason is on the card in the "Last attempt" row. Only one import runs at a time.
- **Scanning:** every push to the default branch queues the repository; in addition, missing or stale scans are queued every 10 minutes. `DEPENDENCY_SCAN_ENABLED=false` turns scanning off completely.
- **Backup:** the vulnerability data and the package lists go into the backup with the table data; so do the alerts and the dismissal decisions. No extra work is needed after a restore.

## 8. Development environment

- `pnpm test:e2e` uses its own database (`<POSTGRES_DB>_test`); it does not write to the development database (ADR-054).
- Fake data for a clean development setup: `DEMO_ADMIN_LOGIN=… DEMO_ADMIN_PASSWORD=… pnpm db:seed:demo` (needs an empty database and an active ADMIN without MFA; that is, `MFA_ENFORCE=false`, which is possible only outside production).
- `MFA_ENFORCE=false` keeps the API from starting in production ("cannot be false in production", ADR-052).
