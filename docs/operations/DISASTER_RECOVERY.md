# Disaster Recovery (DR)

How to bring Tayyar back from a backup onto a new installation after losing the server, the disk or the database. The backup itself: [RUNBOOK.md](RUNBOOK.md) §1–2. Installation: [INSTALL.md](INSTALL.md). Decision: [ADR-056](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-056) §11, §14.

The RPO/RTO target has not yet been set by the product owner (ADR-050 §1). Current state: **RPO** is the age of the last successful backup (with the nightly backup, at most about 24 hours; if it exceeds 26 hours the "Backup" alert fires). **RTO** was measured in the drill below.

## 1. What must be off the server

The backup alone is not enough. Before the day of the disaster, the following must be off the server, in a place with restricted access (the company password vault, a separate backup server):

| What | Why | When it is updated |
|---|---|---|
| Backup directory (`/var/backups/tayyar`) | The database and all repositories (encrypted) | Every night (the server copies the backup) |
| `backup_encryption_key` | Backups cannot be opened without it | On backup key rotation (the old one stays for the retention period) |
| `mfa_encryption_key` (and its ID, e.g. `k1`) | Registered authenticators do not work without it | On MFA key rotation |
| SSH host keys (`tayyar-ssh-host-keys.tar`) | Without them, users get a "host key changed" warning | Once, at installation |
| Audit anchor file (`anchors.jsonl`) | Proves that the restored audit chain was not altered | Regularly (server backup) |
| `/etc/tayyar/tayyar.env` and the TLS certificate | Installation with the same settings | Whenever they change |

The other secrets (PostgreSQL passwords, internal SSH token) are not kept: they are regenerated on the new installation.

## 2. When

- Loss of the server or disk, database corruption, ransomware: the steps here, on a new server.
- Rolling back a faulty update (a release with migrations): the same steps, with the backup from before the update ([INSTALL.md](INSTALL.md) §8).
- A single corrupted repository: a full restore is not needed; first look at the `dc run --rm reconcile` report.

## 3. Steps

On the new server, do [INSTALL.md](INSTALL.md) §1–4 (prerequisites, directories, firewall, images) exactly. Then:

1. **Put back the stored keys and settings.** `/etc/tayyar/tayyar.env`, the TLS files; the `mfa_encryption_key` and `backup_encryption_key` from the vault under `/etc/tayyar/secrets/` (`0644`, directory `0700`). `MFA_ENCRYPTION_KEY_ID` in the environment file must be the ID of the stored key.
2. **Generate the other secrets:** the `deploy.mjs secrets` command in INSTALL.md §5. It does not touch the two existing keys and creates the missing ones.
3. **Put the backup and the anchor file in place:** the backup directory to `/var/backups/tayyar/`, `anchors.jsonl` to `/var/lib/tayyar/audit/` (owner `10001:10001`).
4. **Start only PostgreSQL** (empty database, roles are created; migrations do not run):

   ```bash
   dc up -d --wait postgres
   ```

5. **Put back the SSH host keys:**

   ```bash
   docker run --rm --user 0 --network none -v tayyar_git_ssh_host_keys:/k -v /root:/o:ro \
     --entrypoint tar "$TAYYAR_IMAGES/git-ssh:$TAYYAR_VERSION" -C /k -xpf /o/tayyar-ssh-host-keys.tar
   ```

6. **Restore.** The backup name is the subdirectory in the backup directory (the newest: `ls /var/backups/tayyar | tail -1`):

   ```bash
   dc run --rm -T restore 2026-12-08T10-31-04-611Z
   ```

   First the manifest signature and the digest of every file are verified; a non-empty target is refused without changing anything. The expected last line: `restore: done; reconcile clean`.

7. **Start the stack:** `dc up -d --wait`. `migrate` should print "No pending migrations to apply." (the backup carries the schema of the same release). If the backup is from an older release, `migrate` applies the missing migrations.
8. **Verify:**
   - An ADMIN signs in and the MFA code is accepted (the MFA key is correct).
   - **Admin → Overview**: the user, project, repository and open PR counts are the same as before the disaster (as of the last backup).
   - **Admin → Audit → Verify now**: the chain is intact, no anchor finding.
   - A repository is cloned over HTTPS and SSH; SSH shows no host key warning.
   - `dc run --rm reconcile`: `"clean": true`.
9. **Afterwards:** set up the nightly backup timer and make the anchor file append-only again (`chattr +a /var/lib/tayyar/audit/anchors.jsonl`; INSTALL.md §7). After the restore, audit sealing restarts within two rounds (at most 10 minutes). The "Backup" alert may stay open until the first nightly backup (the last successful backup is the restored one). Tell users that writes after the last backup (pushes, PRs, comments) are lost; commits they have in their local clones can be pushed again.

## 4. Drill (staging, 2026-12-08)

On the local staging stack (Phase 10, P10-11), the steps above were applied with a script:

1. A backup was taken; the SSH host keys and the MFA and backup keys were copied "off the server".
2. Disaster: `docker compose down -v` (all volumes: database, Git storage, SSH host keys) and all secret files except the two keys were deleted.
3. New installation: new secrets (the two keys stayed the same), only PostgreSQL, the SSH host keys were put back.
4. Restore, starting the stack, verification.

| Check | Before the disaster | After |
|---|---|---|
| Users (active/suspended/closed), projects, repositories (+trash), open PRs | 4/0/0, 3, 5+0, 1 | 4/0/0, 3, 5+0, 1 |
| `yonetici` sign-in + TOTP | works | works (same MFA key) |
| Audit chain | intact | intact (101 entries), 0 anchor findings |
| `git clone` (HTTPS, new PAT) `ui-repo` HEAD | `d4160153ae21` | `d4160153ae21`, `git fsck` clean |
| Reconciliation | clean | `"clean": true` |
| SSH host key (ED25519) | `SHA256:PZY2fB3r…HPA` | same |
| Restore output | – | 3 repositories from bundles, 2 empty repositories; 0 fsck errors; reconcile clean |

Durations (seconds):

| Step | Duration |
|---|---|
| Backup and off-server copies | 6 |
| New installation (secrets, PostgreSQL, host keys) | 6 |
| Restore | 1 |
| Starting the stack (migrate, API, web, Nginx healthy) | 18 |
| **From restore to running** | **25** |
| Verification (script; including waiting for the TOTP window) | 23 |
| Building the images without cache (`build --no-cache`; 10-core development machine, base images and pnpm package store cache local) | 76 |

Staging is a small data set (5 repositories, about 140 KB). On a real server, the restore time grows with the size of the database and repositories; bundles are unpacked one after another and every repository goes through `fsck`. On an empty server, downloading the base images and npm packages also adds to the build time. The real RTO, including preparing the server, building the images and copying the backup, must be measured with the first real drill in P10-13. The drill must be repeated at least once a year and after every major release.

## 4b. Drill (empty server, 2026-12-16)

In the pre-launch installation rehearsal ([INSTALL_REHEARSAL_2026-12](../development/INSTALL_REHEARSAL_2026-12.md)). The first server was installed according to INSTALL.md, passed the smoke test, and was backed up. The backup directory, the two keys, the SSH host keys, the anchor file and the environment file were copied to the vault. Then the first server was shut down. On a second, **empty** Ubuntu 24.04 server (only Docker installed), the steps above were applied to the letter.

| Check | Before the disaster | After |
|---|---|---|
| Users, projects, repositories, open PRs, issues, releases, CI runs, Pages sites, SSH keys | 2, 1, 7, 2, 1, 1, 5, 2, 1 | same |
| Audit entries | 114 | 114 + the restore's and reconciliation's own entries |
| All refs of the 7 repositories (ref name + object digest) | fingerprint | same |
| SSH host key (ED25519) | `SHA256:KY0/ANAS…WX8` | same |
| Audit chain and anchor | intact | intact, 0 anchor findings |
| Pages | 2 sites: 3 publishes from a branch, 1 CI publish | the branch publishes were ready again on their own within 15 s; the CI publish dropped with the note "The files are not in the backup…" (as in §5) |
| Reconciliation | – | `"clean": true` |
| Smoke test (firewall on) | 52/52 | 52/52 |

| Step | Duration |
|---|---|
| Directories, files from the vault, firewall | 1 s |
| Building the images (empty Docker, base images and npm packages from the internet) | 122 s |
| Secrets, PostgreSQL, SSH host keys | 18 s |
| Restore (6 bundles, 1 empty repository, fsck) | 1 s |
| Starting the stack | 22 s |
| **From an empty server to running (excluding copying the backup)** | **about 3 min** |

**Bug found:** after the restore, audit sealing stopped. The sealing horizon carried the transaction number of the old PostgreSQL cluster, while the new cluster counted numbers from the start. No entry was sealed until the new counter caught up with the old one. In production this could have taken months. Fixed (`d16271b`, migration `20261216120000_audit_seal_restored_horizon`): a horizon in the future is discarded. Verified in the update rehearsal on the same server: in the second round after the migration, all 119 pending entries were sealed and an anchor was added.

## 5. Known limits

- Writes after the last backup are lost (RPO). More frequent backups come with the RPO/RTO decision (product owner).
- Messages waiting in the email queue that are in the backup are sent after the restore; they may belong to events from before the disaster.
- Pages publishes (`git_storage/pages/`) are not in the backup; they are regenerated from the source (ADR-066 §6). After the restore, the API notices publishes without files within the first few minutes: **branch-sourced** sites are republished on their own (same version, the address does not change); the publish of **CI-sourced** sites drops with the note "The files are not in the backup; run CI again to publish again." and the site shows as "not published" until CI runs again. Site sign-ins (`pages_sessions`) come back with the backup but are tied to the main sessions; when the sessions are ended, they end too.
- The code search index (`code_search_files`, `code_search_repos`) exists in the backup only as tables, without rows ([ADR-068](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-068) §11). After the restore, the API's consistency job (within the first 10 minutes) queues every repository and the index is rebuilt from Git. During this time, search shows an "indexing" note and results may be incomplete. If the administrator does not want to wait, they can click "Rebuild index" on the system page.
- Sessions come back with the backup. If the disaster was a security incident, end all sessions after the restore and have passwords/PATs reset ([security/](../security/README.md)).
