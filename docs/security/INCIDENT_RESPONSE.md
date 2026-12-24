# Incident Response: Leaked Credential, Account Takeover

Steps for two common incidents. First **stop**, then **investigate**, then **recover**. Architecture: [SECURITY_ARCHITECTURE](../architecture/SECURITY_ARCHITECTURE.md) §5, [ADR-057](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-057). Every administrator action is written to the audit log.

## Tools at hand

| Who | Where | What it does |
|---|---|---|
| User | **Settings → Security → Personal access tokens** | Revokes a single PAT; the last use time is visible (the IP only in the database: `personal_access_tokens.last_used_ip`) |
| User | **Settings → SSH keys** | Deletes a single key; the last use time is visible |
| User | **Settings → Security → Sessions** | Sees sessions (IP, browser, last seen) and ends them one by one |
| User | **Settings → Security → Password** | Changes the password; **other sessions** end (PATs and SSH keys remain) |
| ADMIN | **Admin → Users → ⋯ → Suspend** | Immediately: all sessions and PATs are revoked, **all SSH keys are deleted** (fingerprints go to the audit log), sign-in is refused. Reactivation brings none of these back |
| ADMIN | **⋯ → Reset two-step verification** (reason required) | The MFA factor and recovery codes are deleted, sessions and PATs are revoked |
| ADMIN | **⋯ → Create reset link** | A one-time link (sent to the user if email is enabled) |
| ADMIN, AUDITOR | **Admin → Audit** | Filter by action prefix, actor, date and repository; CSV/NDJSON export; chain verification |

What the audit log keeps for Git: every `push` (`git.push`, rejected ones as `git.push.rejected`), the first use of a PAT (`pat.used`), an ADMIN's access to someone else's repository (`admin.repository.accessed`). If the actor type is `TOKEN` or `SSH_KEY`, the entry records which credential was used. **Reads (`clone`/`fetch`) are not logged individually**: you cannot know for certain which repositories were read while a PAT or key was leaked. All repositories the user can read must be treated as read.

## 1. Leaked PAT or SSH key

Example: a token was pasted into a chat channel, a log or a repository; a private key was on a lost laptop.

**Stop (within minutes):**

1. If the user can be reached: they revoke the PAT under **Personal access tokens**, or delete the key under **SSH keys**. The effect is immediate: the API checks on every request, and sshd reads the keys from the internal API on every connection.
2. If the user cannot be reached: an ADMIN **suspends** the account. This shuts down all of the user's PATs and SSH keys at once.
3. If the leak is in a repository (the token text was committed): removing the text from history does not invalidate the token. Revoke first, then clean up. The token starts with `tyrp_`, and thanks to the trailing checksum, tools such as gitleaks recognize it.

**Investigate:**

4. For a PAT, the last use time is visible in the token list; if there was a use after the leak, the incident is serious. The server administrator reads the IP from the database (`SELECT name, last_used_at, last_used_ip FROM personal_access_tokens WHERE token_prefix = '…'`; the prefix is the visible part at the start of the token).
5. **Admin → Audit**, actor = the user, date = since the leak: `git.push` and entries with a `TOKEN`/`SSH_KEY` actor. If there is an unexpected push, check the branches and recent commits in the affected repositories (with the repository owners). A force push is already rejected on protected branches (`git.push.rejected`).
6. If the account was suspended, the fingerprints of the deleted keys are in the `deletedSshKeys` field of the `user.suspended` entry; match them against the entries with an `SSH_KEY` actor.

**Recover:**

7. The user creates a new PAT (with the narrowest scope needed and a short lifetime) or generates and adds a new key pair. If the account was suspended, an ADMIN clicks **Reactivate**; since the user's other PATs and keys are gone too, the user must recreate them as well.
8. Record: what leaked, when it was noticed, when it was revoked, the result of the investigation. Attach the audit export (CSV) to the incident record.

## 2. Suspected account takeover

Signs: the user sees a session or push they do not recognize; there is an SSH key or PAT they do not recognize; a notification that their MFA was changed; a user who says someone signed in from somewhere else.

**Stop:**

1. An ADMIN **suspends** the account **immediately** and writes the incident number into the reason. All sessions, PATs and SSH keys close at once, including any key the attacker may have added (ADR-057). A Git transfer in progress at that moment can last at most as long as the transfer timeout.
2. If the account is an ADMIN or AUDITOR (can see all repositories): treat it as a serious incident; another ADMIN suspends it (an ADMIN cannot suspend themselves). If that account is the only ADMIN, a new ADMIN is created on the server. `admin-create` only works when there is no active ADMIN; it becomes usable once the compromised account is suspended ([INSTALL](../operations/INSTALL.md) §6).

**Investigate** (while suspended; together with the user):

3. **Admin → Audit**, actor = the user, the last 30 days (or back to the first suspicious entry). In particular: `auth.login.succeeded` (IP, browser), `auth.mfa.disabled`/`enabled`/`recovery_code_used`, `auth.password.changed`, `pat.created`, `ssh_key.added`, `git.push`, `member.*`/`collaborator.*` (did they grant permissions to themselves or someone else), `repository.transferred`/`deleted`.
4. If there are permission changes, revert them (memberships, collaborators, branch protections). A deleted repository can be restored if it is in the trash.
5. Unexpected pushes: review the branches and commits with the repository owners; undo the unwanted change with `git revert` through the normal PR flow. Branch protection rules are not bypassed one-off for anyone, including ADMIN; if an unprotected branch was damaged by a force push, push the correct commit again.
6. If the account was an ADMIN, also: the `user.*` entries (new user, role change, suspending or resetting other accounts) and `admin.repository.accessed`. For repositories that were read, the note above applies: all repositories are treated as read.
7. Verify that the chain is intact (**Audit → Verify now**). If there is an anchor finding, the entries may have been tampered with: [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md) and the server administrator.

**Recover:**

8. The user's identity is verified through the company's internal procedure (in person or by a known phone number).
9. With the user present (or on the phone), the ADMIN does in a row: **Reset two-step verification** (reason: the incident number), **Reactivate**, **Create reset link**. The user sets a new password through the link **immediately**; this ends all sessions opened up to that moment. Then they set up MFA again (required for ADMIN/AUDITOR) and recreate their PATs and SSH keys.

   The order is this because a reset link does not work for a suspended user. Between reactivation and the moment the password changes, **the old password is still valid**; if the attacker knows the password, they can sign in during these few minutes. Therefore:
   - Keep the window short: the three actions and setting the password are done in the same sitting.
   - Check afterwards: in **Audit**, there must be no `auth.login.succeeded`, `pat.created` or `ssh_key.added` between reactivation and the password reset. The user's token and key lists must contain only what they newly created themselves (suspension deleted them all; anything extra belongs to the attacker, is deleted immediately, and the incident is repeated from step 1).
10. Ask the user whether they use the password anywhere else; if they do, ask them to change it there too. If the password is on the common password list, the system already rejects it.
11. Record: the timeline (first suspicious entry, detection, suspension, recovery), affected repositories, reverts made. Attach the audit export.

## 3. Suspected multiple accounts or server

If several accounts are affected at the same time, or if secrets (database password, MFA key, internal SSH token) are suspected to have leaked, the problem is not at account level but at server level:

- Suspend the affected accounts.
- Rotate the secrets ([INSTALL](../operations/INSTALL.md) §9). If the MFA key is thought to have leaked, rotating is not enough: the attacker may already have decrypted the TOTP secrets with the old key. MFA must be reset and set up again for all users.
- If the server was compromised: install on a clean server with a backup from before the incident, using [DISASTER_RECOVERY](../operations/DISASTER_RECOVERY.md). After the restore, all sessions are ended and all passwords and PATs are reset.
