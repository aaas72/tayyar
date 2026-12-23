import { PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { gitSync } from './helpers/git-fixture.js';

/**
 * RefUpdates (PHASE_6 plan P6-06, ADR-042 §4, criterion F3): real pushes
 * over HTTPS and the branch API move pull requests: new head, merge base,
 * refs/pull/<n>/head, `pushed` events with the force flag, merge detected
 * from a direct push to the target, deleted and restored branches.
 */
describe('pull requests follow pushed branches (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let token: string;
  let o: ReturnType<typeof as>;
  let gitDir: string;
  let work: Awaited<ReturnType<typeof workdir>>;

  const remote = () => `http://${ns}:${token}@127.0.0.1:${port}/git/${ns}/flow.git`;
  const api = () => `/api/v1/repos/${ns}/flow`;
  const push = (...refspecs: string[]) => git(['push', '--porcelain', remote(), ...refspecs], { cwd: work.dir });
  const pushOk = async (...refspecs: string[]) => {
    const res = await push(...refspecs);
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
    return res;
  };
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const pullRef = (n: number) => gitSync(gitDir, ['rev-parse', '--verify', '--quiet', `refs/pull/${n}/head`]);
  const detail = async (n: number) => PullRequestDetailSchema.parse((await o.get(`${api()}/pulls/${n}`).expect(200)).body);
  const events = async (n: number) =>
    (await t.prisma.pullRequestEvent.findMany({ where: { pullRequest: { number: n, repository: { slug: 'flow', namespace: { path: ns } } } }, orderBy: { createdAt: 'asc' } })).map(
      (e): Record<string, unknown> => ({ type: e.type, actorId: e.actorId, ...(e.metadata as object) }),
    );
  const open = async (source: string, target = 'main') =>
    PullRequestDetailSchema.parse((await o.post(`${api()}/pulls`, { title: `${source} → ${target}`, source, target }).expect(201)).body);

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    token = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'flow' }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    work = await workdir();
    await work.commit('README.md', '# flow\n');
    await pushOk('main');
  });

  afterAll(async () => {
    await t.close();
  });

  it('a push to the source updates head, base and refs/pull/<n>/head, with a pushed event and a note to the pusher', async () => {
    await local(['checkout', '-q', '-b', 'feature/a']);
    const first = await work.commit('a.txt', 'a1');
    await pushOk('feature/a');
    const pr = await open('feature/a');
    expect(pr.headOid).toBe(first);

    const second = await work.commit('a.txt', 'a2');
    const res = await pushOk('feature/a');
    expect(res.stderr).toContain(`remote: Tayyar: pull request #${pr.number} updated.`);
    const after = await detail(pr.number);
    expect(after).toMatchObject({ state: 'open', headOid: second, commitCount: 2 });
    expect(pullRef(pr.number)).toBe(second);
    expect(await events(pr.number)).toEqual([
      expect.objectContaining({ type: 'opened' }),
      { type: 'pushed', actorId: owner.id, before: first, after: second, forced: false },
    ]);
  });

  it('a force push is marked as forced', async () => {
    const before = await local(['rev-parse', 'HEAD']);
    await local(['commit', '-q', '--amend', '-m', 'rewritten']);
    const rewritten = await local(['rev-parse', 'HEAD']);
    await pushOk('+feature/a');
    const pr = await detail(1);
    expect(pr.headOid).toBe(rewritten);
    expect((await events(1)).at(-1)).toEqual({ type: 'pushed', actorId: owner.id, before, after: rewritten, forced: true });
  });

  it('a direct push of the head into the target merges the pull request, by the pusher, without a method (F3)', async () => {
    const head = (await detail(1)).headOid;
    await local(['checkout', '-q', 'main']);
    await local(['merge', '-q', '--no-ff', '-m', 'merge by hand', 'feature/a']);
    const res = await pushOk('main');
    expect(res.stderr).toContain('remote: Tayyar: pull request #1 merged.');
    const pr = await detail(1);
    expect(pr).toMatchObject({ state: 'merged', mergeMethod: null, mergeCommitOid: null, mergedBy: { username: owner.username }, headOid: head });
    expect(pr.mergedAt).not.toBeNull();
    expect(pr.viewer.canReopen).toBe(false);
    expect((await events(1)).at(-1)).toMatchObject({ type: 'merged', actorId: owner.id, via: 'push', head });
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'pull_request.merged', actorId: owner.id } });
    expect(audit).toMatchObject({ actorType: 'TOKEN', targetType: 'pull_request' });
    expect(audit.metadata).toMatchObject({ number: 1, via: 'push', transport: 'https' });
    // the merged pull request no longer follows its branch
    await local(['checkout', '-q', 'feature/a']);
    await work.commit('a.txt', 'after merge');
    const later = await pushOk('feature/a');
    expect(later.stderr).not.toContain('pull request #1');
    expect((await detail(1)).headOid).toBe(head);
  });

  it('a push that moves source and target together updates and then merges', async () => {
    await local(['checkout', '-q', 'main']);
    await local(['checkout', '-q', '-b', 'feature/b']);
    await work.commit('b.txt', 'b1');
    await pushOk('feature/b');
    const pr = await open('feature/b');
    const next = await work.commit('b.txt', 'b2');
    await local(['checkout', '-q', 'main']);
    await local(['merge', '-q', '--ff-only', 'feature/b']);
    const res = await pushOk('main', 'feature/b');
    expect(res.stderr).toContain(`pull request #${pr.number} updated.`);
    expect(res.stderr).toContain(`pull request #${pr.number} merged.`);
    expect(await detail(pr.number)).toMatchObject({ state: 'merged', headOid: next });
    expect((await events(pr.number)).map((e) => e.type)).toEqual(['opened', 'pushed', 'merged']);
  });

  it('deleting and pushing the source again: branch_deleted, then branch_restored and pushed', async () => {
    await local(['checkout', '-q', '-b', 'feature/c']);
    const c1 = await work.commit('c.txt', 'c1');
    await pushOk('feature/c');
    const pr = await open('feature/c');
    await pushOk(':feature/c');
    let view = await detail(pr.number);
    expect(view).toMatchObject({ state: 'open', sourceExists: false, headOid: c1 });
    expect(pullRef(pr.number)).toBe(c1);
    const c2 = await work.commit('c.txt', 'c2');
    await pushOk('feature/c');
    view = await detail(pr.number);
    expect(view).toMatchObject({ sourceExists: true, headOid: c2 });
    expect((await events(pr.number)).slice(1)).toEqual([
      { type: 'branch_deleted', actorId: owner.id, branch: 'feature/c', role: 'source', oid: c1 },
      { type: 'branch_restored', actorId: owner.id, branch: 'feature/c', role: 'source', oid: c2 },
      { type: 'pushed', actorId: owner.id, before: c1, after: c2, forced: false },
    ]);
  });

  it('the branch API reaches pull requests too: delete and recreate the source, delete the target', async () => {
    const pr = await detail(3);
    const head = pr.headOid;
    await o.delete(`${api()}/branches/feature/c`).expect(204);
    await o.post(`${api()}/branches`, { name: 'feature/c', from: head }).expect(201);
    const types = (await events(3)).slice(-2).map((e) => [e.type, e.role]);
    expect(types).toEqual([
      ['branch_deleted', 'source'],
      ['branch_restored', 'source'],
    ]);

    await o.post(`${api()}/branches`, { name: 'release', from: 'main' }).expect(201);
    await local(['fetch', '-q', remote(), 'release:release']);
    await local(['checkout', '-q', '-b', 'hotfix', 'release']);
    await work.commit('h.txt', 'h');
    await pushOk('hotfix');
    const fix = await open('hotfix', 'release');
    await o.delete(`${api()}/branches/release`).expect(204);
    const view = await detail(fix.number);
    expect(view).toMatchObject({ state: 'open', targetExists: false });
    expect((await events(fix.number)).at(-1)).toMatchObject({ type: 'branch_deleted', branch: 'release', role: 'target' });
  });

  it('pushes that touch no pull request change nothing', async () => {
    const mine = { pullRequest: { repository: { slug: 'flow', namespace: { path: ns } } } };
    const before = await t.prisma.pullRequestEvent.count({ where: mine });
    await local(['checkout', '-q', '-b', 'unrelated', 'main']);
    await work.commit('u.txt', 'u');
    const res = await pushOk('unrelated');
    expect(res.stderr).not.toContain('pull request');
    expect(await t.prisma.pullRequestEvent.count({ where: mine })).toBe(before);
  });
});
