import { PullRequestDetailSchema, PullReviewSchema, PullThreadListSchema, PullThreadSchema, PullTimelineSchema, RepositorySchema, type PullThread } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';

/**
 * Reviews and line comments (PHASE_7 plan P7-05/P7-06, ADR-043 §6-14,
 * criteria G4-G8) on a repository fed by real HTTPS pushes: verdicts,
 * permissions, stale approvals, required reviewers, dismissal, threads
 * anchored to diff lines, positions that follow later pushes, replies,
 * resolution, edits and soft deletes, notifications and the timeline.
 */
describe('pull request reviews (e2e)', () => {
  let t: TestApp;
  let port: number;
  let ns: string;
  type Who = 'owner' | 'maintainer' | 'author' | 'reviewer' | 'other' | 'reporter';
  const people = {} as Record<Who, { user: User; s: ReturnType<typeof as>; token: string }>;
  let work: Awaited<ReturnType<typeof workdir>>;

  const LINES = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  const text = (lines: string[]) => `${lines.join('\n')}\n`;
  const api = () => `/api/v1/repos/${ns}/review`;
  const remote = (who: Who) => `http://${people[who].user.username}:${people[who].token}@127.0.0.1:${port}/git/${ns}/review.git`;
  const pushOk = async (who: Who, ...refspecs: string[]) => {
    const res = await git(['push', '--porcelain', remote(who), ...refspecs], { cwd: work.dir });
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
  };
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const detail = async (n: number, who: Who = 'author') => PullRequestDetailSchema.parse((await people[who].s.get(`${api()}/pulls/${n}`).expect(200)).body);
  const review = (who: Who, n: number, body: Record<string, unknown>) => people[who].s.post(`${api()}/pulls/${n}/reviews`, body);
  const threads = async (n: number, who: Who = 'author') => PullThreadListSchema.parse((await people[who].s.get(`${api()}/pulls/${n}/threads`).expect(200)).body).threads;
  const notifications = async (who: Who) => (await people[who].s.get('/api/v1/notifications?filter=all').expect(200)).body.items as Array<{ type: string; actor: string }>;

  /** A pull request from a fresh branch off main that changes line 5 and adds a line after line 8 of code.txt. */
  let branchCount = 0;
  async function openPull(title = 'Review me'): Promise<{ number: number; head: string; branch: string }> {
    const branch = `topic/${++branchCount}`;
    await local(['checkout', '-q', '-B', branch, 'main']);
    const lines = [...LINES];
    lines[4] = 'LINE 5';
    lines.splice(8, 0, 'new after 8');
    const head = await work.commit('code.txt', text(lines), `change ${branch}`);
    await pushOk('author', branch);
    const pr = (await people.author.s.post(`${api()}/pulls`, { title, source: branch, target: 'main' }).expect(201)).body;
    return { number: pr.number, head, branch };
  }
  const commitOn = async (branch: string, lines: string[], message: string) => {
    await local(['checkout', '-q', branch]);
    const head = await work.commit('code.txt', text(lines), message);
    await pushOk('author', branch);
    return head;
  };

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    const owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const os = as(t, await activeSession(t, owner));
    RepositorySchema.parse((await os.post(`/api/v1/repos/${ns}`, { slug: 'review' }).expect(201)).body);
    for (const [key, role] of [
      ['owner', null],
      ['maintainer', 'MAINTAINER'],
      ['author', 'DEVELOPER'],
      ['reviewer', 'DEVELOPER'],
      ['other', 'DEVELOPER'],
      ['reporter', 'REPORTER'],
    ] as const) {
      const user = key === 'owner' ? owner : await createUser(t);
      if (role) await os.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
      const s = key === 'owner' ? os : as(t, await activeSession(t, user));
      const token = (await s.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
      people[key] = { user, s, token };
    }
    work = await workdir();
    await work.commit('code.txt', text(LINES));
    await pushOk('owner', 'main');
  });

  afterAll(async () => {
    await t.close();
  });

  describe('reviews (G4)', () => {
    it('who may approve, request changes or comment; the head must be the one seen', async () => {
      const pr = await openPull();
      const flags = async (who: Who) => {
        const v = (await detail(pr.number, who)).viewer;
        return [v.canReview, v.canApprove, v.canManageReviews];
      };
      expect(await flags('author')).toEqual([true, false, false]);
      expect(await flags('reviewer')).toEqual([true, true, false]);
      expect(await flags('reporter')).toEqual([true, false, false]);
      expect(await flags('maintainer')).toEqual([true, true, true]);
      const own = await review('author', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(403);
      expect(own.body.message).toBe('cannot_review_own');
      await review('author', pr.number, { action: 'comment', body: 'Not açıklaması', expectedHeadOid: pr.head }).expect(201);
      await review('reporter', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(403);
      await review('reporter', pr.number, { action: 'comment', body: 'Bir soru', expectedHeadOid: pr.head }).expect(201);
      expect((await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: '0'.repeat(40) }).expect(409)).body.message).toBe('head_changed');
      await review('reviewer', pr.number, { action: 'comment', expectedHeadOid: pr.head }).expect(400);
      await review('reviewer', pr.number, { action: 'request_changes', body: '  ', expectedHeadOid: pr.head }).expect(400);
      const approved = PullReviewSchema.parse((await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201)).body);
      expect(approved).toMatchObject({ state: 'approved', body: '', commitOid: pr.head, dismissal: null, reviewer: { username: people.reviewer.user.username } });
      const stranger = as(t, await activeSession(t, await createUser(t)));
      await stranger.post(`${api()}/pulls/${pr.number}/reviews`, { action: 'comment', body: 'x', expectedHeadOid: pr.head }).expect(404);
      await people.author.s.post(`${api()}/pulls/${pr.number}/close`).expect(200);
      expect((await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(409)).body.message).toBe('pull_request_not_open');
    });

    it('the latest verdict counts; reviewers who were not asked are listed after the requested ones', async () => {
      const pr = await openPull();
      await people.author.s.put(`${api()}/pulls/${pr.number}/reviewers`, { usernames: [people.reviewer.user.username] }).expect(200);
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await review('reviewer', pr.number, { action: 'request_changes', body: 'Şunu düzelt', expectedHeadOid: pr.head }).expect(201);
      await review('reviewer', pr.number, { action: 'comment', body: 'Ek not', expectedHeadOid: pr.head }).expect(201);
      await review('other', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await review('reporter', pr.number, { action: 'comment', body: 'Soru', expectedHeadOid: pr.head }).expect(201);
      await review('author', pr.number, { action: 'comment', body: 'Yazarın notu', expectedHeadOid: pr.head }).expect(201);
      const { reviewers } = await detail(pr.number);
      expect(reviewers.map((r) => [r.user.username, r.requestedBy?.username ?? null, r.verdict, r.verdictCommitOid])).toEqual([
        [people.reviewer.user.username, people.author.user.username, 'changes_requested', pr.head],
        [people.other.user.username, null, 'approved', pr.head],
        [people.reporter.user.username, null, 'commented', null],
      ]);
    });

    it('notifies author and reviewers with the verdict, never the reviewer; audits the verdict without the text', async () => {
      const pr = await openPull('Bildirim');
      await people.author.s.put(`${api()}/pulls/${pr.number}/reviewers`, { usernames: [people.reviewer.user.username, people.other.user.username] }).expect(200);
      const created = (await review('reviewer', pr.number, { action: 'request_changes', body: 'gizli olmayan ama audit dışı metin', expectedHeadOid: pr.head }).expect(201)).body;
      await review('other', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      expect((await notifications('author')).slice(0, 2).map((n) => [n.type, n.actor])).toEqual([
        ['pull_request.approved', people.other.user.username],
        ['pull_request.changes_requested', people.reviewer.user.username],
      ]);
      expect((await notifications('reviewer')).some((n) => n.type === 'pull_request.changes_requested')).toBe(false);
      expect((await notifications('reviewer'))[0]).toMatchObject({ type: 'pull_request.approved', actor: people.other.user.username });
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.reviewed', metadata: { path: ['review'], equals: created.id } } });
      expect(audit.metadata).toMatchObject({ number: pr.number, state: 'changes_requested', comments: 0 });
      expect(JSON.stringify(audit.metadata)).not.toContain('audit dışı');
    });
  });

  describe('stale approvals and dismissal (G5)', () => {
    afterEach(async () => {
      await t.prisma.protectedBranch.deleteMany({ where: { repository: { slug: 'review', namespace: { path: ns } } } });
    });

    it('with dismissStaleApprovals a push dismisses approvals; change requests stay', async () => {
      await people.maintainer.s.post(`${api()}/branch-protections`, { pattern: 'main' }).expect(201);
      const pr = await openPull();
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await review('other', pr.number, { action: 'request_changes', body: 'Hayır', expectedHeadOid: pr.head }).expect(201);
      const next = await commitOn(pr.branch, [...LINES, 'more'], 'more');
      const { reviewers, headOid } = await detail(pr.number);
      expect(headOid).toBe(next);
      // The dismissed reviewer was not asked and has no verdict left: only the change request is listed.
      expect(Object.fromEntries(reviewers.map((r) => [r.user.username, r.verdict]))).toEqual({ [people.other.user.username]: 'changes_requested' });
      const items = PullTimelineSchema.parse((await people.author.s.get(`${api()}/pulls/${pr.number}/timeline`).expect(200)).body).items;
      const dismissed = items.find((i) => i.kind === 'event' && i.type === 'review_dismissed');
      expect(dismissed).toMatchObject({ actor: null, metadata: { reviewer: people.reviewer.user.username, state: 'approved', reason: 'stale' } });
      const approval = items.find((i) => i.kind === 'review' && i.reviewer.username === people.reviewer.user.username);
      expect(approval).toMatchObject({ state: 'dismissed', dismissal: { by: null, reason: 'stale' } });
    });

    it('without the rule an approval stays on its commit', async () => {
      const pr = await openPull();
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await commitOn(pr.branch, [...LINES, 'extra'], 'extra');
      const { reviewers } = await detail(pr.number);
      expect(reviewers[0]).toMatchObject({ verdict: 'approved', verdictCommitOid: pr.head });
    });

    it('repository.settings dismisses a standing verdict with a reason; others may not; superseded reviews cannot be dismissed', async () => {
      const pr = await openPull();
      const first = (await review('reviewer', pr.number, { action: 'request_changes', body: 'İlk', expectedHeadOid: pr.head }).expect(201)).body;
      const second = (await review('reviewer', pr.number, { action: 'request_changes', body: 'İkinci', expectedHeadOid: pr.head }).expect(201)).body;
      await people.author.s.post(`${api()}/pulls/${pr.number}/reviews/${second.id}/dismiss`, { message: 'x' }).expect(403);
      expect((await people.maintainer.s.post(`${api()}/pulls/${pr.number}/reviews/${first.id}/dismiss`, { message: 'x' }).expect(409)).body.message).toBe('review_not_dismissable');
      await people.maintainer.s.post(`${api()}/pulls/${pr.number}/reviews/${second.id}/dismiss`, { message: '' }).expect(400);
      const dismissed = PullReviewSchema.parse(
        (await people.maintainer.s.post(`${api()}/pulls/${pr.number}/reviews/${second.id}/dismiss`, { message: 'Reviewer izinde' }).expect(200)).body,
      );
      expect(dismissed).toMatchObject({ state: 'dismissed', dismissal: { by: { username: people.maintainer.user.username }, reason: 'Reviewer izinde' } });
      // Not requested and no verdict left: no longer listed.
      expect((await detail(pr.number)).reviewers.find((r) => r.user.username === people.reviewer.user.username)).toBeUndefined();
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.review_dismissed', metadata: { path: ['review'], equals: second.id } } });
      expect(audit.metadata).toMatchObject({ reviewer: people.reviewer.user.username, state: 'changes_requested', reason: 'Reviewer izinde' });
      await people.maintainer.s.post(`${api()}/pulls/${pr.number}/reviews/${second.id}/dismiss`, { message: 'again' }).expect(409);
    });
  });

  describe('required reviewers (G6)', () => {
    it('marking needs pull_request.create; removing a required reviewer or the mark needs repository.settings', async () => {
      const pr = await openPull();
      const r = people.reviewer.user.username;
      const o = people.other.user.username;
      const set = (who: Who, usernames: string[], required: string[]) => people[who].s.put(`${api()}/pulls/${pr.number}/reviewers`, { usernames, required });
      const first = (await set('author', [r, o], [r]).expect(200)).body as Array<{ user: { username: string }; required: boolean }>;
      expect(Object.fromEntries(first.map((x) => [x.user.username, x.required]))).toEqual({ [r]: true, [o]: false });
      await set('author', [r, o], [r, o]).expect(200);
      expect((await set('author', [r, o], [r]).expect(403)).body.message).toBe('required_reviewer_change');
      await set('author', [r], [r]).expect(403);
      await set('author', [r, o], ['nobody']).expect(400);
      await set('maintainer', [r], []).expect(200);
      expect((await detail(pr.number)).reviewers.map((x) => [x.user.username, x.required])).toEqual([[r, false]]);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.reviewers_changed', actorId: people.maintainer.user.id }, orderBy: { seq: 'desc' } });
      expect(audit.metadata).toMatchObject({ removed: [o], notRequired: [r] });
    });
  });

  describe('line comments (G7)', () => {
    const lineComment = (path: string, side: 'old' | 'new', line: number, body: string) => ({ path, side, line, body });

    it('only lines shown in the diff can be commented; the snippet is stored', async () => {
      const pr = await openPull();
      const res = await review('reviewer', pr.number, {
        action: 'comment',
        expectedHeadOid: pr.head,
        comments: [lineComment('code.txt', 'new', 5, 'Neden büyük harf?'), lineComment('code.txt', 'old', 5, 'Eskisi daha iyiydi')],
      }).expect(201);
      expect(res.body.state).toBe('commented');
      const bad = await review('reviewer', pr.number, {
        action: 'comment',
        expectedHeadOid: pr.head,
        comments: [lineComment('code.txt', 'new', 6, 'ok'), lineComment('code.txt', 'new', 1, 'too far')],
      }).expect(422);
      expect(bad.body).toMatchObject({ message: 'line_not_in_diff', index: 1 });
      await review('reviewer', pr.number, { action: 'comment', expectedHeadOid: pr.head, comments: [lineComment('missing.txt', 'new', 1, 'x')] }).expect(422);
      const list = await threads(pr.number);
      expect(list.map((th) => [th.side, th.originalLine, th.line, th.outdated, th.comments.length])).toEqual([
        ['new', 5, 5, false, 1],
        ['old', 5, 5, false, 1],
      ]);
      expect(list[0]!.diffHunk).toBe(' line 3\n line 4\n-line 5\n+LINE 5');
    });

    it('later pushes move unchanged lines and make changed ones outdated', async () => {
      const pr = await openPull();
      await review('reviewer', pr.number, {
        action: 'request_changes',
        body: 'İki not',
        expectedHeadOid: pr.head,
        comments: [lineComment('code.txt', 'new', 5, 'Bu satır'), lineComment('code.txt', 'new', 9, 'Bu yeni satır')],
      }).expect(201);
      const changed = [...LINES];
      changed[4] = 'LINE 5';
      changed.splice(8, 0, 'new after 8');
      await commitOn(pr.branch, ['top 1', 'top 2', ...changed], 'two lines on top');
      let list = await threads(pr.number);
      expect(list.map((th) => [th.originalLine, th.line, th.outdated])).toEqual([
        [5, 7, false],
        [9, 11, false],
      ]);
      const rewritten = ['top 1', 'top 2', ...changed];
      rewritten[10] = 'new after 8, rewritten';
      await commitOn(pr.branch, rewritten, 'rewrite the commented line');
      list = await threads(pr.number);
      expect(list.map((th) => [th.originalLine, th.line, th.outdated])).toEqual([
        [5, 7, false],
        [9, null, true],
      ]);
    });

    it('replies (also on a closed pull request), resolution, edits and soft deletes follow their permissions', async () => {
      const pr = await openPull();
      const posted = await review('reporter', pr.number, { action: 'comment', expectedHeadOid: pr.head, comments: [lineComment('code.txt', 'new', 9, 'Soru')] }).expect(201);
      const [thread] = await threads(pr.number);
      expect(thread!.reviewId).toBe(posted.body.id);
      const root = thread!.comments[0]!;

      const replied = PullThreadSchema.parse((await people.reviewer.s.post(`${api()}/pulls/${pr.number}/threads/${thread!.id}/replies`, { body: 'Cevap' }).expect(201)).body);
      expect(replied.comments.map((c) => c.body)).toEqual(['Soru', 'Cevap']);
      expect((await notifications('reporter'))[0]).toMatchObject({ type: 'pull_request.commented', actor: people.reviewer.user.username });

      // resolution: not another reporter, yes the thread author, the PR author and developers
      const resolve = (who: Who, resolved: boolean) => people[who].s.put(`${api()}/pulls/${pr.number}/threads/${thread!.id}/resolution`, { resolved });
      const reporter2 = await createUser(t);
      await people.owner.s.post(`${api()}/collaborators`, { username: reporter2.username, role: 'REPORTER' }).expect(201);
      await as(t, await activeSession(t, reporter2)).put(`${api()}/pulls/${pr.number}/threads/${thread!.id}/resolution`, { resolved: true }).expect(403);
      expect(((await resolve('reporter', true).expect(200)).body as PullThread).resolved).toBe(true);
      expect(((await resolve('author', false).expect(200)).body as PullThread).resolved).toBe(false);
      expect(((await resolve('other', true).expect(200)).body as PullThread).resolvedBy?.username).toBe(people.other.user.username);

      // edit: the author only; delete: the author or repository.settings
      const reply = replied.comments[1]!;
      await people.reporter.s.patch(`${api()}/pulls/${pr.number}/review-comments/${reply.id}`, { body: 'nope' }).expect(403);
      await people.reviewer.s.patch(`${api()}/pulls/${pr.number}/review-comments/${reply.id}`, { body: 'Cevap (düzenlendi)' }).expect(200);
      await people.other.s.delete(`${api()}/pulls/${pr.number}/review-comments/${reply.id}`).expect(403);
      await people.maintainer.s.delete(`${api()}/pulls/${pr.number}/review-comments/${reply.id}`).expect(204);
      await people.maintainer.s.delete(`${api()}/pulls/${pr.number}/review-comments/${reply.id}`).expect(409);
      expect((await threads(pr.number))[0]!.comments.map((c) => [c.body, c.deleted])).toEqual([
        ['Soru', false],
        ['', true],
      ]);
      expect(await t.prisma.auditLog.count({ where: { action: 'pull_request.review_comment_deleted', metadata: { path: ['comment'], equals: reply.id } } })).toBe(1);

      // a closed pull request still takes replies, not new reviews
      await people.author.s.post(`${api()}/pulls/${pr.number}/close`).expect(200);
      await people.reviewer.s.post(`${api()}/pulls/${pr.number}/threads/${thread!.id}/replies`, { body: 'Kapandıktan sonra' }).expect(201);
      await review('reviewer', pr.number, { action: 'comment', expectedHeadOid: pr.head, comments: [lineComment('code.txt', 'new', 9, 'x')] }).expect(409);

      await people.reporter.s.delete(`${api()}/pulls/${pr.number}/review-comments/${root.id}`).expect(204);
      await people.reviewer.s.post(`${api()}/pulls/${pr.number}/threads/${thread!.id}/replies`, { body: 'x' }).expect(409);
      await people.reviewer.s.post(`${api()}/pulls/${pr.number}/threads/00000000-0000-7000-8000-000000000000/replies`, { body: 'x' }).expect(404);
    });

    it('the timeline shows reviews with the threads they started, not reviews that only reply', async () => {
      const pr = await openPull();
      await review('reviewer', pr.number, { action: 'comment', expectedHeadOid: pr.head, comments: [lineComment('code.txt', 'new', 5, 'Kök')] }).expect(201);
      const [thread] = await threads(pr.number);
      await people.author.s.post(`${api()}/pulls/${pr.number}/threads/${thread!.id}/replies`, { body: 'Yanıt' }).expect(201);
      await review('other', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      const items = PullTimelineSchema.parse((await people.reporter.s.get(`${api()}/pulls/${pr.number}/timeline`).expect(200)).body).items;
      const reviews = items.filter((i) => i.kind === 'review');
      expect(reviews.map((r) => [r.reviewer.username, r.state, r.threads.map((th) => th.comments.map((c) => c.body))])).toEqual([
        [people.reviewer.user.username, 'commented', [['Kök', 'Yanıt']]],
        [people.other.user.username, 'approved', []],
      ]);
    });

    it('at most 1000 line comments per pull request', async () => {
      const pr = await openPull();
      await review('reviewer', pr.number, { action: 'comment', expectedHeadOid: pr.head, comments: [lineComment('code.txt', 'new', 5, 'ilk')] }).expect(201);
      const root = (await threads(pr.number))[0]!;
      const row = await t.prisma.reviewComment.findUniqueOrThrow({ where: { id: root.id } });
      await t.prisma.reviewComment.createMany({
        data: Array.from({ length: 998 }, () => ({ ...row, id: undefined, inReplyToId: row.id, resolvedAt: null, resolvedById: null, createdAt: new Date() })),
      });
      await people.reviewer.s.post(`${api()}/pulls/${pr.number}/threads/${root.id}/replies`, { body: '1000.' }).expect(201);
      expect((await people.reviewer.s.post(`${api()}/pulls/${pr.number}/threads/${root.id}/replies`, { body: '1001.' }).expect(422)).body.message).toBe('too_many_comments');
    });
  });

  describe('merge conditions (G3, G5, G6)', () => {
    afterEach(async () => {
      await t.prisma.protectedBranch.deleteMany({ where: { repository: { slug: 'review', namespace: { path: ns } } } });
    });

    let fileCount = 0;
    /** A pull request adding its own file on top of main as it is now (earlier merges included). */
    async function openFresh(): Promise<{ number: number; head: string; branch: string }> {
      const branch = `merge/${++fileCount}`;
      await local(['fetch', '-q', remote('author'), 'main']);
      await local(['checkout', '-q', '-B', branch, 'FETCH_HEAD']);
      const head = await work.commit(`m-${fileCount}.txt`, `${fileCount}\n`);
      await pushOk('author', branch);
      const pr = (await people.author.s.post(`${api()}/pulls`, { title: branch, source: branch, target: 'main' }).expect(201)).body;
      return { number: pr.number, head, branch };
    }
    const merge = (who: Who, n: number, head: string) => people[who].s.post(`${api()}/pulls/${n}/merge`, { method: 'merge', expectedHeadOid: head });
    const rule = (body: Record<string, unknown>) => people.maintainer.s.post(`${api()}/branch-protections`, { pattern: 'main', ...body }).expect(201);

    it('no approval, no merge, not even for the owner; one approval opens it', async () => {
      await rule({});
      const pr = await openFresh();
      const d = await detail(pr.number);
      expect(d.mergeability).toMatchObject({
        status: 'blocked',
        reason: 'requirements',
        requirements: { patterns: ['main'], requiredApprovals: 1, approvals: [], changesRequestedBy: [], pendingRequired: [], mergeMinRole: 'DEVELOPER', satisfied: false },
      });
      const refused = await merge('owner', pr.number, pr.head).expect(409);
      expect(refused.body).toMatchObject({ message: 'merge_blocked', reasons: ['approvals_required'] });
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      expect((await detail(pr.number)).mergeability).toMatchObject({ status: 'mergeable', requirements: { approvals: [people.reviewer.user.username], satisfied: true } });
      expect((await merge('owner', pr.number, pr.head).expect(200)).body.state).toBe('merged');
    });

    it('a standing change request blocks until it is dismissed', async () => {
      await rule({});
      const pr = await openFresh();
      await review('other', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      const changes = (await review('reviewer', pr.number, { action: 'request_changes', body: 'Bekle', expectedHeadOid: pr.head }).expect(201)).body;
      expect((await merge('author', pr.number, pr.head).expect(409)).body.reasons).toEqual(['changes_requested']);
      await people.maintainer.s.post(`${api()}/pulls/${pr.number}/reviews/${changes.id}/dismiss`, { message: 'Konuşuldu' }).expect(200);
      await merge('author', pr.number, pr.head).expect(200);
    });

    it('without blockOnChangesRequested a change request does not block', async () => {
      await rule({ blockOnChangesRequested: false, requiredApprovals: 0 });
      const pr = await openFresh();
      await review('reviewer', pr.number, { action: 'request_changes', body: 'Bekle', expectedHeadOid: pr.head }).expect(201);
      await merge('author', pr.number, pr.head).expect(200);
    });

    it('a push makes the approval stale; approving the new head opens the merge again', async () => {
      await rule({});
      const pr = await openFresh();
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await local(['checkout', '-q', pr.branch]);
      const next = await work.commit(`m-${fileCount}.txt`, 'changed\n');
      await pushOk('author', pr.branch);
      expect((await merge('author', pr.number, next).expect(409)).body.reasons).toEqual(['approvals_required']);
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: next }).expect(201);
      await merge('author', pr.number, next).expect(200);
    });

    it('an approval on an older head does not count once a rule dismisses stale approvals', async () => {
      const pr = await openFresh();
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await local(['checkout', '-q', pr.branch]);
      const next = await work.commit(`m-${fileCount}.txt`, 'changed\n');
      await pushOk('author', pr.branch); // no rule yet: the approval is not dismissed
      expect((await detail(pr.number)).reviewers[0]).toMatchObject({ verdict: 'approved', verdictCommitOid: pr.head });
      await rule({});
      expect((await merge('author', pr.number, next).expect(409)).body.reasons).toEqual(['approvals_required']);
    });

    it('with dismissStaleApprovals off an approval on an older head still counts', async () => {
      await rule({ dismissStaleApprovals: false });
      const pr = await openFresh();
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await local(['checkout', '-q', pr.branch]);
      const next = await work.commit(`m-${fileCount}.txt`, 'changed\n');
      await pushOk('author', pr.branch);
      expect((await detail(pr.number)).mergeability?.requirements.approvals).toEqual([people.reviewer.user.username]);
      await merge('author', pr.number, next).expect(200);
    });

    it('required reviewers must approve, also without a rule; other approvals do not replace them', async () => {
      const pr = await openFresh();
      await people.author.s.put(`${api()}/pulls/${pr.number}/reviewers`, { usernames: [people.reviewer.user.username], required: [people.reviewer.user.username] }).expect(200);
      await review('other', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      const refused = await merge('author', pr.number, pr.head).expect(409);
      expect(refused.body).toMatchObject({ reasons: ['required_reviewers'], requirements: { pendingRequired: [people.reviewer.user.username], requiredApprovals: 0 } });
      await review('reviewer', pr.number, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      await merge('author', pr.number, pr.head).expect(200);
    });

    it('mergeMinRole: below it the merge is refused and not offered', async () => {
      await rule({ mergeMinRole: 'MAINTAINER', requiredApprovals: 0 });
      const pr = await openFresh();
      expect((await detail(pr.number, 'author')).viewer.canMerge).toBe(false);
      expect((await merge('author', pr.number, pr.head).expect(403)).body.message).toBe('merge_role_required');
      expect((await detail(pr.number, 'maintainer')).viewer.canMerge).toBe(true);
      await merge('maintainer', pr.number, pr.head).expect(200);
    });

    it('an approval from someone who lost access no longer counts', async () => {
      await rule({});
      const pr = await openFresh();
      const helper = await createUser(t);
      await people.owner.s.post(`${api()}/collaborators`, { username: helper.username, role: 'DEVELOPER' }).expect(201);
      const hs = as(t, await activeSession(t, helper));
      await hs.post(`${api()}/pulls/${pr.number}/reviews`, { action: 'approve', expectedHeadOid: pr.head }).expect(201);
      expect((await detail(pr.number)).mergeability?.requirements.satisfied).toBe(true);
      await people.owner.s.delete(`${api()}/collaborators/${helper.id}`).expect(204);
      expect((await detail(pr.number)).mergeability?.requirements).toMatchObject({ approvals: [], satisfied: false });
      await merge('author', pr.number, pr.head).expect(409);
    });
  });
});
