import { NotificationCountSchema, NotificationListSchema, PullCommentSchema, PullRequestDetailSchema, PullTimelineSchema, RepositorySchema } from '@tayyar/shared';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Reviewers, comments, timeline and notifications (PHASE_6 plan P6-08,
 * ADR-042 §5, §8–11, criteria F7–F8): who may do what, who is notified
 * (never the actor), notifications disappear with the access.
 */
describe('Pull request conversation and notifications (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let author: User;
  let reviewer: User;
  let reporter: User;
  let other: User;
  let ns: string;
  let gitDir: string;
  const s: Record<string, ReturnType<typeof as>> = {};

  const session = async (user: User) => as(t, await activeSession(t, user));
  const api = (repo = 'c') => `/api/v1/repos/${ns}/${repo}`;
  const pulls = (repo = 'c') => `${api(repo)}/pulls`;
  const branch = (name: string) =>
    commitFiles(gitDir, [{ path: 'README.md', content: '# c\n' }, { path: `${name.replace('/', '-')}.txt`, content: `${name}\n` }], {
      branch: name,
      parent: gitSync(gitDir, ['rev-parse', 'refs/heads/main']),
      message: `on ${name}`,
    });
  const open = async (source: string) => {
    branch(source);
    return PullRequestDetailSchema.parse((await s.author!.post(pulls(), { title: `PR ${source}`, source, target: 'main' }).expect(201)).body);
  };
  const notifications = async (who: string, filter = 'unread') => NotificationListSchema.parse((await s[who]!.get(`/api/v1/notifications?filter=${filter}`).expect(200)).body);
  const unread = async (who: string) => NotificationCountSchema.parse((await s[who]!.get('/api/v1/notifications/count').expect(200)).body).unread;
  const timeline = async (n: number, who = 'author') => PullTimelineSchema.parse((await s[who]!.get(`${pulls()}/${n}/timeline`).expect(200)).body);

  beforeAll(async () => {
    t = await createTestApp();
    [owner, author, reviewer, reporter, other] = await Promise.all([createUser(t), createUser(t), createUser(t), createUser(t), createUser(t)]);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    s.owner = await session(owner);
    const repo = RepositorySchema.parse((await s.owner.post(`/api/v1/repos/${ns}`, { slug: 'c', initReadme: true }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    for (const [user, role] of [
      [author, 'DEVELOPER'],
      [reviewer, 'DEVELOPER'],
      [reporter, 'REPORTER'],
      [other, 'DEVELOPER'],
    ] as const) {
      await s.owner.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
    }
    s.author = await session(author);
    s.reviewer = await session(reviewer);
    s.reporter = await session(reporter);
    s.other = await session(other);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('reviewers (§9)', () => {
    it('sets the list: events, detail sidebar, a notification for the reviewer only', async () => {
      const pr = await open('rev/a');
      const res = await s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [reviewer.username, owner.username, reviewer.username] }).expect(200);
      const both = [reviewer.username, owner.username].sort();
      expect(res.body.map((r: { user: { username: string } }) => r.user.username)).toEqual(both);
      const detail = PullRequestDetailSchema.parse((await s.reviewer!.get(`${pulls()}/${pr.number}`).expect(200)).body);
      expect(detail.reviewers.map((r) => [r.user.username, r.requestedBy?.username])).toEqual(both.map((u) => [u, author.username]));
      const list = await notifications('reviewer');
      expect(list.items[0]).toMatchObject({ type: 'pull_request.review_requested', repository: `${ns}/c`, subject: { kind: 'pull_request', number: pr.number, title: 'PR rev/a' }, actor: author.username, readAt: null });
      expect(await unread('author')).toBe(0);

      // same list again: nothing changes; removing one: an event, no notification
      await s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [owner.username, reviewer.username] }).expect(200);
      await s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [reviewer.username] }).expect(200);
      const types = (await timeline(pr.number)).items.filter((i) => i.kind === 'event').map((i) => (i.kind === 'event' ? [i.type, i.metadata.reviewer] : []));
      expect(types[0]).toEqual(['opened', undefined]);
      expect(types.slice(1, 3)).toHaveLength(2);
      expect(types.slice(1, 3)).toEqual(
        expect.arrayContaining([
          ['review_requested', owner.username],
          ['review_requested', reviewer.username],
        ]),
      );
      expect(types.slice(3)).toEqual([['review_request_removed', owner.username]]);
      const audit = await t.prisma.auditLog.findMany({ where: { action: 'pull_request.reviewers_changed', actorId: author.id }, select: { metadata: true }, orderBy: { seq: 'asc' } });
      expect(audit.map((a) => a.metadata)).toEqual([
        expect.objectContaining({ added: expect.arrayContaining(both), removed: [] }),
        expect.objectContaining({ added: [], removed: [owner.username] }),
      ]);
    });

    it('refuses unknown or inactive users, users who may not approve, the author, more than 10 (422 / 400)', async () => {
      const pr = await open('rev/b');
      const put = (usernames: string[]) => s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames });
      expect((await put(['no-such-user']).expect(422)).body).toMatchObject({ message: 'reviewer_not_found', usernames: ['no-such-user'] });
      const suspended = await createUser(t, { status: 'SUSPENDED' });
      expect((await put([suspended.username]).expect(422)).body.message).toBe('reviewer_not_found');
      expect((await put([reporter.username]).expect(422)).body).toMatchObject({ message: 'reviewer_not_allowed', usernames: [reporter.username] });
      const outsider = await createUser(t);
      expect((await put([outsider.username]).expect(422)).body.message).toBe('reviewer_not_allowed');
      const admin = await createUser(t, { role: 'ADMIN' });
      expect((await put([admin.username]).expect(422)).body.message).toBe('reviewer_not_allowed');
      expect((await put([author.username]).expect(422)).body.message).toBe('reviewer_is_author');
      await put(Array.from({ length: 11 }, (_, i) => `user-${i}x`)).expect(400);
      await s.reporter!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [] }).expect(403);
      await s.author!.post(`${pulls()}/${pr.number}/close`).expect(200);
      expect((await put([reviewer.username]).expect(409)).body.message).toBe('pull_request_not_open');
    });
  });

  describe('comments (§10)', () => {
    it('a REPORTER comments; author, reviewers and earlier commenters are notified, never the commenter (F7, F8)', async () => {
      const pr = await open('com/a');
      await s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [reviewer.username] }).expect(200);
      await s.author!.post('/api/v1/notifications/read-all').expect(204);
      await s.reviewer!.post('/api/v1/notifications/read-all').expect(204);

      const first = PullCommentSchema.parse((await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: 'İlk **yorum**' }).expect(201)).body);
      expect(first).toMatchObject({ author: { username: reporter.username }, body: 'İlk **yorum**', deleted: false, editedAt: null, viewer: { canEdit: true, canDelete: true } });
      expect(await unread('author')).toBe(1);
      expect(await unread('reviewer')).toBe(1);
      expect(await unread('reporter')).toBe(0);
      expect(await unread('other')).toBe(0);

      await s.other!.post(`${pulls()}/${pr.number}/comments`, { body: 'ikinci' }).expect(201);
      // the earlier commenter hears about the next comment
      expect((await notifications('reporter')).items).toEqual([expect.objectContaining({ type: 'pull_request.commented', actor: other.username, subject: { kind: 'pull_request', number: pr.number, title: 'PR com/a' } })]);
      expect(await unread('other')).toBe(0);

      const items = (await timeline(pr.number)).items;
      expect(items.map((i) => (i.kind === 'comment' ? `c:${i.author.username}` : i.kind === 'event' ? `e:${i.type}` : `r:${i.state}`))).toEqual([
        'e:opened',
        'e:review_requested',
        `c:${reporter.username}`,
        `c:${other.username}`,
      ]);
    });

    it('only the author edits; the author or repository.settings deletes (soft); a deleted comment is empty', async () => {
      const pr = await open('com/b');
      const c = PullCommentSchema.parse((await s.other!.post(`${pulls()}/${pr.number}/comments`, { body: 'düzelt beni' }).expect(201)).body);
      const url = `${pulls()}/${pr.number}/comments/${c.id}`;
      expect((await s.author!.patch(url, { body: 'x' }).expect(403)).body.message).toBe('insufficient_permission');
      await s.owner!.patch(url, { body: 'x' }).expect(403);
      const edited = PullCommentSchema.parse((await s.other!.patch(url, { body: 'düzeltildi' }).expect(200)).body);
      expect(edited.body).toBe('düzeltildi');
      expect(edited.editedAt).not.toBeNull();
      await s.other!.patch(url, { body: '   ' }).expect(400);

      // the author's view: no edit or delete buttons on someone else's comment
      const seen = (await timeline(pr.number)).items.find((i) => i.kind === 'comment');
      expect(seen).toMatchObject({ viewer: { canEdit: false, canDelete: false } });
      expect((await timeline(pr.number, 'owner')).items.find((i) => i.kind === 'comment')).toMatchObject({ viewer: { canEdit: false, canDelete: true } });

      await s.author!.delete(url).expect(403);
      await s.owner!.delete(url).expect(204);
      const gone = (await timeline(pr.number)).items.find((i) => i.kind === 'comment');
      expect(gone).toMatchObject({ body: '', deleted: true, viewer: { canEdit: false, canDelete: false } });
      const row = await t.prisma.prComment.findUniqueOrThrow({ where: { id: c.id } });
      expect(row.body).toBe('');
      expect((await s.other!.patch(url, { body: 'geri' }).expect(409)).body.message).toBe('comment_deleted');
      await s.other!.delete(url).expect(409);
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.comment_deleted', actorId: owner.id } });
      expect(audit.metadata).toMatchObject({ number: pr.number, comment: c.id, own: false });
      expect(JSON.stringify(audit.metadata)).not.toContain('düzeltildi');

      // own comment
      const mine = PullCommentSchema.parse((await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: 'benim' }).expect(201)).body);
      await s.reporter!.delete(`${pulls()}/${pr.number}/comments/${mine.id}`).expect(204);
      // unknown and malformed ids; a comment id under another pull request
      await s.owner!.delete(`${pulls()}/${pr.number}/comments/00000000-0000-7000-8000-000000000000`).expect(404);
      await s.owner!.delete(`${pulls()}/${pr.number}/comments/nope`).expect(400);
      const elsewhere = await open('com/c');
      await s.owner!.delete(`${pulls()}/${elsewhere.number}/comments/${mine.id}`).expect(404);
    });

    it('strangers see 404; empty and oversized bodies are 400; archived repositories refuse with 403', async () => {
      const pr = await open('com/d');
      const stranger = await session(await createUser(t));
      await stranger.post(`${pulls()}/${pr.number}/comments`, { body: 'hi' }).expect(404);
      await stranger.get(`${pulls()}/${pr.number}/timeline`).expect(404);
      await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: '' }).expect(400);
      await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: 'x'.repeat(65_537) }).expect(400);
      const c = PullCommentSchema.parse((await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: 'önce' }).expect(201)).body);
      await s.owner!.post(`${api()}/archive`).expect(200);
      try {
        await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: 'sonra' }).expect(403);
        await s.reporter!.patch(`${pulls()}/${pr.number}/comments/${c.id}`, { body: 'x' }).expect(403);
        await s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [] }).expect(403);
        expect((await timeline(pr.number, 'reporter')).items.at(-1)).toMatchObject({ kind: 'comment', viewer: { canEdit: false, canDelete: false } });
      } finally {
        await s.owner!.post(`${api()}/unarchive`).expect(200);
      }
    });
  });

  describe('notifications (§11)', () => {
    it('close and merge notify author and reviewers, not the actor', async () => {
      const closed = await open('note/a');
      await s.author!.put(`${pulls()}/${closed.number}/reviewers`, { usernames: [reviewer.username] }).expect(200);
      for (const who of ['author', 'reviewer', 'owner']) await s[who]!.post('/api/v1/notifications/read-all').expect(204);
      await s.owner!.post(`${pulls()}/${closed.number}/close`).expect(200);
      expect((await notifications('author')).items.map((n) => [n.type, n.actor])).toEqual([['pull_request.closed', owner.username]]);
      expect((await notifications('reviewer')).items.map((n) => n.type)).toEqual(['pull_request.closed']);
      expect(await unread('owner')).toBe(0);

      const merged = await open('note/b');
      await s.author!.put(`${pulls()}/${merged.number}/reviewers`, { usernames: [reviewer.username] }).expect(200);
      await s.reviewer!.post(`${pulls()}/${merged.number}/merge`, { method: 'merge', expectedHeadOid: merged.headOid }).expect(200);
      expect((await notifications('author')).items[0]).toMatchObject({ type: 'pull_request.merged', actor: reviewer.username, subject: { number: merged.number } });
      expect((await notifications('reviewer')).items.map((n) => n.type)).not.toContain('pull_request.merged');
    });

    it('read, read-all, pages, someone else’s notification is 404', async () => {
      const before = await unread('reviewer');
      expect(before).toBeGreaterThan(0);
      const [first] = (await notifications('reviewer')).items;
      await s.reviewer!.post(`/api/v1/notifications/${first!.id}/read`).expect(204);
      await s.reviewer!.post(`/api/v1/notifications/${first!.id}/read`).expect(204);
      expect(await unread('reviewer')).toBe(before - 1);
      const all = await notifications('reviewer', 'all');
      expect(all.items.find((n) => n.id === first!.id)!.readAt).not.toBeNull();
      expect(all).toMatchObject({ page: 1, pageSize: 25 });
      await s.author!.post(`/api/v1/notifications/${first!.id}/read`).expect(404);
      await s.reviewer!.post('/api/v1/notifications/not-a-uuid/read').expect(400);
      await s.reviewer!.post('/api/v1/notifications/read-all').expect(204);
      expect(await unread('reviewer')).toBe(0);
      await s.reviewer!.get('/api/v1/notifications?filter=bogus').expect(400);
    });

    it('losing access hides the notifications from list and count; getting it back shows them again (F8)', async () => {
      const pr = await open('note/c');
      await s.author!.put(`${pulls()}/${pr.number}/reviewers`, { usernames: [other.username] }).expect(200);
      await s.reporter!.post(`${pulls()}/${pr.number}/comments`, { body: 'x' }).expect(201);
      const count = await unread('other');
      expect(count).toBeGreaterThanOrEqual(2);
      await s.owner!.delete(`${api()}/collaborators/${other.id}`).expect(204);
      expect(await unread('other')).toBe(0);
      expect((await notifications('other', 'all')).items).toEqual([]);
      expect(await t.prisma.notification.count({ where: { userId: other.id, readAt: null } })).toBe(count);
      await s.owner!.post(`${api()}/collaborators`, { username: other.username, role: 'DEVELOPER' }).expect(201);
      expect(await unread('other')).toBe(count);
    });

    it('a soft-deleted repository hides its notifications; notifications need a session, not a token', async () => {
      const second = RepositorySchema.parse((await s.owner!.post(`/api/v1/repos/${ns}`, { slug: 'gone', initReadme: true }).expect(201)).body);
      await s.owner!.post(`${api('gone')}/collaborators`, { username: author.username, role: 'DEVELOPER' }).expect(201);
      const dir = t.app.get(RepoStorage).pathFor(second.id);
      commitFiles(dir, [{ path: 'x.txt', content: 'x\n' }], { branch: 'x', parent: gitSync(dir, ['rev-parse', 'refs/heads/main']), message: 'x' });
      const pr = PullRequestDetailSchema.parse((await s.author!.post(pulls('gone'), { title: 'x', source: 'x', target: 'main' }).expect(201)).body);
      await s.author!.put(`${pulls('gone')}/${pr.number}/reviewers`, { usernames: [owner.username] }).expect(200);
      await s.owner!.post('/api/v1/notifications/read-all').expect(204);
      await s.author!.post(`${pulls('gone')}/${pr.number}/comments`, { body: 'x' }).expect(201);
      expect(await unread('owner')).toBe(1);
      await s.owner!.delete(api('gone')).expect(204);
      expect(await unread('owner')).toBe(0);

      const token = (await s.owner!.post('/api/v1/auth/tokens', { name: 'n', scopes: ['api:read'], expiresInDays: 1 }).expect(201)).body.token as string;
      const res = await request(t.http).get('/api/v1/notifications').set('Authorization', `Bearer ${token}`);
      expect([401, 403]).toContain(res.status);
    });
  });
});
