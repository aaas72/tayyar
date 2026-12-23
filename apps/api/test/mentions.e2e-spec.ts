import { IssueDetailSchema, MENTION_LIMIT, MentionableListSchema, PullRequestDetailSchema, RepositorySchema, WebCommitResponseSchema, type NotificationType } from '@tayyar/shared';
import request from 'supertest';
import type { PrismaClient, User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { migratorClient } from './helpers/db.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';

type Session = ReturnType<typeof as>;

const XSS = '<img src=x onerror="alert(1)">';

/**
 * Mentions (PHASE_19 plan P19-03, P19-04; ADR-070; criteria M1–M5): texts
 * written over HTTP by people with different access, notifications and
 * e-mails read from the database.
 */
describe('mentions (e2e)', { timeout: 60_000 }, () => {
  let t: TestApp;
  let migrator: PrismaClient;
  let unlock = (): void => undefined;
  let repo: string;
  let repositoryId: string;
  let owner: User;
  let dev: User;
  let rep: User;
  let quiet: User;
  let outsider: User;
  let admin: User;
  let suspended: User;
  let o: Session;
  let d: Session;
  let x: Session;
  let head: string | null = null;

  /** Notification types `user` got about the given issue or pull request, oldest first. */
  const told = async (user: User, where: { issueId?: string; pullRequestId?: string }): Promise<NotificationType[]> =>
    (await t.prisma.notification.findMany({ where: { userId: user.id, ...where }, orderBy: { createdAt: 'asc' } })).map((n) => n.type as NotificationType);
  // this run's repository: every run makes one named "bahsetme" in the shared database
  const issueId = async (number: number) => (await t.prisma.issue.findUniqueOrThrow({ where: { repositoryId_number: { repositoryId, number } } })).id;
  const prId = async (number: number) => (await t.prisma.pullRequest.findUniqueOrThrow({ where: { repositoryId_number: { repositoryId, number } } })).id;
  /** A direct web commit on `branch` (whose head is `base`). */
  const commit = async (s: Session, branch: string, base: string | null, path: string, content: string) => {
    const res = await s.post(`/api/v1/repos/${repo}/commits`, { branch, baseOid: base, message: `${path} eklendi`, changes: [{ op: 'put', path, encoding: 'utf8', content }], target: { kind: 'direct' } });
    if (res.status !== 201) throw new Error(`commit ${res.status}: ${JSON.stringify(res.body)}`);
    return WebCommitResponseSchema.parse(res.body).commit;
  };

  beforeAll(async () => {
    // e-mail copies are read from the shared outbox: one file at a time
    unlock = await lockOutbox();
    t = await createTestApp({ SCHEDULER_ENABLED: false, SMTP_HOST: 'mail.example.invalid', SMTP_PORT: 2525, SMTP_SECURITY: 'starttls', MAIL_FROM: 'git@example.invalid' });
    migrator = migratorClient();
    owner = await createUser(t);
    [dev, rep, quiet, outsider, suspended] = await Promise.all([createUser(t), createUser(t), createUser(t), createUser(t), createUser(t)]);
    admin = await createUser(t, { role: 'ADMIN' });
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    d = as(t, await activeSession(t, dev));
    x = as(t, await activeSession(t, outsider));
    const created = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'bahsetme' }).expect(201)).body);
    repo = `${owner.username}/${created.slug}`;
    repositoryId = created.id;
    for (const [u, role] of [[dev, 'DEVELOPER'], [rep, 'REPORTER'], [quiet, 'REPORTER'], [suspended, 'REPORTER']] as const) {
      await o.post(`/api/v1/repos/${repo}/collaborators`, { username: u.username, role }).expect(201);
    }
    await t.prisma.user.update({ where: { id: suspended.id }, data: { status: 'SUSPENDED' } });
    // quiet keeps e-mail on in general but not for mentions
    await as(t, await activeSession(t, quiet)).patch('/api/v1/user/preferences', { emailMentions: false }).expect(200);
    head = await commit(o, 'main', null, 'README.md', '# Bahsetme\n');
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    const ids = [owner, dev, rep, quiet, outsider, admin, suspended].filter(Boolean).map((u) => u.id);
    await migrator.emailOutbox.deleteMany({ where: { recipientId: { in: ids } } });
    await migrator.$disconnect();
    await t.close();
    unlock();
  });

  it('an issue body tells readers named in prose; not the author, strangers, the suspended, code or e-mail addresses (M1, M3)', async () => {
    const body = [
      `@${dev.username.toUpperCase()} ve @${outsider.username} bakar mı? @${owner.username} @${suspended.username} @${admin.username} @yokboyle${Date.now()}`,
      `iletişim: ${rep.username}@firma.com, kod: \`@${rep.username}\``,
      '```',
      `@${quiet.username}`,
      '```',
    ].join('\n');
    const issue = IssueDetailSchema.parse((await o.post(`/api/v1/repos/${repo}/issues`, { title: `Bahsetme ${XSS}`, body }).expect(201)).body);
    const id = await issueId(issue.number);
    expect(await told(dev, { issueId: id })).toEqual(['issue.mentioned']);
    // ADMIN reads every repository: named by hand, told
    expect(await told(admin, { issueId: id })).toEqual(['issue.mentioned']);
    for (const u of [outsider, owner, suspended, rep, quiet]) expect(await told(u, { issueId: id })).toEqual([]);
    // the answer lists existing users only, whatever their access: links, not a statement about access
    expect(issue.mentions.sort()).toEqual([dev.username, outsider.username, owner.username, suspended.username, admin.username].sort());
    // the stranger's name in the text gives nothing away: same answer, no error
    const payload = (await t.prisma.notification.findFirstOrThrow({ where: { userId: dev.id, issueId: id } })).payload as Record<string, unknown>;
    expect(payload).toEqual({ repository: repo, number: issue.number, title: `Bahsetme ${XSS}`, actor: owner.username });
    // e-mail copy: title and link data only, never the text
    const mail = await migrator.emailOutbox.findFirstOrThrow({ where: { recipientId: dev.id, template: 'notification' }, orderBy: { createdAt: 'desc' } });
    expect(JSON.stringify(mail.payload)).not.toContain('bakar mı');
    expect((mail.payload as { type: string }).type).toBe('issue.mentioned');
  });

  it('editing tells only names new to the text; a removed and re-added name is not told twice (M2)', async () => {
    const issue = IssueDetailSchema.parse((await o.post(`/api/v1/repos/${repo}/issues`, { title: 'Düzenleme', body: `@${dev.username}` }).expect(201)).body);
    const id = await issueId(issue.number);
    await o.patch(`/api/v1/repos/${repo}/issues/${issue.number}`, { body: `@${dev.username} @${rep.username}` }).expect(200);
    await o.patch(`/api/v1/repos/${repo}/issues/${issue.number}`, { body: 'kimse' }).expect(200);
    const back = IssueDetailSchema.parse((await o.patch(`/api/v1/repos/${repo}/issues/${issue.number}`, { body: `@${dev.username} @${rep.username} tekrar` }).expect(200)).body);
    expect(back.mentions).toEqual([dev.username, rep.username]);
    expect(await told(dev, { issueId: id })).toEqual(['issue.mentioned']);
    expect(await told(rep, { issueId: id })).toEqual(['issue.mentioned']);

    // a comment and its edit, the same rule
    const c = (await d.post(`/api/v1/repos/${repo}/issues/${issue.number}/comments`, { body: `@${quiet.username} sence?` }).expect(201)).body as { id: string; mentions: string[] };
    expect(c.mentions).toEqual([quiet.username]);
    await d.patch(`/api/v1/repos/${repo}/issues/${issue.number}/comments/${c.id}`, { body: `@${quiet.username} ve @${owner.username} sence?` }).expect(200);
    await d.patch(`/api/v1/repos/${repo}/issues/${issue.number}/comments/${c.id}`, { body: `@${quiet.username} ve @${owner.username} sence? (düzeltme)` }).expect(200);
    expect(await told(quiet, { issueId: id })).toEqual(['issue.mentioned']);
    // the owner wrote the issue: "commented" for the comment, "mentioned" for the edit that named them
    expect(await told(owner, { issueId: id })).toEqual(['issue.commented', 'issue.mentioned']);
  });

  it('mentioned people follow the thread; "mentioned" replaces "commented" for the comment that names them (M5)', async () => {
    const issue = IssueDetailSchema.parse((await o.post(`/api/v1/repos/${repo}/issues`, { title: 'Takip', body: `@${rep.username} haberin olsun` }).expect(201)).body);
    const id = await issueId(issue.number);
    await o.post(`/api/v1/repos/${repo}/issues/${issue.number}/comments`, { body: 'güncelleme' }).expect(201);
    await o.post(`/api/v1/repos/${repo}/issues/${issue.number}/comments`, { body: `@${rep.username} bu sefer sana` }).expect(201);
    await o.post(`/api/v1/repos/${repo}/issues/${issue.number}/close`, {}).expect(200);
    expect(await told(rep, { issueId: id })).toEqual(['issue.mentioned', 'issue.commented', 'issue.mentioned', 'issue.closed']);
  });

  it('more than 50 different people is refused and nothing is saved; 50 is fine (M4)', async () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `@kisi-${i}-x`).join(' ');
    const before = await t.prisma.issue.count({ where: { repositoryId } });
    const refused = await o.post(`/api/v1/repos/${repo}/issues`, { title: 'Çok', body: names(MENTION_LIMIT + 1) }).expect(422);
    expect(refused.body).toMatchObject({ message: 'too_many_mentions', limit: MENTION_LIMIT });
    expect(await t.prisma.issue.count({ where: { repositoryId } })).toBe(before);
    // the same name many times is one person
    await o.post(`/api/v1/repos/${repo}/issues`, { title: 'Tekrar', body: `@${dev.username} `.repeat(200) }).expect(201);
    const ok = IssueDetailSchema.parse((await o.post(`/api/v1/repos/${repo}/issues`, { title: 'Elli', body: names(MENTION_LIMIT) }).expect(201)).body);
    const c = await o.post(`/api/v1/repos/${repo}/issues/${ok.number}/comments`, { body: names(MENTION_LIMIT + 1) }).expect(422);
    expect(c.body.message).toBe('too_many_mentions');
    expect(await t.prisma.issueComment.count({ where: { issue: { number: ok.number, repositoryId } } })).toBe(0);
  });

  it('pull requests: body, comment, review, line comment, reply and edit; e-mail follows the mention setting (M1, M2, M5)', async () => {
    // a branch and a commit on it; the pull request is opened here, with its body
    await o.post(`/api/v1/repos/${repo}/branches`, { name: 'ozellik', from: 'main' }).expect(201);
    const source = await commit(o, 'ozellik', head, 'ozellik.txt', 'bir\niki\n');
    const created = await o.post(`/api/v1/repos/${repo}/pulls`, { title: 'Özellik', body: `@${dev.username} inceler misin?`, source: 'ozellik', target: 'main' });
    if (created.status !== 201) throw new Error(`pull ${created.status}: ${JSON.stringify(created.body)}`);
    const pr = PullRequestDetailSchema.parse(created.body);
    expect(pr.mentions).toEqual([dev.username]);
    const id = await prId(pr.number);
    expect(await told(dev, { pullRequestId: id })).toEqual(['pull_request.mentioned']);

    await o.post(`/api/v1/repos/${repo}/pulls/${pr.number}/comments`, { body: `@${rep.username} sen de bak` }).expect(201);
    expect(await told(rep, { pullRequestId: id })).toEqual(['pull_request.mentioned']);

    // a review by dev names quiet in the body and owner... no: the owner wrote the pull request, and is told about the review
    const review = await d
      .post(`/api/v1/repos/${repo}/pulls/${pr.number}/reviews`, {
        action: 'comment',
        body: `@${quiet.username} buna bak`,
        expectedHeadOid: source,
        comments: [{ path: 'ozellik.txt', side: 'new', line: 2, body: `@${admin.username} bu satır` }],
      })
      .expect(201);
    expect(review.body.mentions).toEqual([quiet.username]);
    expect(await told(quiet, { pullRequestId: id })).toEqual(['pull_request.mentioned']);
    expect(await told(admin, { pullRequestId: id })).toEqual(['pull_request.mentioned']);
    expect(await told(owner, { pullRequestId: id })).toContain('pull_request.reviewed');

    // reply and edit in the thread
    const { threads } = (await o.get(`/api/v1/repos/${repo}/pulls/${pr.number}/threads`).expect(200)).body as { threads: Array<{ id: string; comments: Array<{ id: string; mentions: string[] }> }> };
    expect(threads[0]!.comments[0]!.mentions).toEqual([admin.username]);
    const replyRes = await o.post(`/api/v1/repos/${repo}/pulls/${pr.number}/threads/${threads[0]!.id}/replies`, { body: `@${outsider.username} @${rep.username}` });
    if (replyRes.status !== 201) throw new Error(`reply ${replyRes.status}: ${JSON.stringify(replyRes.body)}`);
    const replied = replyRes.body as { comments: Array<{ id: string }> };
    expect(await told(outsider, { pullRequestId: id })).toEqual([]);
    const replyId = replied.comments.at(-1)!.id;
    await o.patch(`/api/v1/repos/${repo}/pulls/${pr.number}/review-comments/${replyId}`, { body: `@${outsider.username} @${rep.username} @${dev.username}` }).expect(200);
    // rep: the comment above, then the reply; dev: the body, then the edited reply (a new name in that text)
    expect((await told(rep, { pullRequestId: id })).filter((n) => n === 'pull_request.mentioned')).toHaveLength(2);
    expect((await told(dev, { pullRequestId: id })).filter((n) => n === 'pull_request.mentioned')).toHaveLength(2);

    // PR body edit: the new name only
    await o.patch(`/api/v1/repos/${repo}/pulls/${pr.number}`, { body: `@${dev.username} inceler misin? @${quiet.username}` }).expect(200);
    expect((await told(quiet, { pullRequestId: id })).filter((n) => n === 'pull_request.mentioned')).toHaveLength(2);

    // e-mail: dev keeps both settings on, quiet turned mentions off; the bell got both
    const mails = async (u: User) => (await migrator.emailOutbox.findMany({ where: { recipientId: u.id, template: 'notification' } })).map((m) => (m.payload as { type: string }).type);
    expect(await mails(dev)).toContain('pull_request.mentioned');
    expect(await mails(quiet)).not.toContain('pull_request.mentioned');
    expect(await mails(quiet)).not.toContain('issue.mentioned');
    // closing tells the mentioned (participants)
    await o.post(`/api/v1/repos/${repo}/pulls/${pr.number}/close`, {}).expect(200);
    expect(await told(rep, { pullRequestId: id })).toContain('pull_request.closed');
  });

  it('suggestions: people with a role here, by name start, never the asker, ADMIN or strangers; 404 for strangers (M3)', async () => {
    const list = async (s: Session, q = '') => MentionableListSchema.parse((await s.get(`/api/v1/repos/${repo}/mentionable?q=${encodeURIComponent(q)}`).expect(200)).body).map((m) => m.username);
    const all = await list(o);
    expect(all).toEqual([dev.username, quiet.username, rep.username].sort());
    expect(all).not.toContain(owner.username);
    expect(await list(d)).toContain(owner.username);
    expect(await list(o, dev.username.slice(0, 4))).toEqual([dev.username]);
    // display name, any word, Turkish lower case: createUser names everyone "Test <suffix>"
    expect((await list(o, 'TEST')).length).toBe(3);
    expect(await list(o, 'zzz')).toEqual([]);
    await x.get(`/api/v1/repos/${repo}/mentionable?q=`).expect(404);
    await request(t.http).get(`/api/v1/repos/${repo}/mentionable?q=`).expect(401);
    await o.get(`/api/v1/repos/${repo}/mentionable?q=${'a'.repeat(65)}`).expect(400);
  });
});
