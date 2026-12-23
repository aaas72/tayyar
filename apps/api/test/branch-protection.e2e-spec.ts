import { BranchListSchema, BranchProtectionSchema, RepositorySchema } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { gitSync } from './helpers/git-fixture.js';

/**
 * Branch protection (PHASE_7 plan P7-03/P7-04, ADR-043 §1-5, criteria G1-G3):
 * the rule API with its permissions and audit, and the rules enforced on
 * real pushes over HTTPS and on the branch API. Nobody bypasses a rule,
 * not even the owner.
 */
describe('branch protection (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let gitDir: string;
  const people: Record<'owner' | 'maintainer' | 'developer' | 'reporter', { user: User; s: ReturnType<typeof as>; token: string }> = {} as never;
  let work: Awaited<ReturnType<typeof workdir>>;

  const api = () => `/api/v1/repos/${ns}/guard`;
  const remote = (who: keyof typeof people) => `http://${people[who].user.username}:${people[who].token}@127.0.0.1:${port}/git/${ns}/guard.git`;
  const push = (who: keyof typeof people, ...refspecs: string[]) => git(['push', '--porcelain', remote(who), ...refspecs], { cwd: work.dir });
  const pushOk = async (who: keyof typeof people, ...refspecs: string[]) => {
    const res = await push(who, ...refspecs);
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
    return res;
  };
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const oid = (branch: string): string | null => {
    try {
      return gitSync(gitDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]);
    } catch {
      return null;
    }
  };
  const rule = async (body: Record<string, unknown>) => BranchProtectionSchema.parse((await people.maintainer.s.post(`${api()}/branch-protections`, body).expect(201)).body);
  const dropRules = async () => {
    await t.prisma.protectedBranch.deleteMany({ where: { repository: { slug: 'guard', namespace: { path: ns } } } });
  };

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const os = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await os.post(`/api/v1/repos/${ns}`, { slug: 'guard' }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    for (const [key, role] of [
      ['owner', null],
      ['maintainer', 'MAINTAINER'],
      ['developer', 'DEVELOPER'],
      ['reporter', 'REPORTER'],
    ] as const) {
      const user = key === 'owner' ? owner : await createUser(t);
      if (role) await os.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
      const s = key === 'owner' ? os : as(t, await activeSession(t, user));
      const token = (await s.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
      people[key] = { user, s, token };
    }
    work = await workdir();
    await work.commit('README.md', '# guard\n');
    await pushOk('owner', 'main', 'main:release/1', 'main:dev/a/b');
  });

  afterAll(async () => {
    await t.close();
  });

  describe('rule API (G1)', () => {
    afterEach(dropRules);

    it('a MAINTAINER creates a rule with the ADR-043 defaults; the audit has the values', async () => {
      const created = await rule({ pattern: 'release/*' });
      expect(created).toMatchObject({
        pattern: 'release/*',
        requirePullRequest: true,
        requiredApprovals: 1,
        dismissStaleApprovals: true,
        blockOnChangesRequested: true,
        allowForcePush: false,
        allowDeletion: false,
        pushMinRole: 'MAINTAINER',
        mergeMinRole: 'DEVELOPER',
        matchingBranches: 1,
        createdBy: people.maintainer.user.username,
      });
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'branch_protection.created', actorId: people.maintainer.user.id } });
      expect(audit.metadata).toMatchObject({ pattern: 'release/*', after: { requirePullRequest: true, pushMinRole: 'MAINTAINER' } });
    });

    it('updates only what is sent and audits old and new values; deletes', async () => {
      const created = await rule({ pattern: 'main' });
      const updated = BranchProtectionSchema.parse(
        (await people.maintainer.s.patch(`${api()}/branch-protections/${created.id}`, { requiredApprovals: 2, allowDeletion: true }).expect(200)).body,
      );
      expect(updated).toMatchObject({ requiredApprovals: 2, allowDeletion: true, requirePullRequest: true });
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'branch_protection.updated' }, orderBy: { seq: 'desc' } });
      expect(audit.metadata).toMatchObject({ before: { requiredApprovals: 1, allowDeletion: false }, after: { requiredApprovals: 2, allowDeletion: true } });
      await people.maintainer.s.delete(`${api()}/branch-protections/${created.id}`).expect(204);
      expect(await t.prisma.auditLog.count({ where: { action: 'branch_protection.deleted', metadata: { path: ['rule'], equals: created.id } } })).toBe(1);
      await people.maintainer.s.delete(`${api()}/branch-protections/${created.id}`).expect(404);
    });

    it('everyone who reads sees the rules; only MAINTAINER and up change them; ADMIN gets no override', async () => {
      const created = await rule({ pattern: 'main' });
      const listed = (await people.reporter.s.get(`${api()}/branch-protections`).expect(200)).body;
      expect(listed.rules.map((r: { pattern: string }) => r.pattern)).toEqual(['main']);
      await people.developer.s.post(`${api()}/branch-protections`, { pattern: 'x' }).expect(403);
      await people.reporter.s.patch(`${api()}/branch-protections/${created.id}`, { allowDeletion: true }).expect(403);
      await people.developer.s.delete(`${api()}/branch-protections/${created.id}`).expect(403);
      const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
      await admin.get(`${api()}/branch-protections`).expect(200);
      await admin.post(`${api()}/branch-protections`, { pattern: 'x' }).expect(403);
      await admin.post(`${api()}/branch-protections`, { pattern: 'x', reason: 'acil' }).expect(403);
      const stranger = as(t, await activeSession(t, await createUser(t)));
      await stranger.get(`${api()}/branch-protections`).expect(404);
      await people.owner.s.post(`${api()}/branch-protections`, { pattern: 'owner/*' }).expect(201);
    });

    it('refuses a duplicate pattern, invalid values, unknown fields and the 51st rule', async () => {
      await rule({ pattern: 'main' });
      expect((await people.maintainer.s.post(`${api()}/branch-protections`, { pattern: 'main' }).expect(409)).body.message).toBe('pattern_exists');
      for (const body of [{ pattern: 'a..b' }, { pattern: '***' }, { pattern: 'x', requiredApprovals: 11 }, { pattern: 'x', pushMinRole: 'REPORTER' }, { pattern: 'x', bypass: true }]) {
        await people.maintainer.s.post(`${api()}/branch-protections`, body).expect(400);
      }
      const repositoryId = (await t.prisma.repository.findFirstOrThrow({ where: { slug: 'guard', namespace: { path: ns } } })).id;
      await t.prisma.protectedBranch.createMany({ data: Array.from({ length: 49 }, (_, i) => ({ repositoryId, pattern: `bulk/${i}`, createdById: owner.id })) });
      expect((await people.maintainer.s.post(`${api()}/branch-protections`, { pattern: 'one-more' }).expect(422)).body.message).toBe('too_many_rules');
    });

    it('an archived repository refuses rule changes', async () => {
      const created = await rule({ pattern: 'main' });
      await people.owner.s.post(`${api()}/archive`).expect(200);
      try {
        await people.maintainer.s.post(`${api()}/branch-protections`, { pattern: 'x' }).expect(403);
        await people.maintainer.s.patch(`${api()}/branch-protections/${created.id}`, { allowDeletion: true }).expect(403);
        await people.maintainer.s.get(`${api()}/branch-protections`).expect(200);
      } finally {
        await people.owner.s.post(`${api()}/unarchive`).expect(200);
      }
    });

    it('branch list marks protected branches', async () => {
      await rule({ pattern: 'release/**' });
      const list = BranchListSchema.parse((await people.reporter.s.get(`${api()}/branches`).expect(200)).body);
      expect(Object.fromEntries(list.branches.map((b) => [b.name, b.protected]))).toEqual({ main: false, 'release/1': true, 'dev/a/b': false });
    });
  });

  describe('pushes over HTTPS (G2)', () => {
    afterEach(dropRules);

    it('defaults: no direct push, no force push, no deletion, not even for the owner; refused pushes are audited', async () => {
      await rule({ pattern: 'main' });
      await rule({ pattern: 'release/*' });
      const main = oid('main')!;
      await local(['checkout', '-q', 'main']);
      await work.commit('direct.txt', 'direct');
      let res = await push('owner', 'main');
      expect(res.code).not.toBe(0);
      expect(res.stderr).toContain('remote: Tayyar: refs/heads/main: protected branch, changes must go through a pull request.');
      expect(oid('main')).toBe(main);

      await local(['reset', '-q', '--hard', main]);
      await local(['commit', '-q', '--amend', '-m', 'rewritten']);
      res = await push('owner', '+main');
      expect(res.stderr).toContain('refs/heads/main: protected branch, force push is not allowed.');

      res = await push('owner', ':release/1');
      expect(res.stderr).toContain('refs/heads/release/1: protected branch, it cannot be deleted.');
      expect(oid('release/1')).not.toBeNull();

      const rejected = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push.rejected', actorId: owner.id }, orderBy: { seq: 'desc' } });
      expect(rejected.metadata).toMatchObject({ reason: 'branch_protection', refs: ['refs/heads/release/1'] });
      await local(['reset', '-q', '--hard', main]);
    });

    it('creating a protected branch needs the push role; the pull request rule does not stop it', async () => {
      await rule({ pattern: 'release/*' });
      let res = await push('developer', 'main:release/2');
      expect(res.stderr).toContain('refs/heads/release/2: protected branch, pushing needs the Maintainer role.');
      expect(oid('release/2')).toBeNull();
      res = await push('maintainer', 'main:release/2');
      expect(res.code).toBe(0);
      await rule({ pattern: 'release/2', pushMinRole: 'OWNER', allowDeletion: true });
      // release/* (no deletion) still covers release/2: the strictest value wins.
      expect((await push('owner', ':release/2')).stderr).toContain('it cannot be deleted.');
      await t.prisma.protectedBranch.deleteMany({ where: { pattern: 'release/*', repository: { slug: 'guard', namespace: { path: ns } } } });
      expect((await push('maintainer', ':release/2')).stderr).toContain('pushing needs the Owner role.');
      await pushOk('owner', ':release/2');
    });

    it('without the pull request rule, the push role decides; force push needs allowForcePush', async () => {
      await rule({ pattern: 'dev/**', requirePullRequest: false, pushMinRole: 'DEVELOPER' });
      await local(['checkout', '-q', '-B', 'dev', oid('dev/a/b')!]);
      await work.commit('dev.txt', 'one');
      await pushOk('developer', 'dev:dev/a/b');
      expect((await push('reporter', 'dev:dev/a/b')).code).not.toBe(0);

      await local(['commit', '-q', '--amend', '-m', 'rewritten']);
      expect((await push('developer', '+dev:dev/a/b')).stderr).toContain('force push is not allowed.');
      const id = (await people.maintainer.s.get(`${api()}/branch-protections`).expect(200)).body.rules[0].id as string;
      await people.maintainer.s.patch(`${api()}/branch-protections/${id}`, { allowForcePush: true }).expect(200);
      await pushOk('developer', '+dev:dev/a/b');
      expect(oid('dev/a/b')).toBe(await local(['rev-parse', 'HEAD']));
    });

    it('rules combine: a loose catch-all rule does not loosen a strict one', async () => {
      await rule({ pattern: '**', requirePullRequest: false, allowForcePush: true, allowDeletion: true, pushMinRole: 'DEVELOPER' });
      await rule({ pattern: 'release/*' });
      expect((await push('owner', ':release/1')).stderr).toContain('it cannot be deleted.');
      await pushOk('developer', 'main:feature/free');
      await pushOk('developer', ':feature/free');
    });

    it('a push touching a protected branch is refused as a whole; unprotected branches are untouched by rules', async () => {
      await rule({ pattern: 'main' });
      await local(['checkout', '-q', 'main']);
      await local(['reset', '-q', '--hard', oid('main')!]);
      await work.commit('both.txt', 'both');
      const res = await push('owner', 'main', 'main:feature/both');
      expect(res.code).not.toBe(0);
      expect(oid('feature/both')).toBeNull();
      await pushOk('developer', 'main:feature/both');
      await local(['commit', '-q', '--amend', '-m', 'again']);
      await pushOk('developer', '+main:feature/both');
      await local(['reset', '-q', '--hard', oid('main')!]);
    });

    it('removing the rule (audited) is the way to push directly', async () => {
      const created = await rule({ pattern: 'main' });
      await local(['checkout', '-q', 'main']);
      await local(['reset', '-q', '--hard', oid('main')!]);
      const next = await work.commit('after.txt', 'after');
      expect((await push('owner', 'main')).code).not.toBe(0);
      await people.maintainer.s.delete(`${api()}/branch-protections/${created.id}`).expect(204);
      await pushOk('owner', 'main');
      expect(oid('main')).toBe(next);
    });
  });

  describe('branch API (G3)', () => {
    afterEach(dropRules);

    it('deleting a protected branch is refused with the reason; allowDeletion still needs the push role', async () => {
      await rule({ pattern: 'release/*' });
      const res = await people.owner.s.delete(`${api()}/branches/release/1`).expect(403);
      expect(res.body).toMatchObject({ message: 'branch_protected', reason: 'deletion', patterns: ['release/*'] });
      const id = (await people.maintainer.s.get(`${api()}/branch-protections`).expect(200)).body.rules[0].id as string;
      await people.maintainer.s.patch(`${api()}/branch-protections/${id}`, { allowDeletion: true }).expect(200);
      expect((await people.developer.s.delete(`${api()}/branches/release/1`).expect(403)).body.reason).toBe('push_role');
      await people.maintainer.s.post(`${api()}/branches`, { name: 'release/9', from: 'main' }).expect(201);
      await people.maintainer.s.delete(`${api()}/branches/release/9`).expect(204);
    });

    it('a Developer who may push and delete cannot delete the branch and re-create it past the pull request rule (G4)', async () => {
      await pushOk('owner', 'main:release/4');
      await rule({ pattern: 'release/4', pushMinRole: 'DEVELOPER', allowDeletion: true });
      const before = oid('release/4');
      await pushOk('developer', ':release/4');
      await work.commit('sneaked.txt', 'no review\n', 'sneaked in');
      const res = await push('developer', 'HEAD:release/4');
      expect(res.code).not.toBe(0);
      expect(res.stderr).toContain('refs/heads/release/4: protected branch, changes must go through a pull request; only a Maintainer can create it.');
      expect(oid('release/4')).toBeNull();
      expect((await people.developer.s.post(`${api()}/branches`, { name: 'release/4', from: 'main' }).expect(403)).body.reason).toBe('creation');
      await pushOk('maintainer', `${before}:refs/heads/release/4`);
      await local(['reset', '-q', '--hard', 'HEAD~1']);
    });

    it('creating a protected branch needs the push role; the created branch is marked protected', async () => {
      await rule({ pattern: 'release/*' });
      expect((await people.developer.s.post(`${api()}/branches`, { name: 'release/3', from: 'main' }).expect(403)).body.reason).toBe('push_role');
      const created = (await people.maintainer.s.post(`${api()}/branches`, { name: 'release/3', from: 'main' }).expect(201)).body;
      expect(created).toMatchObject({ name: 'release/3', protected: true });
      const plain = (await people.developer.s.post(`${api()}/branches`, { name: 'topic/3', from: 'main' }).expect(201)).body;
      expect(plain.protected).toBe(false);
    });
  });
});
