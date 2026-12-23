import { IssueDetailSchema, IssueListSchema, IssueTimelineSchema, LabelListSchema, LabelSchema, RepositorySchema, UserIssueListSchema, type IssueDetail } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';

/**
 * Issues (PHASE_11 plan P11-04 to P11-06, P11-08, P11-09; ADR-058): roles,
 * the number shared with pull requests, edit/close/reopen, list filters,
 * comments and timeline, labels, assignees, notifications, audit and the
 * per-user write limit.
 */
describe('Issues (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let maintainer: User;
  let developer: User;
  let reporter: User;
  let reporter2: User;
  let outsider: User;
  let ns: string;
  let o: ReturnType<typeof as>;
  let m: ReturnType<typeof as>;
  let d: ReturnType<typeof as>;
  let r: ReturnType<typeof as>;
  let r2: ReturnType<typeof as>;
  let x: ReturnType<typeof as>;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const base = (repo = 'app') => `/api/v1/repos/${ns}/${repo}`;
  const issues = (repo = 'app') => `${base(repo)}/issues`;
  const open = async (who: ReturnType<typeof as>, body: object, repo = 'app') => IssueDetailSchema.parse((await who.post(issues(repo), body).expect(201)).body);
  const timeline = async (n: number, repo = 'app') => IssueTimelineSchema.parse((await o.get(`${issues(repo)}/${n}/timeline`).expect(200)).body).items;
  const notes = (user: User) => t.prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'asc' } });
  const audits = (action: string) => t.prisma.auditLog.findMany({ where: { action, repository: undefined, metadata: { path: ['repository'], equals: `${ns}/app` } }, orderBy: { id: 'asc' } });

  beforeAll(async () => {
    t = await createTestApp();
    [owner, maintainer, developer, reporter, reporter2, outsider] = await Promise.all(Array.from({ length: 6 }, () => createUser(t)));
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'app', initReadme: true }).expect(201)).body);
    for (const [u, role] of [
      [maintainer, 'MAINTAINER'],
      [developer, 'DEVELOPER'],
      [reporter, 'REPORTER'],
      [reporter2, 'REPORTER'],
    ] as const) {
      await o.post(`${base()}/collaborators`, { username: u.username, role }).expect(201);
    }
    [m, d, r, r2, x] = await Promise.all([maintainer, developer, reporter, reporter2, outsider].map(session));
    await o.post(`${base()}/labels`, { name: 'hata', color: '#D73A4A', description: 'Bir şey bozuk' }).expect(201);
    await o.post(`${base()}/labels`, { name: 'Acil', color: '#b60205' }).expect(201);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('roles (K1)', () => {
    it('a REPORTER opens an issue; the number comes from the shared counter; audit has no body', async () => {
      const issue = await open(r, { title: '  Giriş <b>bozuk</b> ', body: 'gizli ayrıntı' });
      expect(issue).toMatchObject({
        number: 1,
        title: 'Giriş <b>bozuk</b>',
        body: 'gizli ayrıntı',
        state: 'open',
        closeReason: null,
        author: { username: reporter.username },
        labels: [],
        assignees: [],
        pullRequests: [],
        commentCount: 0,
        viewer: { canEdit: true, canClose: true, canReopen: false, canComment: true, canTriage: false },
      });
      const [created] = await audits('issue.created');
      expect(created).toMatchObject({ actorId: reporter.id, targetType: 'issue', metadata: { repository: `${ns}/app`, number: 1 } });
      expect(JSON.stringify(created!.metadata)).not.toContain('gizli');
    });

    it('a REPORTER cannot set labels or assignees, at creation or later', async () => {
      await r.post(issues(), { title: 'x', labels: ['hata'] }).expect(403);
      await r.put(`${issues()}/1/labels`, { labels: ['hata'] }).expect(403);
      await r.put(`${issues()}/1/assignees`, { usernames: [developer.username] }).expect(403);
    });

    it('someone who cannot see the repository gets 404 everywhere', async () => {
      await x.get(issues()).expect(404);
      await x.get(`${issues()}/1`).expect(404);
      await x.post(issues(), { title: 'x' }).expect(404);
      await x.post(`${issues()}/1/comments`, { body: 'x' }).expect(404);
      await x.get(`${base()}/labels`).expect(404);
    });

    it('only the author or issue.triage edits, closes and reopens', async () => {
      await r2.patch(`${issues()}/1`, { title: 'başkası' }).expect(403);
      await r2.post(`${issues()}/1/close`, {}).expect(403);
      expect((await r2.get(`${issues()}/1`).expect(200)).body.viewer).toMatchObject({ canEdit: false, canClose: false, canComment: true });
      const edited = IssueDetailSchema.parse((await r.patch(`${issues()}/1`, { title: 'Giriş bozuk', body: 'yeni ayrıntı' }).expect(200)).body);
      expect(edited).toMatchObject({ title: 'Giriş bozuk', body: 'yeni ayrıntı' });
      const [updated] = await audits('issue.updated');
      expect(updated!.metadata).toEqual({ repository: `${ns}/app`, number: 1, fields: ['title', 'body'] });

      const closeRes = await d.post(`${issues()}/1/close`, { closeReason: 'not_planned' });
      expect(closeRes.body).toMatchObject({ state: 'closed' });
      const closed = IssueDetailSchema.parse(closeRes.body);
      expect(closed).toMatchObject({ state: 'closed', closeReason: 'not_planned', closedBy: { username: developer.username }, viewer: { canClose: false, canReopen: true } });
      await d.post(`${issues()}/1/close`, {}).expect(409);
      const reopened = IssueDetailSchema.parse((await r.post(`${issues()}/1/reopen`).expect(200)).body);
      expect(reopened).toMatchObject({ state: 'open', closeReason: null, closedBy: null, closedAt: null });
      await r.post(`${issues()}/1/reopen`).expect(409);
      expect((await timeline(1)).map((i) => (i.kind === 'event' ? [i.type, i.actor?.username, i.metadata] : i.kind))).toEqual([
        ['title_changed', reporter.username, { from: 'Giriş <b>bozuk</b>', to: 'Giriş bozuk' }],
        ['closed', developer.username, { reason: 'not_planned' }],
        ['reopened', reporter.username, {}],
      ]);
      expect((await audits('issue.closed'))[0]!.metadata).toMatchObject({ number: 1, reason: 'not_planned' });
      expect(await audits('issue.reopened')).toHaveLength(1);
    });

    it('an archived repository refuses every issue write with 403 and still reads', async () => {
      await o.post(`/api/v1/repos/${ns}`, { slug: 'old' }).expect(201);
      await o.post(issues('old'), { title: 'eski' }).expect(201);
      await o.post(`${base('old')}/archive`).expect(200);
      await o.get(`${issues('old')}/1`).expect(200);
      await o.post(issues('old'), { title: 'x' }).expect(403);
      await o.patch(`${issues('old')}/1`, { title: 'y' }).expect(403);
      await o.post(`${issues('old')}/1/close`, {}).expect(403);
      await o.post(`${issues('old')}/1/comments`, { body: 'x' }).expect(403);
      await o.put(`${issues('old')}/1/labels`, { labels: [] }).expect(403);
      await o.post(`${base('old')}/labels`, { name: 'x', color: '#000000' }).expect(403);
      expect((await o.get(`${issues('old')}/1`).expect(200)).body.viewer).toMatchObject({ canEdit: false, canComment: false, canTriage: false });
    });
  });

  describe('numbers (K2)', () => {
    it('issues and pull requests share numbers; each detail points to the other', async () => {
      const repo = (await t.prisma.repository.findFirstOrThrow({ where: { slug: 'app', namespace: { path: ns } } })).id;
      // A pull request row takes the next number exactly as the service does.
      const [{ n }] = await t.prisma.$queryRaw<{ n: number }[]>`UPDATE repositories SET next_number = next_number + 1 WHERE id = ${repo}::uuid RETURNING next_number - 1 AS n`;
      const main = 'a'.repeat(40);
      await t.prisma.pullRequest.create({
        data: { repositoryId: repo, number: n, title: 'PR', authorId: owner.id, sourceBranch: 'f', targetBranch: 'main', openSourceBranch: 'f', headSha: main, baseSha: main },
      });
      const next = await open(d, { title: 'sonraki' });
      expect(next.number).toBe(n + 1);
      expect((await o.get(`${issues()}/${n}`).expect(404)).body).toMatchObject({ message: 'is_pull_request', redirect: 'pull' });
      expect((await o.get(`${base()}/pulls/${next.number}`).expect(404)).body).toMatchObject({ message: 'is_issue', redirect: 'issue' });
      expect((await o.get(`${issues()}/9999`).expect(404)).body.message).toBe('issue_not_found');
    });

    it('concurrent creation never reuses a number', async () => {
      const users = await Promise.all(Array.from({ length: 6 }, () => createUser(t)));
      for (const u of users) await o.post(`${base()}/collaborators`, { username: u.username, role: 'REPORTER' }).expect(201);
      const sessions = await Promise.all(users.map(session));
      const created = await Promise.all(sessions.map((s, i) => open(s, { title: `eşzamanlı ${i}` })));
      const numbers = created.map((c) => c.number).sort((a, b) => a - b);
      expect(new Set(numbers).size).toBe(6);
      expect(numbers.at(-1)! - numbers[0]!).toBe(5);
    });
  });

  describe('labels and assignees (P11-06)', () => {
    let issue: IssueDetail;

    beforeAll(async () => {
      issue = await open(d, { title: 'Etiketli', labels: ['HATA'], assignees: [developer.username] });
    });

    it('a DEVELOPER labels and assigns at creation; names match ignoring case', () => {
      expect(issue.labels).toEqual([{ name: 'hata', color: '#d73a4a', description: 'Bir şey bozuk' }]);
      expect(issue.assignees).toEqual([{ username: developer.username, displayName: developer.displayName, active: true }]);
    });

    it('labels: whole list, unknown names 422, at most 20, events for changes only', async () => {
      const res = IssueDetailSchema.parse((await d.put(`${issues()}/${issue.number}/labels`, { labels: ['acil', 'hata'] }).expect(200)).body);
      expect(res.labels.map((l) => l.name)).toEqual(['Acil', 'hata']);
      expect((await d.put(`${issues()}/${issue.number}/labels`, { labels: ['yok', 'hata'] }).expect(422)).body).toMatchObject({ message: 'label_not_found', labels: ['yok'] });
      await d.put(`${issues()}/${issue.number}/labels`, { labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }).expect(400);
      await d.put(`${issues()}/${issue.number}/labels`, { labels: ['Acil'] }).expect(200);
      const events = (await timeline(issue.number)).filter((i) => i.kind === 'event').map((i) => i.kind === 'event' && [i.type, i.metadata.label]);
      expect(events).toEqual([
        ['labeled', 'hata'],
        ['assigned', undefined],
        ['labeled', 'Acil'],
        ['unlabeled', 'hata'],
      ]);
    });

    it('assignees: readers with a role only, at most 10; new ones are notified; the actor is not', async () => {
      expect((await d.put(`${issues()}/${issue.number}/assignees`, { usernames: [outsider.username, 'kimseyok'] }).expect(422)).body).toMatchObject({
        message: 'assignee_not_allowed',
        usernames: ['kimseyok', outsider.username],
      });
      await d.put(`${issues()}/${issue.number}/assignees`, { usernames: Array.from({ length: 11 }, (_, i) => `user-${i}`) }).expect(400);
      const before = (await notes(reporter)).length;
      const res = IssueDetailSchema.parse((await d.put(`${issues()}/${issue.number}/assignees`, { usernames: [developer.username, reporter.username] }).expect(200)).body);
      expect(res.assignees.map((a) => a.username)).toEqual([developer.username, reporter.username]);
      const fresh = (await notes(reporter)).slice(before);
      expect(fresh).toEqual([expect.objectContaining({ type: 'issue.assigned', issueId: expect.any(String), pullRequestId: null, payload: expect.objectContaining({ actor: developer.username, number: issue.number }) })]);
      expect((await notes(developer)).some((n) => n.type === 'issue.assigned')).toBe(false);
    });

    it('an assignee who is suspended stays assigned, marked inactive, and hears nothing', async () => {
      await t.prisma.user.update({ where: { id: reporter2.id }, data: { status: 'ACTIVE' } });
      await d.put(`${issues()}/${issue.number}/assignees`, { usernames: [developer.username, reporter.username, reporter2.username] }).expect(200);
      await t.prisma.user.update({ where: { id: reporter2.id }, data: { status: 'SUSPENDED' } });
      const detail = IssueDetailSchema.parse((await o.get(`${issues()}/${issue.number}`).expect(200)).body);
      expect(detail.assignees.find((a) => a.username === reporter2.username)).toMatchObject({ active: false });
      const before = (await notes(reporter2)).length;
      await o.post(`${issues()}/${issue.number}/comments`, { body: 'durum?' }).expect(201);
      expect(await notes(reporter2)).toHaveLength(before);
      // Kept even though no longer assignable; adding them again would be refused.
      await d.put(`${issues()}/${issue.number}/assignees`, { usernames: [developer.username, reporter.username, reporter2.username] }).expect(200);
      await t.prisma.user.update({ where: { id: reporter2.id }, data: { status: 'ACTIVE' } });
    });

    it('label definitions: MAINTAINER only, names unique ignoring case, suggested set once, delete removes from issues', async () => {
      await d.post(`${base()}/labels`, { name: 'x', color: '#000000' }).expect(403);
      for (const name of ['acil', 'ACİL', ' ACIL ']) {
        expect((await m.post(`${base()}/labels`, { name, color: '#000000' }).expect(409)).body.message).toBe('label_exists');
      }
      await m.post(`${base()}/labels`, { name: 'x', color: 'red' }).expect(400);
      const suggested = LabelListSchema.parse((await m.post(`${base()}/labels/suggested`).expect(200)).body);
      expect(suggested.items.map((l) => l.name)).toEqual(expect.arrayContaining(['hata', 'iyileştirme', 'soru', 'belgeler']));
      const count = suggested.items.length;
      expect(LabelListSchema.parse((await m.post(`${base()}/labels/suggested`).expect(200)).body).items).toHaveLength(count);
      expect(suggested.items.find((l) => l.name === 'hata')!.description).toBe('Bir şey bozuk');

      const list = LabelListSchema.parse((await r.get(`${base()}/labels`).expect(200)).body);
      expect(list.canManage).toBe(false);
      const acil = list.items.find((l) => l.name === 'Acil')!;
      expect(acil.openIssues).toBe(1);
      const renamed = LabelSchema.parse((await m.patch(`${base()}/labels/${acil.id}`, { name: 'Kritik', color: '#FF0000' }).expect(200)).body);
      expect(renamed).toMatchObject({ name: 'Kritik', color: '#ff0000', openIssues: 1 });
      await m.patch(`${base()}/labels/${acil.id}`, { name: 'HATA' }).expect(409);
      await m.delete(`${base()}/labels/${acil.id}`).expect(204);
      expect(IssueDetailSchema.parse((await o.get(`${issues()}/${issue.number}`).expect(200)).body).labels).toEqual([]);
      // The timeline keeps the old name as text.
      expect((await timeline(issue.number)).some((i) => i.kind === 'event' && i.metadata.label === 'Acil')).toBe(true);
      const logs = await t.prisma.auditLog.findMany({ where: { action: { startsWith: 'label.' }, repositoryId: { not: null }, metadata: { path: ['repository'], equals: `${ns}/app` } } });
      expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['label.created', 'label.updated', 'label.deleted']));
      expect(logs.find((l) => l.action === 'label.deleted')!.metadata).toMatchObject({ name: 'Kritik', issues: 1 });
    });
  });

  describe('comments and timeline (P11-05)', () => {
    it('comment, edit, soft delete; notifications to author, assignees, earlier commenters; audit only for others', async () => {
      const issue = await open(r, { title: 'Sohbet' });
      await o.put(`${issues()}/${issue.number}/assignees`, { usernames: [developer.username] }).expect(200);
      const n0 = { reporter: (await notes(reporter)).length, developer: (await notes(developer)).length, maintainer: (await notes(maintainer)).length };

      const first = (await m.post(`${issues()}/${issue.number}/comments`, { body: 'ilk yorum' }).expect(201)).body;
      expect(first).toMatchObject({ body: 'ilk yorum', deleted: false, viewer: { canEdit: true, canDelete: true } });
      const second = (await r2.post(`${issues()}/${issue.number}/comments`, { body: 'ikinci' }).expect(201)).body;
      await r2.post(`${issues()}/${issue.number}/comments`, { body: '   ' }).expect(400);

      expect((await notes(reporter)).slice(n0.reporter).map((n) => n.type)).toEqual(['issue.commented', 'issue.commented']);
      expect((await notes(developer)).slice(n0.developer).map((n) => n.type)).toEqual(['issue.commented', 'issue.commented']);
      expect((await notes(maintainer)).slice(n0.maintainer).map((n) => n.type)).toEqual(['issue.commented']);
      // The payload never carries the comment.
      expect(JSON.stringify((await notes(maintainer)).at(-1)!.payload)).not.toContain('ikinci');
      const listed = (await m.get('/api/v1/notifications').expect(200)).body.items[0];
      expect(listed).toMatchObject({ type: 'issue.commented', repository: `${ns}/app`, subject: { kind: 'issue', number: issue.number, title: 'Sohbet' }, actor: reporter2.username });

      await m.patch(`${issues()}/${issue.number}/comments/${second.id}`, { body: 'başkası' }).expect(403);
      const edited = (await r2.patch(`${issues()}/${issue.number}/comments/${second.id}`, { body: 'ikinci (düzeltildi)' }).expect(200)).body;
      expect(edited.editedAt).not.toBeNull();

      await r2.delete(`${issues()}/${issue.number}/comments/${first.id}`).expect(403);
      await r2.delete(`${issues()}/${issue.number}/comments/${second.id}`).expect(204);
      await m.delete(`${issues()}/${issue.number}/comments/${first.id}`).expect(204);
      await m.delete(`${issues()}/${issue.number}/comments/${first.id}`).expect(409);
      expect(await t.prisma.auditLog.count({ where: { action: 'issue.comment_deleted', metadata: { path: ['repository'], equals: `${ns}/app` } } })).toBe(0);

      const third = (await r2.post(`${issues()}/${issue.number}/comments`, { body: 'üçüncü' }).expect(201)).body;
      await o.delete(`${issues()}/${issue.number}/comments/${third.id}`).expect(204);
      const [deleted] = await t.prisma.auditLog.findMany({ where: { action: 'issue.comment_deleted', actorId: owner.id } });
      expect(deleted!.metadata).toEqual({ repository: `${ns}/app`, number: issue.number, comment: third.id });

      const detail = IssueDetailSchema.parse((await o.get(`${issues()}/${issue.number}`).expect(200)).body);
      expect(detail.commentCount).toBe(0);
      const items = await timeline(issue.number);
      expect(items.map((i) => (i.kind === 'event' ? i.type : `${i.deleted ? 'deleted' : i.body}`))).toEqual(['assigned', 'deleted', 'deleted', 'deleted']);
    });
  });

  describe('list (K3)', () => {
    beforeAll(async () => {
      await o.post(`${base()}/labels/suggested`).expect(200);
      const fresh = await open(o, { title: 'Yüzde %100 _alt_ çizgi', labels: ['hata', 'soru'], assignees: [maintainer.username] });
      await o.post(`${issues()}/${fresh.number}/comments`, { body: 'a' }).expect(201);
      await o.post(`${issues()}/${fresh.number}/comments`, { body: 'b' }).expect(201);
      await open(o, { title: 'Sadece hata', labels: ['hata'] });
    });

    const list = async (q: Record<string, string>) => IssueListSchema.parse((await r.get(`${issues()}?${new URLSearchParams(q)}`).expect(200)).body);

    it('labels combine with AND, ignoring case; unknown labels match nothing', async () => {
      expect((await list({ labels: 'HATA,soru' })).items.map((i) => i.title)).toEqual(['Yüzde %100 _alt_ çizgi']);
      expect((await list({ labels: 'hata' })).items.map((i) => i.title)).toEqual(['Sadece hata', 'Yüzde %100 _alt_ çizgi']);
      expect((await list({ labels: 'yok' })).total).toBe(0);
    });

    it('assignee (none included), author, text with pattern characters taken literally', async () => {
      expect((await list({ assignee: maintainer.username })).items.map((i) => [i.title, i.assignees.map((a) => a.username)])).toEqual([['Yüzde %100 _alt_ çizgi', [maintainer.username]]]);
      const none = await list({ assignee: 'none', state: 'all' });
      expect(none.items.every((i) => i.assignees.length === 0)).toBe(true);
      expect((await list({ author: reporter.username, state: 'all' })).items.every((i) => i.author.username === reporter.username)).toBe(true);
      expect((await list({ q: '%1' })).items.map((i) => i.title)).toEqual(['Yüzde %100 _alt_ çizgi']);
      expect((await list({ q: '_alt_' })).total).toBe(1);
      expect((await list({ q: 'a_t' })).total).toBe(0);
      expect((await list({ q: 'YÜZDE' })).total).toBe(1);
      expect((await list({ q: '\\%' })).total).toBe(0);
      await r.get(`${issues()}?q=a`).expect(400);
    });

    it('sorts, counts with the other filters, pages of 25', async () => {
      const newest = await list({ state: 'all' });
      expect(newest.items.map((i) => i.number)).toEqual(newest.items.map((i) => i.number).toSorted((a, b) => b - a));
      const oldest = await list({ state: 'all', sort: 'oldest' });
      expect(oldest.items[0]!.number).toBe(1);
      expect((await list({ sort: 'comments' })).items[0]!.title).toBe('Yüzde %100 _alt_ çizgi');
      const hata = await list({ labels: 'hata' });
      expect(hata.counts).toEqual({ open: hata.total, closed: 0 });

      const repo = (await t.prisma.repository.findFirstOrThrow({ where: { slug: 'app', namespace: { path: ns } } })).id;
      const start = (await t.prisma.repository.update({ where: { id: repo }, data: { nextNumber: { increment: 30 } } })).nextNumber - 30;
      await t.prisma.issue.createMany({ data: Array.from({ length: 30 }, (_, i) => ({ repositoryId: repo, number: start + i, title: `toplu ${i}`, authorId: owner.id })) });
      const page1 = await list({ q: 'toplu' });
      const page2 = await list({ q: 'toplu', page: '2' });
      expect([page1.items.length, page2.items.length, page1.total, page1.pageSize]).toEqual([25, 5, 30, 25]);
      expect(page1.counts).toEqual({ open: 30, closed: 0 });
      // The repository carries its open issue count for the menu (ADR-058 §12).
      const all = await list({});
      expect(RepositorySchema.parse((await r.get(base()).expect(200)).body).openIssues).toBe(all.counts.open);
    });
  });

  it('the dashboard lists the caller’s assigned issues in repositories they can still read', async () => {
    const mine = UserIssueListSchema.parse((await as(t, await activeSession(t, maintainer)).get('/api/v1/user/issues').expect(200)).body);
    expect(mine.items.map((i) => [i.repository, i.title])).toEqual([[`${ns}/app`, 'Yüzde %100 _alt_ çizgi']]);
    const created = UserIssueListSchema.parse((await r.get('/api/v1/user/issues?filter=created&state=open').expect(200)).body);
    expect(created.items.every((i) => i.author.username === reporter.username)).toBe(true);
    await o.delete(`${base()}/collaborators/${maintainer.id}`).expect(204);
    expect(UserIssueListSchema.parse((await m.get('/api/v1/user/issues').expect(200)).body).total).toBe(0);
  });

  it('opening issues and writing comments is limited to 30 a minute per user (K, ADR-058 §11)', async () => {
    const busy = await createUser(t);
    await o.post(`${base()}/collaborators`, { username: busy.username, role: 'REPORTER' }).expect(201);
    const b = await session(busy);
    const issue = await open(b, { title: 'çok yazan' });
    for (let i = 0; i < 29; i += 1) await b.post(`${issues()}/${issue.number}/comments`, { body: `#${i}` }).expect(201);
    expect((await b.post(`${issues()}/${issue.number}/comments`, { body: 'fazla' }).expect(429)).body.message).toBe('issue_rate_limited');
    await b.post(issues(), { title: 'fazla' }).expect(429);
    // Others are not affected.
    await r.post(`${issues()}/${issue.number}/comments`, { body: 'ben' }).expect(201);
  });
});
