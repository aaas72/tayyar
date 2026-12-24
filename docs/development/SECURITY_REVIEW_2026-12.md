# Independent security review (2026-12-14)

Before go-live, four reviews independent of the code's author were done: authorization, Git/CI/Pages, web session, information leakage. No critical or high-severity findings came up. The findings below were fixed. Every fix has a test; where possible, the test was verified by seeing it fail without the fix.

## Fixed

| Finding | Impact | Fix | Evidence |
|---|---|---|---|
| The `next` redirect after login accepted values like `/\evil.com` | Open redirect (phishing) | `safeNextPath` parses the URL and compares the origin (`8a7f01a`) | web `api.test` |
| Pages access code: a nonexistent site returned 404, an unauthorized site 403 | The existence of private sites could be inferred | Both 404 (`8a7f01a`) | e2e `pages-site`, web `pages-auth` |
| API responses had no cache header | On a shared computer, data could remain in the browser cache | Default `Cache-Control: no-store` (`8a7f01a`) | e2e `security-phase9` |
| A notification could be sent for a deleted repository | The name of deleted content in an email | `RepositoryReaders.ofRepository` returns nobody for a deleted repository and project (`8a7f01a`) | e2e `notification-email` |
| An ADMIN could move a repository into their own namespace with administrator privileges | Taking repository ownership for oneself with administrator privileges | `403 override_self_target` if they have their own role in the target (`8a7f01a`) | e2e `repos` |
| In an archived repository, secret scanning and the template setting could be changed; deleting a CI secret did not take the repository lock | The archive's "read-only" promise could be broken | `repository_archived`; `lockRepository` on delete (`8a7f01a`) | e2e `repos` |
| The authorization coverage test knew 15 controllers | A new route could remain without an authorization check | The test finds the controllers itself (23 controllers, 145 tests) (`8a7f01a`) | unit `route-coverage` |
| The runner queued a job's log output without limit | A step like `yes` could bring the runner (256 MB) down on memory and kill all the jobs on it | Beyond the 4 MB job log limit, output is discarded on the runner too (`366d8ce`) | unit `log-sender` |
| A CI job could fill the server disk | The database and repositories are on the same disk: an outage for everyone | The runner measures what the container wrote every 15 s and stops the job when `CI_JOB_DISK_MB` (default 10 GB) is exceeded (`366d8ce`) | unit `job`, integration with real Docker (600 MB / 512 MB limit) |
| Secret scanning skipped merge commits | A key added while resolving a conflict could be pushed without being scanned | `git log --cc`; only the lines the merge itself wrote are scanned (`408a380`) | e2e `secret-scan` (fails without the fix), unit `added-lines` |
| A browser commit did not go through git's fsck check | Names that count as `.git` on Windows/macOS (`.git.`, `git~1`, `.git` with invisible characters) and a `.gitmodules` whose contents were not checked could be written | `writablePath` refuses them with git's rules; ADR-067 §7 (`6c32c74`) | unit `edit`, e2e `web-edit` P9 |

## Product decisions ([ADR-075](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-075))

| Finding | Decision | Implementation |
|---|---|---|
| W3: PATs and SSH keys stayed valid after a password reset | Revoke on reset + email on a new credential | The reset revokes tokens and deletes SSH keys; a change with the old password does not touch them; `credential_added` email. e2e `forgot-password` (fails without the fix), unit `email-templates` |
| G4: A "pull request required" branch that allows deletion could be deleted and re-created with content that did not go through a pull request | Block re-creation | Only Maintainer and up can create such a branch (`creation`). e2e `branch-protection` G4 (fails without the fix), unit `protection` |
| W2: The login lockout can reveal that a username and an email belong together | Leave as it is | Documented |
| A Developer can read CI secrets; an `api:write` PAT can change code | Document, do not change | Warning on the CI secrets card and in Help |

## Low severity, left for now

- For a queued email, access is not checked again at send time; recipients are filtered when the notification is created (`RepositoryReaders`). A person whose access is removed between creation and sending may receive that one email.
- Member lists show the member's account status (e.g. suspended); only those who can see that project or repository see the list.
- In Pages, HTML is revalidated on every request (`private, no-cache`), other files are kept in the browser for 5 minutes (`private, max-age=300`). A person whose access is removed may see an image they opened earlier for at most 5 more minutes.
