import { IssueDetailSchema, NotificationListSchema, PullRequestDetailSchema, RepositorySchema, UserPreferencesSchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { CiTriggerService } from '../src/modules/ci-trigger/ci-trigger.service.js';
import { EmailSenderJobs } from '../src/modules/email/email-sender.jobs.js';
import { NotificationWriter } from '../src/modules/notifications/notification-writer.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { lockOutbox, OUTBOX_LOCK_WAIT_MS } from './helpers/outbox-lock.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';
import { mailHeader, mailText, TestSmtpServer } from './helpers/smtp-server.js';

const SECRET_COMMENT = 'GİZLİ-YORUM-METNİ parola=hunter2';

/** ADR-048 §6: e-mail copies of notifications, per-user preference, no content. */
describe('Notification e-mails and preferences (e2e)', () => {
  let smtp: TestSmtpServer;
  let t: TestApp;
  let off: TestApp;
  let sender: EmailSenderJobs;
  /**
   * Sends until the outbox is empty: it is shared with the other e2e files
   * running at the same time, whose older rows would otherwise take this
   * pass's 20 places.
   */
  const drain = async () => {
    for (let i = 0; i < 100; i++) {
      const r = await sender.sendNow();
      if (r.sent + r.retrying + r.failed === 0) return;
    }
  };
  let owner: User;
  let author: User;
  let reviewer: User;
  let quiet: User;
  let ns: string;
  let gitDir: string;
  const s: Record<string, ReturnType<typeof as>> = {};

  const pulls = `/api/v1/repos/:ns/mail/pulls`;
  const path = () => pulls.replace(':ns', ns);

  // Shares the e-mail outbox with other files: one at a time.
  let unlock = (): void => undefined;

  beforeAll(async () => {
    unlock = await lockOutbox();
    smtp = await new TestSmtpServer().start();
    t = await createTestApp({ SMTP_HOST: '127.0.0.1', SMTP_PORT: smtp.port, SMTP_SECURITY: 'none', MAIL_FROM: 'git@example.invalid', SCHEDULER_ENABLED: false });
    off = await createTestApp({ SMTP_HOST: undefined, MAIL_FROM: undefined, SCHEDULER_ENABLED: false });
    sender = t.app.get(EmailSenderJobs);
    [owner, author, reviewer, quiet] = await Promise.all([createUser(t), createUser(t), createUser(t), createUser(t)]);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    for (const [k, u] of [['owner', owner], ['author', author], ['reviewer', reviewer], ['quiet', quiet]] as const) s[k] = as(t, await activeSession(t, u));
    const repo = RepositorySchema.parse((await s.owner!.post(`/api/v1/repos/${ns}`, { slug: 'mail', initReadme: true }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    for (const u of [author, reviewer, quiet]) await s.owner!.post(`/api/v1/repos/${ns}/mail/collaborators`, { username: u.username, role: 'DEVELOPER' }).expect(201);
  }, OUTBOX_LOCK_WAIT_MS);

  afterAll(async () => {
    await t.close();
    await off.close();
    await smtp.stop();
    unlock();
  });

  const openPr = async (source: string, title: string) => {
    commitFiles(gitDir, [{ path: `${source}.txt`, content: `${source}\n` }], { branch: source, parent: gitSync(gitDir, ['rev-parse', 'refs/heads/main']), message: source });
    return PullRequestDetailSchema.parse((await s.author!.post(path(), { title, source, target: 'main' }).expect(201)).body);
  };
  const mailsTo = (u: User) => smtp.received.filter((m) => m.to.includes(u.email));

  it('preferences: on by default, can be turned off; the server says whether e-mail exists', async () => {
    expect(UserPreferencesSchema.parse((await s.quiet!.get('/api/v1/user/preferences').expect(200)).body)).toEqual({ emailNotifications: true, emailMentions: true, emailAvailable: true, locale: null });
    // ADR-070 §7: the mention setting on its own, the general one untouched
    expect((await s.quiet!.patch('/api/v1/user/preferences', { emailMentions: false }).expect(200)).body).toEqual({ emailNotifications: true, emailMentions: false, emailAvailable: true, locale: null });
    expect((await s.quiet!.patch('/api/v1/user/preferences', { emailNotifications: false, emailMentions: true }).expect(200)).body).toEqual({ emailNotifications: false, emailMentions: true, emailAvailable: true, locale: null });
    await s.quiet!.patch('/api/v1/user/preferences', {}).expect(400);
    await s.quiet!.patch('/api/v1/user/preferences', { emailNotifications: 'no' }).expect(400);
    await s.quiet!.patch('/api/v1/user/preferences', { emailNotifications: false, email: 'x@y.z' }).expect(400);
    const offUser = await createUser(off);
    const offSession = as(off, await activeSession(off, offUser));
    expect((await offSession.get('/api/v1/user/preferences').expect(200)).body).toEqual({ emailNotifications: true, emailMentions: true, emailAvailable: false, locale: null });
  });

  it('a review request e-mails the reviewers who keep e-mail on, never the actor', async () => {
    const pr = await openPr('mail-a', 'Ödeme ekranı <b>düzeltmesi</b>');
    await s.author!.put(`${path()}/${pr.number}/reviewers`, { usernames: [reviewer.username, quiet.username] }).expect(200);
    expect(await t.prisma.notification.count({ where: { userId: quiet.id, pullRequest: { number: pr.number, repository: { slug: 'mail' } } } })).toBe(1); // in-app still there
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: quiet.id } })).toBe(0);
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: author.id } })).toBe(0);

    await drain();
    const [mail] = mailsTo(reviewer);
    expect(mailHeader(mail!.data, 'Content-Type')).toMatch(/^text\/plain/);
    const text = mailText(mail!.data);
    expect(text).toContain(`${author.username} sizden bir pull request'i incelemenizi istedi.`);
    expect(text).toContain(`Pull request: #${pr.number} Ödeme ekranı <b>düzeltmesi</b>`);
    expect(text).toContain(`Görüntülemek için: http://127.0.0.1:3000/${ns}/mail/pull/${pr.number}`);
    expect(text).toContain('Ayarlar → Bildirimler');
    expect(mailsTo(quiet)).toHaveLength(0);
  });

  it('a comment notifies by e-mail without the comment text', async () => {
    const pr = await openPr('mail-b', 'Yorum testi');
    await s.reviewer!.post(`${path()}/${pr.number}/comments`, { body: SECRET_COMMENT }).expect(201);
    await drain();
    const text = mailText(mailsTo(author).at(-1)!.data);
    expect(text).toContain(`${reviewer.username} bir pull request'e yorum yaptı.`);
    expect(text).not.toContain('GİZLİ');
    expect(text).not.toContain('hunter2');
    const row = await t.prisma.emailOutbox.findFirstOrThrow({ where: { recipientId: author.id, template: 'notification' }, orderBy: { createdAt: 'desc' } });
    expect(row).toMatchObject({ status: 'SENT', payload: null });
  });

  it('issues: assignment and comments e-mail the people who keep e-mail on, link to the issue, carry no text (ADR-058 §8, K6)', async () => {
    const issues = `/api/v1/repos/${ns}/mail/issues`;
    const { number } = IssueDetailSchema.parse((await s.author!.post(issues, { title: 'E-posta issue', body: SECRET_COMMENT }).expect(201)).body);
    // quiet turned e-mail off in the first test: notified in the app only.
    await s.owner!.put(`${issues}/${number}/assignees`, { usernames: [reviewer.username, quiet.username] }).expect(200);
    await s.reviewer!.post(`${issues}/${number}/comments`, { body: SECRET_COMMENT }).expect(201);
    await drain();
    const assigned = mailText(mailsTo(reviewer).at(-1)!.data);
    expect(assigned).toContain(`${owner.username} size bir issue atadı.`);
    expect(assigned).toContain(`Issue: #${number} E-posta issue`);
    expect(assigned).toContain(`/${ns}/mail/issues/${number}\n`);
    const commented = mailText(mailsTo(author).at(-1)!.data);
    expect(commented).toContain(`${reviewer.username} bir issue'ya yorum yaptı.`);
    for (const text of [assigned, commented]) {
      expect(text).not.toContain('GİZLİ');
      expect(text).not.toContain('hunter2');
    }
    expect(await t.prisma.notification.count({ where: { userId: quiet.id, type: { in: ['issue.assigned', 'issue.commented'] } } })).toBe(2);
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: quiet.id } })).toBe(0);
    // The actor hears nothing about their own comment.
    expect(await t.prisma.notification.count({ where: { userId: reviewer.id, type: 'issue.commented' } })).toBe(0);
  });

  it('a failed CI run notifies the pusher and the pull request author; e-mail follows the preference and links the run (ADR-060 §13)', async () => {
    const broken = 'jobs:\n  build:\n    image: node:22\n    steps: [npm test]\n    needs: lint\n';
    const main = gitSync(gitDir, ['rev-parse', 'refs/heads/main']);
    commitFiles(gitDir, [{ path: '.tayyar/ci.yml', content: broken }], { branch: 'mail-ci', parent: main, message: 'CI ekle' });
    const pr = PullRequestDetailSchema.parse((await s.author!.post(path(), { title: 'CI', source: 'mail-ci', target: 'main' }).expect(201)).body);
    // quiet (e-mail off) pushes to the pull request; RefUpdates would start a run as quiet
    const head = commitFiles(gitDir, [{ path: '.tayyar/ci.yml', content: broken }, { path: 'b.txt', content: 'b\n' }], { branch: 'mail-ci', parent: pr.headOid, message: 'İkinci deneme' });
    const row = await t.prisma.pullRequest.update({ where: { id: (await t.prisma.pullRequest.findFirstOrThrow({ where: { number: pr.number, repository: { slug: 'mail', namespace: { path: ns } } } })).id }, data: { headSha: head } });
    const second = await t.prisma.$transaction((tx) =>
      t.app.get(CiTriggerService).pullRequest(tx, { repositoryId: row.repositoryId, fullName: `${ns}/mail`, gitDir }, row, quiet.id),
    );

    const failed = (u: User) => t.prisma.notification.findMany({ where: { userId: u.id, type: 'ci.run_failed' }, include: { ciRun: true }, orderBy: { createdAt: 'asc' } });
    expect((await failed(author)).map((n) => n.ciRun!.number)).toEqual([second! - 1, second]);
    expect((await failed(quiet)).map((n) => n.ciRun!.number)).toEqual([second]);
    expect(await failed(owner)).toEqual([]);
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: quiet.id } })).toBe(0);

    const list = NotificationListSchema.parse((await s.author!.get('/api/v1/notifications').expect(200)).body);
    expect(list.items.find((n) => n.type === 'ci.run_failed')).toMatchObject({ repository: `${ns}/mail`, subject: { kind: 'ci_run', number: second, title: 'İkinci deneme' } });

    await drain();
    const text = mailsTo(author).map((m) => mailText(m.data)).find((x) => x.includes(`/ci/runs/${second}\n`))!;
    expect(text).toContain('mail-ci dalındaki CI çalıştırması başarısız oldu.');
    expect(text).toContain('Commit: İkinci deneme');
    expect(text).toContain(`Görüntülemek için: http://127.0.0.1:3000/${ns}/mail/ci/runs/${second}\n`);
    expect(mailsTo(quiet)).toHaveLength(0);
  });

  it('people who lost access hear nothing: no in-app notification, no e-mail, not even the title', async () => {
    const former = await createUser(t);
    s.former = as(t, await activeSession(t, former));
    await s.owner!.post(`/api/v1/repos/${ns}/mail/collaborators`, { username: former.username, role: 'DEVELOPER' }).expect(201);
    const pr = await openPr('mail-gone', 'GİZLİ-BAŞLIK erişim testi');
    // former is a reviewer and an earlier commenter, so a participant on two counts
    await s.author!.put(`${path()}/${pr.number}/reviewers`, { usernames: [former.username, reviewer.username] }).expect(200);
    await s.former!.post(`${path()}/${pr.number}/comments`, { body: 'ilk yorum' }).expect(201);
    expect(await t.prisma.notification.count({ where: { userId: former.id } })).toBe(1); // the review request, while a collaborator

    await s.owner!.delete(`/api/v1/repos/${ns}/mail/collaborators/${former.id}`).expect(204);
    const authorBefore = await t.prisma.notification.count({ where: { userId: author.id } });
    await s.reviewer!.post(`${path()}/${pr.number}/comments`, { body: 'sonraki yorum' }).expect(201);
    expect(await t.prisma.notification.count({ where: { userId: author.id } })).toBe(authorBefore + 1); // others still hear
    expect(await t.prisma.notification.count({ where: { userId: former.id } })).toBe(1); // nothing new for former

    // a failed CI run the former collaborator had pushed
    // (the CI test above left runs in this repository)
    const run = await t.prisma.ciRun.findFirstOrThrow({ where: { repository: { slug: 'mail', namespace: { path: ns } } }, select: { id: true, number: true, repositoryId: true } });
    const ciFailed = (recipients: string[]) =>
      t.prisma.$transaction((tx) =>
        t.app.get(NotificationWriter).ciRunFailed(tx, { repository: { id: run.repositoryId, label: `${ns}/mail` }, run: { id: run.id, number: run.number, branch: 'mail-gone', title: 'GİZLİ-BAŞLIK' }, recipients }),
      );
    expect(await ciFailed([former.id])).toBe(0);
    expect(await ciFailed([former.id, author.id])).toBe(1);

    expect(await t.prisma.notification.count({ where: { userId: former.id } })).toBe(1);
    await drain();
    // the review request only, sent while former was a collaborator
    expect(await t.prisma.emailOutbox.count({ where: { recipientId: former.id } })).toBe(1);
    expect(mailsTo(former)).toHaveLength(1);
    expect(mailText(mailsTo(former)[0]!.data)).toContain('incelemenizi istedi');
  });

  it('a deleted repository notifies nobody, not even its former readers', async () => {
    const repo = RepositorySchema.parse((await s.owner!.post(`/api/v1/repos/${ns}`, { slug: 'silinen', initReadme: true }).expect(201)).body);
    await s.owner!.post(`/api/v1/repos/${ns}/silinen/collaborators`, { username: author.username, role: 'DEVELOPER' }).expect(201);
    const dir = t.app.get(RepoStorage).pathFor(repo.id);
    commitFiles(dir, [{ path: 'x.txt', content: 'x\n' }], { branch: 'x', parent: gitSync(dir, ['rev-parse', 'refs/heads/main']), message: 'x' });
    const pr = PullRequestDetailSchema.parse((await s.owner!.post(`/api/v1/repos/${ns}/silinen/pulls`, { title: 'Silinecek', source: 'x', target: 'main' }).expect(201)).body);
    const row = await t.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repo.id, number: pr.number } });
    const notify = () =>
      t.prisma.$transaction((tx) =>
        t.app.get(NotificationWriter).pullRequest(tx, { type: 'pull_request.commented', repository: { id: repo.id, label: `${ns}/silinen` }, pullRequest: { id: row.id, number: pr.number, title: 'Silinecek' }, actor: { id: owner.id, username: owner.username }, recipients: [author.id] }),
      );
    expect(await notify()).toBe(1);
    await s.owner!.delete(`/api/v1/repos/${ns}/silinen`).send({}).expect(204);
    expect(await notify()).toBe(0);
  });

  it('with e-mail off notifications stay in the app only', async () => {
    const offOwner = await createUser(off);
    const offReviewer = await createUser(off);
    await off.prisma.namespace.create({ data: { path: offOwner.username, kind: 'USER', userId: offOwner.id } });
    const o = as(off, await activeSession(off, offOwner));
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${offOwner.username}`, { slug: 'r', initReadme: true }).expect(201)).body);
    await o.post(`/api/v1/repos/${offOwner.username}/r/collaborators`, { username: offReviewer.username, role: 'DEVELOPER' }).expect(201);
    const dir = off.app.get(RepoStorage).pathFor(repo.id);
    commitFiles(dir, [{ path: 'x.txt', content: 'x\n' }], { branch: 'x', parent: gitSync(dir, ['rev-parse', 'refs/heads/main']), message: 'x' });
    const pr = PullRequestDetailSchema.parse((await o.post(`/api/v1/repos/${offOwner.username}/r/pulls`, { title: 'x', source: 'x', target: 'main' }).expect(201)).body);
    await o.put(`/api/v1/repos/${offOwner.username}/r/pulls/${pr.number}/reviewers`, { usernames: [offReviewer.username] }).expect(200);
    expect(await off.prisma.notification.count({ where: { userId: offReviewer.id } })).toBe(1);
    expect(await off.prisma.emailOutbox.count({ where: { recipientId: { in: [offReviewer.id, offOwner.id] } } })).toBe(0);
  });
});
