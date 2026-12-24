# Phase 19 Test Report: @mentions

> **Date:** 2026-12-13 · **Scope:** P19-01 – P19-07 ([plan](PHASE_19_IMPLEMENTATION_PLAN.md), [ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070), GitHub issue #5) · **Status:** Approved by the product owner (2026-12-13: "approved, move on to the next one in #20")

## 1. Summary

Writing `@username` in an issue or pull request text sends that person a notification, and the name becomes a link to the person's page. Typing `@` opens a suggestion list below the cursor.

- **Sources (six):** issue body, issue comment, PR body, PR comment, review summary, line comment (including replies). Works on create and edit.
- **Parsing (`@tayyar/shared`, `extractMentions`):**
  - Code blocks, inline code, links and autolinks are skipped.
  - Email addresses such as `ayse@firma.com` do not count as names.
  - The same name counts once. Case does not matter.
- **Who gets notified:**
  - Only active users who can read the subject (`IssueAccess.readers`).
  - A name without access, a suspended one or a non-existent one is silently skipped; no error is returned to the writer, the response is the same. Who exists or has access does not leak.
  - If the writer mentions themselves, there is no notification.
  - A person named in a text gets the "mentioned" notification for that text; they do not also get a "commented" or "reviewed" notification for the same text.
- **Editing:**
  - Notified people are kept in the `mentions` table and are not deleted on edit.
  - Only names that newly enter the text are notified. A name removed and added back is not notified a second time.
- **Limit:** more than 50 distinct names in a text is `422 too_many_mentions`. The check runs before the operation; the text is not saved. The UI shows a Turkish message.
- **Participant:** a mentioned person becomes a participant of the subject; they receive the following comment, close and merge notifications.
- **Email:**
  - New setting: Settings → Notifications → "Also email me when I am mentioned" (`users.email_mentions`, on by default). Below the general email setting; disabled while the general setting is off.
  - The bell notification is always written.
  - The email has the actor, title and link; no text.
- **Links:**
  - Read responses have a `mentions` field next to every text.
  - Mappers extract the names in the text. `MentionsInterceptor` keeps only existing users, with one query per response.
  - The web turns `@name` into a `/<name>` link only for names in this list and only in text nodes. Names inside code and links stay text.
- **Suggestions:**
  - Endpoint: `GET /api/v1/repos/:ns/:repo/mentionable?q=`.
  - Access: requires `repository.read`; a user who cannot read gets `404`. Also works with an `api:read` token.
  - Candidates: the repository owner, collaborators and project members. They must be active and still able to read (`assignable`). The asking person is not in the list.
  - ADMIN and AUDITOR are not in the list if they read only through their system roles.
  - Matching is at the start of the username or of any word of the display name, with Turkish lowercasing. At most 8 results.
- **UI:**
  - `MentionTextarea` is used in the six text fields and in the edit boxes. It is not used in the merge commit message.
  - If `@` is at the start of a word, the list opens below the cursor. The position is measured with a hidden div that mirrors the text box and set via CSSOM; no inline `style` attribute is written.
  - Keyboard: arrows, Enter/Tab selects, Esc closes (does not affect the surrounding form). It can also be selected with the mouse.
  - The notification list has an `@` icon and the text "mentioned you" for the new type.
- **Database:**
  - `mentions` table: user, repository, subject (issue or PR) and source (comment, review, line comment or body).
  - CHECKs: one subject, at most one source, source type consistent with the subject, `source_id` consistent. `UNIQUE (source_id, user_id)`.
  - `users.email_mentions` column. Two new types added to the `notifications.type` CHECK.
- **Docs:** DATABASE_DESIGN §2.9, SYSTEM_ARCHITECTURE §5.2 (Mentions sublayer), SECURITY_ARCHITECTURE (mentions).

No audit record: adding and editing comments is not written to the audit log today either (ADR-070 §11 had been corrected accordingly). No new npm dependency.

| Package | Tests | Result |
|---|---|---|
| `packages/shared` (Phase 19: parser 5 tests) | 381 | ✅ 381/381 |
| `apps/api` unit | 626 | ✅ 626/626 |
| `apps/api` e2e (real PostgreSQL and `git`; Phase 19: `mentions` 6 tests, preference test updated) | 724 | ✅ 722/722, 2 skipped (65 files), third run (§4) |
| `apps/runner` | 44 | ✅ 39/39, 5 skipped (without Docker) |
| `apps/git-ssh` | 24 | ✅ 24/24 |
| `apps/web` (Phase 19: Markdown links 2, suggestion box 4, setting 1) | 440 | ✅ 440/440 |
| `pnpm lint`, `typecheck`, forbidden API check | – | ✅ clean |
| Browser smoke test (development, Chrome; Phase 19 steps added) | 45 steps | ✅ 45/45, 0 CSP violations, second run (§4) |
| Browser smoke test (HTTPS staging) | 46 steps | ✅ 46/46, 0 CSP violations, first run |
| `pnpm db:drift`, `pnpm build` | – | ✅ no drift, clean build |
| gitleaks (Phase 19 commits) | – | ✅ no findings |

## 2. Exit criteria

| # | Criterion | Evidence |
|---|---|---|
| M1 | Writing `@name` in any of the six texts sends that person a bell notification; email goes according to the setting. It does not count in a code block, inline code, a link or an email address | e2e: issue body, issue comment, PR body, PR comment, review summary, line comment and reply; a `*.mentioned` notification for each. No notification for names in a code block, inline code or an email address. A user with mention emails off got the bell notification and no email; one with it on got both. Shared parser tests: code, link, autolink, email address, `@` inside a word. Smoke test: email "mentioned you", link present, no text |
| M2 | On edit only newly added people are notified; a person removed and added again does not get a second notification | e2e: an issue body was edited three times (name added, all removed, added back): one notification per person. On a comment edit only the new name was notified. On edits of a PR body and a line comment reply only the new name |
| M3 | A person who cannot read the repository is not notified, the response does not reveal their access, and they do not show in the suggestion list; mentioning oneself produces no notification | e2e: no notification to an outsider or a suspended user, the request is still `201`. The author mentioned themselves, no notification. Suggestions: only people with a role, not the asker, no ADMIN; outsider `404`, no session `401`, a 65-character query `400`. Smoke test: DEVELOPER requested suggestions on a repository they cannot read, `404` |
| M4 | More than 50 distinct people is `422 too_many_mentions`; the text is not saved, the UI shows a message | e2e: 51 names in an issue and a comment `422`, issue and comment counts unchanged; exactly 50 names and the same name written 200 times were accepted. Web: Turkish message for `too_many_mentions` (`lib/api.ts`) |
| M5 | A mentioned person receives the following comment, close and merge notifications | e2e: the mentioned person got "commented" on the next comment, only "mentioned" on a comment that names them, and "closed" on close (issue and PR). The merge notification uses the same participant list; no separate merge was done in e2e |
| M6 | Only existing users become `/<name>` links in the text; usernames and text cannot inject HTML/JS (XSS test) | e2e: `mentions` in the response contains only existing users, no made-up name. Web: a name not in the list stays text; a name inside code and links does not become a link; names containing `javascript:` and `<img onerror>` produce no link or element even if put in the list. Smoke test: `<img onerror>` in the comment is text, `window.__xss19` undefined |
| M7 | Typing `@` opens the list below the cursor, showing only people with a role in the repository; usable with the keyboard | Web: arrows (including wrap-around), Enter, Esc (form unaffected), mouse; controlled and uncontrolled fields; no request inside a word or an email address; an empty list does not open. Smoke test: `@` + the start of the name with real keyboard input; list inside the text box, below the cursor line; Enter inserted the name |
| M8 | Mention flow in the smoke test; 0 CSP violations | 45/45 in development, 46/46 on HTTPS staging; 0 CSP violations |

## 3. Smoke test steps

ADMIN writes a comment on the issue they opened in Phase 11; DEVELOPER is a project member of this repository.

1. `Bakar mısın @` ("Could you take a look @") and the first three letters of DEVELOPER's name were typed into the comment box with real keyboard input. The list opened below the cursor, inside the box.
2. The arrows moved to DEVELOPER, Enter inserted the name (`@name ` and a space), the list closed.
3. `` `@kod` `` and `<img onerror>` were added to the comment and it was submitted. The name became a `/<name>` link; `@kod` stayed as code; the HTML was not rendered.
4. DEVELOPER received a "mentioned you" email: issue link present, no comment text.
5. In DEVELOPER's session the notification list has "mentioned you" and it goes to the issue.
6. DEVELOPER requested suggestions on an ADMIN repository they cannot read: `404`.

Screenshots (light and dark theme) were checked: the list is right below the typed line; the link, code and comment look right.

## 4. Failed runs

**Full e2e:** the counts are from the third run.

1. **First run: 1 failure** (721 passed). The `email.e2e` test "a temporary refusal (4xx) is retried after a minute and then delivered".
   - **Cause:** the test tells the fake SMTP server "refuse the next mail with 451" and sends the queue. The queue held a 40-day-old PENDING row left by `scheduler.e2e`: that file creates this row to test the cleanup job, does not take the queue lock and does not delete the row. The sender picked this row first and the 451 refusal hit it; the test's own mail was sent. A race left over from Phase 12; unrelated to Phase 19 code.
   - **Fix:** the rows in `scheduler.e2e` now have a send time in the future (the cleanup job looks at `created_at`, the check did not change) and are deleted at the end of the test. The leftover row in the test DB was deleted. The two files passed 18/18 together.
2. **Second run: 1 failure** (721 passed). The `alerts` test "a write freeze older than 30 minutes opens an alert".
   - **Cause:** the test database growth recorded as an open issue in Phase 18. An alert queues an email to every active ADMIN; 1,247 active ADMINs had piled up in the test DB (1,048 in Phase 18). This time the 5 s database transaction limit was exceeded.
   - **Done:** the test database (`tayyar_test`, test data only) was dropped; the e2e setup recreated it as in ADR-054 and applied the migrations. No code or test changed.
   - **The root cause is still open:** the database will grow again. The proposed permanent fix (resetting the test DB at the start of every full run) needs an additional decision to ADR-054; left for the product owner's approval ([PROJECT_STATUS](../PROJECT_STATUS.md) "Open issues").
3. **Third run: 722/722**, 2 skipped.

**Development smoke test:**

1. **First run:** stopped after 11 steps, at the position check of the suggestion list. The check also required the list to have no `style` attribute. But a position set via CSSOM (`style.setProperty`) shows up as a `style` attribute in the DOM; CSP does not block it and the project rule allows it. The bug was in the script; the check now only measures the position, and CSP violations are counted at the end of the run anyway.
2. **Second run:** 45/45, CSP 0, 0 unexpected console errors.

The Phase 19 migration was applied to the smoke database (`tayyar_smoke`); then the development stack was returned to its normal state.

**HTTPS staging:** during deployment the `migrate` service applied the migration. In the first run 46/46, 0 CSP violations, 0 unexpected console errors.

## 5. Known limitations and findings

- **Pre-existing finding (not fixed):** the recipients of the PR comment notification (author, reviewers, earlier commenters) are not filtered by read permission for email. Someone whose access was later removed can receive a comment email; the email has the title, not the text. The in-app list already checks access when reading. Mention notifications are filtered. Recommended as a separate job.
- **No team mentions.** `@project` or `@team` is not a group notification; usernames only.
- **Deleted text.** When a comment is deleted, its mention rows remain (the notification has already gone); `mentions` in the response is empty.
- **The display name is not the link.** The link text is as written (`@Ayse-K`), the URL is the lowercase username.
- **The suggestion list has 8 people.** For more, type more of the name.
- **Commit messages and release notes** are not mention sources.
