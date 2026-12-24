# Phase 19: Mentions Implementation Plan

> **Status:** Approved (2026-12-13: "approved, start"), implemented and approved ([test report](PHASE_19_TEST_REPORT.md)) · **Date:** 2026-12-13 · **Approval:** Phase 18 approval and "move on to #5"; position of the suggestion list ("below the cursor"), scope of the setting ("email only") and following ("yes, they become a participant") 2026-12-13

Source: GitHub issue #5, [ADR-070](../decisions/ARCHITECTURE_DECISION_RECORDS.md#adr-070).

Writing `@user` in issues, PRs and comments sends that person a notification, a profile link shows in the text, and a suggestion list opens while typing.

## 1. Decisions

| # | Decision | ADR-070 |
|---|---|---|
| 1 | Six texts: issue and PR description, issue and PR comment, review text, line comment | §1 |
| 2 | A single parser in `@tayyar/shared`: username rule; email addresses and text inside code/links do not count | §2 |
| 3 | `mentions` table: a person once per source; not deleted on edit, only newly added people are notified | §3 |
| 4 | Notification only to active people who can read the repository and are not the author; silently nothing for someone who cannot read | §4 |
| 5 | At most 50 distinct people; more is `422 too_many_mentions` | §5 |
| 6 | A mentioned person becomes a participant | §6 |
| 7 | The bell always; the new setting only controls email | §7 |
| 8 | `mentions` in read responses; the UI links only these | §8 |
| 9 | Suggestion endpoint: people with a role, at most 8, `404` for users who cannot see the repository | §9 |
| 10 | The list below the cursor; position via CSSOM, CSP does not change | §10 |

## 2. Database

Migration `phase19_mentions`:

- `mentions`:
  - Columns: `id`, `user_id`, `repository_id`, `issue_id` / `pull_request_id` (CHECK: exactly one), `issue_comment_id`, `pr_comment_id`, `review_id`, `review_comment_id` (at most one), `created_at`.
  - Every FK indexed, `ON DELETE CASCADE`.
  - Unique index on source and person.
- `issue.mentioned` and `pull_request.mentioned` are added to the `notifications.type` CHECK list.
- `users.email_mentions boolean NOT NULL DEFAULT true`.

`tayyar_app` grants are given according to the DATABASE_DESIGN rules.

## 3. Work items

| ID | Work | Test |
|---|---|---|
| P19-01 | ADR-070, plan; DATABASE_DESIGN, SECURITY (suggestion endpoint), roadmap, issue #5 | – |
| P19-02 | Shared: `extractMentions` (code block, inline code, link, email, case, 50 limit), new notification types, `mentionable` schema | unit |
| P19-03 | Migration, `MentionService`: find people in the text, record new ones, notify those who can read (in the same transaction); wired into the six write paths; added to participants; `email_mentions` | e2e: notification, mentioning oneself, only the new person on edit, re-adding, a person who cannot read (no notification, no error), 51 people `422`, next comment notification as a participant, email setting, `db:drift` |
| P19-04 | `mentions` in read responses (one query per page); suggestion endpoint `mentionable` | e2e: a non-existent name is not in the list; suggestions only for people with a role, no ADMIN/AUDITOR, `404` for users who cannot see the repository, at most 8 |
| P19-05 | UI: `@name` → `/<name>` link in Markdown (only those in `mentions`; not inside code and links); notification texts; email option in settings | component tests (XSS: `@<img…>` and HTML embedded in a link; code block; email address) |
| P19-06 | UI: suggestion list component (cursor position, arrow keys, Enter, Esc, `combobox`/`listbox` for screen readers), added to the six text fields; `too_many_mentions` message | component tests |
| P19-07 | Smoke test, test report, `PROJECT_STATUS` | smoke test, 0 CSP violations |

## 4. Exit criteria

| # | Criterion |
|---|---|
| M1 | Writing `@name` in any of the six texts sends that person a bell notification; email goes according to the setting. It does not count in a code block, inline code, a link or an email address |
| M2 | On edit only newly added people are notified; a person removed and added again does not get a second notification |
| M3 | A person who cannot read the repository is not notified, the response does not reveal their access, and they do not show in the suggestion list; mentioning oneself produces no notification |
| M4 | More than 50 distinct people is `422 too_many_mentions`; the text is not saved, the UI shows a message |
| M5 | A mentioned person receives the following comment, close and merge notifications |
| M6 | Only existing users become `/<name>` links in the text; usernames and text cannot inject HTML/JS (XSS test) |
| M7 | Typing `@` opens the list below the cursor, showing only people with a role in the repository; usable with the keyboard |
| M8 | Mention flow in the smoke test; 0 CSP violations |

## 5. Risks

- **Parser and Markdown disagreeing:** the server does not use remark. For edge cases (raw HTML, code in nested lists), unit tests with Markdown samples are written for the parser. Where they disagree, the UI does not render a link.
- **Cursor position:** the invisible mirror method can differ by pixels between browsers. The list still works if it shifts; desktop and narrow screens are checked in the smoke test.
- **Read cost:** every text is parsed; usernames are looked up with one query per page. Measured on long comment threads.
