import { PullRequestDetailSchema, RepositorySchema, UserProfileSchema, activityToday } from '@tayyar/shared';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, cookie, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Profile and contribution calendar (ADR-047): public fields only, what
 * counts, and above all that activity is counted only in repositories the
 * viewer can read (§4).
 */
describe('User profile (e2e)', () => {
  let t: TestApp;
  let alice: User;
  let carol: User;
  let bob: User;
  let admin: User;
  let app: { id: string; namespaceId: string };
  let secret: { id: string; namespaceId: string };
  const s: Record<string, ReturnType<typeof as>> = {};
  const profile = async (viewer: string, username = alice.username) =>
    UserProfileSchema.parse((await s[viewer]!.get(`/api/v1/users/${username}/profile`).expect(200)).body);

  /** A push as the hook records it (ADR-040); refs as in git.push metadata. */
  const push = (repo: { id: string; namespaceId: string }, transport: string, occurredAt = t.clock.now(), ref = 'refs/heads/main') =>
    t.prisma.auditLog.create({
      data: {
        actorId: alice.id,
        actorUsername: alice.username,
        actorType: 'TOKEN',
        action: 'git.push',
        repositoryId: repo.id,
        namespaceId: repo.namespaceId,
        occurredAt,
        metadata: { transport, refCount: 1, refs: [{ ref, oldOid: '0'.repeat(40), newOid: '1'.repeat(40), forced: false }] },
      },
    });

  beforeAll(async () => {
    t = await createTestApp();
    alice = await createUser(t);
    carol = await createUser(t);
    bob = await createUser(t);
    admin = await createUser(t, { role: 'ADMIN' });
    await t.prisma.namespace.create({ data: { path: alice.username, kind: 'USER', userId: alice.id } });
    for (const [key, user] of [['alice', alice], ['carol', carol], ['bob', bob], ['admin', admin]] as const) s[key] = as(t, await activeSession(t, user));

    const create = async (slug: string) => {
      const repo = RepositorySchema.parse((await s.alice!.post(`/api/v1/repos/${alice.username}`, { slug, initReadme: true }).expect(201)).body);
      return t.prisma.repository.findUniqueOrThrow({ where: { id: repo.id }, select: { id: true, namespaceId: true } });
    };
    app = await create('app');
    secret = await create('secret');
    await s.alice!.post(`/api/v1/repos/${alice.username}/app/collaborators`, { username: carol.username, role: 'DEVELOPER' }).expect(201);

    // In app: two pushes, a pull request opened, commented on, merged; a release.
    await push(app, 'https');
    await push(app, 'ssh', t.clock.now(), 'refs/tags/v0.1.0');
    const gitDir = t.app.get(RepoStorage).pathFor(app.id);
    const main = gitSync(gitDir, ['rev-parse', 'refs/heads/main']);
    commitFiles(gitDir, [{ path: 'README.md', content: '# app\n' }, { path: 'a.txt', content: 'a' }], { branch: 'feature/a', parent: main, message: 'a' });
    const pr = PullRequestDetailSchema.parse((await s.alice!.post(`/api/v1/repos/${alice.username}/app/pulls`, { title: 'Özellik A', source: 'feature/a', target: 'main' }).expect(201)).body);
    await s.alice!.post(`/api/v1/repos/${alice.username}/app/pulls/${pr.number}/comments`, { body: 'not' }).expect(201);
    await s.alice!.post(`/api/v1/repos/${alice.username}/app/pulls/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(200);
    await s.alice!.post(`/api/v1/repos/${alice.username}/app/releases`, { tagName: 'v1.0.0', target: 'main', title: 'Bir' }).expect(201);

    // In secret, which only alice (and ADMIN) can read: one push.
    await push(secret, 'https');
    // Not counted anywhere: older than the calendar, and someone else's work in app.
    await push(app, 'https', new Date(t.clock.now().getTime() - 400 * 86_400_000));
    await s.carol!.post(`/api/v1/repos/${alice.username}/app/pulls/${pr.number}/comments`, { body: 'carol' }).expect(201);
  });

  afterAll(async () => {
    await t.close();
  });

  it('public fields only: no email, role or status', async () => {
    const res = await s.bob!.get(`/api/v1/users/${alice.username}/profile`).expect(200);
    expect(res.body.user).toEqual({ username: alice.username, displayName: alice.displayName, joinedAt: alice.createdAt.toISOString() });
    expect(JSON.stringify(res.body)).not.toContain(alice.email);
    expect(JSON.stringify(res.body)).not.toMatch(/systemRole|status|ACTIVE/);
  });

  it('the owner sees everything: pushes (the web merge is not a push), pull request, comment, merge, release', async () => {
    const p = await profile('alice');
    expect(p.activity.byKind).toEqual({ push: 3, pull_opened: 1, pull_merged: 1, review: 0, comment: 1, release: 1 });
    expect(p.activity.total).toBe(7);
    const today = activityToday(t.clock.now());
    expect(p.activity.to).toBe(today);
    expect(p.activity.days).toEqual([{ date: today, count: 7 }]);
    expect(p.activity.timeZone).toBe('Europe/Istanbul');
    expect(p.recent).toHaveLength(7);
    const pushToTag = p.recent.find((r) => r.kind === 'push' && r.refs.includes('v0.1.0'));
    expect(pushToTag?.repository).toBe(`${alice.username}/app`);
    expect(p.recent.find((r) => r.kind === 'pull_merged')?.pull).toEqual({ number: 1, title: 'Özellik A' });
    expect(p.recent.find((r) => r.kind === 'release')?.refs).toEqual(['v1.0.0']);
  });

  it('a collaborator of app sees only the work in app; the push to secret is neither counted nor listed', async () => {
    const p = await profile('carol');
    expect(p.activity.byKind.push).toBe(2);
    expect(p.activity.total).toBe(6);
    expect(p.recent.every((r) => r.repository === `${alice.username}/app`)).toBe(true);
  });

  it('a user without access sees the profile but no activity, not even a count', async () => {
    const p = await profile('bob');
    expect(p.activity.total).toBe(0);
    expect(p.activity.days).toEqual([]);
    expect(p.recent).toEqual([]);
    expect(Object.values(p.activity.byKind).every((n) => n === 0)).toBe(true);
  });

  it('ADMIN sees all repositories, like the repository list', async () => {
    expect((await profile('admin')).activity.total).toBe(7);
  });

  it("each person's own contributions only: carol's comment is on her profile, not alice's", async () => {
    const p = await profile('alice', carol.username);
    expect(p.activity.byKind.comment).toBe(1);
    expect(p.activity.total).toBe(1);
  });

  it('a deleted repository drops out of every profile (runs last among the counting tests)', async () => {
    await s.alice!.delete(`/api/v1/repos/${alice.username}/secret`).expect(204);
    expect((await profile('admin')).activity.total).toBe(6);
    expect((await profile('alice')).activity.byKind.push).toBe(2);
  });

  it('unknown user 404, malformed username 400, anonymous 401', async () => {
    await s.bob!.get('/api/v1/users/yok-boyle-biri/profile').expect(404);
    await s.bob!.get('/api/v1/users/A_B/profile').expect(400);
    await request(t.http).get(`/api/v1/users/${alice.username}/profile`).expect(401);
    await request(t.http).get(`/api/v1/users/${alice.username}/profile`).set('Cookie', cookie('gecersiz')).expect(401);
  });
});
