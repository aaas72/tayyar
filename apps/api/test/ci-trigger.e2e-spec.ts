import { PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { User } from '../src/generated/prisma/client.js';
import { CiTriggerService } from '../src/modules/ci-trigger/ci-trigger.service.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';

/**
 * CI triggers (PHASE_12 plan P12-04, ADR-060 §2-3, criterion L1): real
 * pushes over HTTPS and pull request actions create runs from the
 * configuration in the pushed commit; one run per commit; waiting runs of a
 * branch are cancelled by a newer commit; configuration errors are shown
 * with their line; only allowed images run.
 */
describe('CI runs start on pushes and pull requests (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let token: string;
  let o: ReturnType<typeof as>;
  let repoId: string;
  let gitDir: string;
  let work: Awaited<ReturnType<typeof workdir>>;

  const SLUG = 'site';
  const remote = () => `http://${ns}:${token}@127.0.0.1:${port}/git/${ns}/${SLUG}.git`;
  const pushOk = async (...refspecs: string[]) => {
    const res = await git(['push', '--porcelain', remote(), ...refspecs], { cwd: work.dir });
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
    return res;
  };
  const local = (args: string[]) => gitOk(args, { cwd: work.dir });
  const config = (body: string) => work.commit('.tayyar/ci.yml', body, 'ci');
  const runs = () =>
    t.prisma.ciRun.findMany({
      where: { repositoryId: repoId },
      orderBy: { number: 'asc' },
      include: { jobs: { include: { steps: { orderBy: { index: 'asc' } } }, orderBy: { name: 'asc' } } },
    });
  const statuses = (sha: string) =>
    t.prisma.commitStatus.findMany({ where: { repositoryId: repoId, sha }, orderBy: [{ createdAt: 'asc' }, { context: 'asc' }] });

  const BUILD = `on:
  push:
    branches: [main, "feature/*"]
  pull_request:
    branches: [main]
jobs:
  build:
    image: node:22
    timeout: 10
    env: { NODE_ENV: test }
    steps:
      - name: Kur
        run: npm ci
      - run: |
          npm run build
          npm test
  lint:
    image: node:22-alpine
    steps: [npm run lint]
`;

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    token = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: SLUG }).expect(201)).body);
    repoId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    work = await workdir();
  });

  afterAll(async () => {
    await t.close();
  });

  it('a repository without .tayyar/ci.yml gets no run', async () => {
    await work.commit('README.md', '# site\n');
    await pushOk('main');
    expect(await runs()).toEqual([]);
  });

  it('a push with a configuration queues a run: jobs, steps, pending statuses linking to the run', async () => {
    const sha = await config(BUILD);
    await pushOk('main');
    const [run] = await runs();
    expect(run).toMatchObject({ number: 1, sha, branch: 'main', event: 'PUSH', state: 'QUEUED', triggeredById: owner.id, configError: null, finishedAt: null });
    expect(run!.jobs.map((j) => ({ name: j.name, image: j.image, timeout: j.timeoutMinutes, env: j.env, state: j.state }))).toEqual([
      { name: 'build', image: 'node:22', timeout: 10, env: { NODE_ENV: 'test' }, state: 'QUEUED' },
      { name: 'lint', image: 'node:22-alpine', timeout: 30, env: {}, state: 'QUEUED' },
    ]);
    expect(run!.jobs[0]!.steps.map((s) => [s.index, s.name, s.script, s.state])).toEqual([
      [0, 'Kur', 'npm ci', 'QUEUED'],
      [1, 'npm run build', 'npm run build\nnpm test\n', 'QUEUED'],
    ]);
    expect((await statuses(sha)).map((s) => [s.context, s.state, s.description, s.targetUrl])).toEqual([
      ['ci/build', 'PENDING', 'Sırada', `/${ns}/${SLUG}/ci/runs/1`],
      ['ci/lint', 'PENDING', 'Sırada', `/${ns}/${SLUG}/ci/runs/1`],
    ]);
  });

  it('a branch the push trigger does not name gets no run; the same commit on another branch gets no second run', async () => {
    await local(['checkout', '-q', '-b', 'deneme']);
    await work.commit('x.txt', '1');
    await pushOk('deneme');
    await local(['checkout', '-q', 'main']);
    await pushOk('main:feature/same');
    expect((await runs()).length).toBe(1);
  });

  it('a newer commit cancels the waiting run of the branch; its statuses say why', async () => {
    const [first] = await runs();
    const next = await work.commit('index.html', '<h1>1</h1>');
    await pushOk('main');
    const all = await runs();
    expect(all.map((r) => [r.number, r.state])).toEqual([
      [1, 'CANCELLED'],
      [2, 'QUEUED'],
    ]);
    expect(all[0]!.finishedAt).not.toBeNull();
    expect(all[0]!.jobs.every((j) => j.state === 'CANCELLED' && j.steps.every((s) => s.state === 'SKIPPED'))).toBe(true);
    const latest = (await statuses(first!.sha)).slice(-2);
    expect(latest.map((s) => [s.context, s.state, s.description])).toEqual([
      ['ci/build', 'ERROR', 'İptal edildi: dala yeni commit geldi'],
      ['ci/lint', 'ERROR', 'İptal edildi: dala yeni commit geldi'],
    ]);
    expect(all[1]!.sha).toBe(next);
  });

  it('a running run is not cancelled by a newer commit', async () => {
    const [, second] = await runs();
    await t.prisma.ciRun.update({ where: { id: second!.id }, data: { state: 'RUNNING', startedAt: new Date() } });
    await work.commit('index.html', '<h1>2</h1>');
    await pushOk('main');
    expect((await runs()).map((r) => [r.number, r.state])).toEqual([
      [1, 'CANCELLED'],
      [2, 'RUNNING'],
      [3, 'QUEUED'],
    ]);
  });

  it('a broken configuration makes a failed run with the line, and one error status', async () => {
    const sha = await config('jobs:\n  build:\n    image: node:22\n    steps:\n      - uses: actions/checkout@v4\n');
    await pushOk('main');
    const run = (await runs()).at(-1)!;
    expect(run).toMatchObject({ sha, state: 'FAILURE', jobs: [] });
    expect(run).toMatchObject({ configError: 'ci_config_unknown_key', configErrorParams: { line: 5, key: 'uses' } });
    expect(run.finishedAt).not.toBeNull();
    expect((await statuses(sha)).map((s) => [s.context, s.state, s.description])).toEqual([['ci', 'ERROR', 'CI yapılandırması hatalı']]);
  });

  it('an image that is not on the allow list is a configuration error that says what is allowed', async () => {
    await config('jobs:\n  build:\n    image: ubuntu:24.04\n    steps: [make]\n');
    await pushOk('main');
    const run = (await runs()).at(-1)!;
    expect(run.state).toBe('FAILURE');
    expect(run).toMatchObject({ configError: 'ci_config_image_refused', configErrorParams: { job: 'build', image: 'ubuntu:24.04', allowed: expect.stringContaining('node:20*') } });
  });

  it('pull_request only: pushes start nothing; opening, updating and reopening the pull request do', async () => {
    await config('on:\n  pull_request:\n    branches: [main]\njobs:\n  test:\n    image: python:3.13-slim\n    steps: [pytest]\n');
    await pushOk('main');
    const before = (await runs()).length;
    await local(['checkout', '-q', '-b', 'feature/pr']);
    const head = await work.commit('app.py', 'print(1)\n');
    await pushOk('feature/pr');
    expect((await runs()).length).toBe(before);

    const pr = PullRequestDetailSchema.parse((await o.post(`/api/v1/repos/${ns}/${SLUG}/pulls`, { title: 'PR', source: 'feature/pr', target: 'main' }).expect(201)).body);
    let all = await runs();
    expect(all.length).toBe(before + 1);
    const opened = all.at(-1)!;
    expect(opened).toMatchObject({ sha: head, branch: 'feature/pr', event: 'PULL_REQUEST', state: 'QUEUED' });
    expect(opened.pullRequestId).not.toBeNull();
    expect(opened.jobs.map((j) => j.image)).toEqual(['python:3.13-slim']);

    const updated = await work.commit('app.py', 'print(2)\n');
    await pushOk('feature/pr');
    all = await runs();
    expect(all.at(-1)).toMatchObject({ sha: updated, event: 'PULL_REQUEST', pullRequestId: opened.pullRequestId });
    expect(all.at(-2)!.state).toBe('CANCELLED');

    await o.post(`/api/v1/repos/${ns}/${SLUG}/pulls/${pr.number}/close`, {}).expect(200);
    const whileClosed = await work.commit('app.py', 'print(3)\n');
    await pushOk('feature/pr');
    expect((await runs()).length).toBe(all.length);
    await o.post(`/api/v1/repos/${ns}/${SLUG}/pulls/${pr.number}/reopen`, {}).expect(200);
    expect((await runs()).at(-1)).toMatchObject({ sha: whileClosed, event: 'PULL_REQUEST' });
    await local(['checkout', '-q', 'main']);
  }, 30_000); // several real git pushes and a pull request round trip: slower next to the other files

  it('no run survives a rolled-back transaction', async () => {
    await local(['checkout', '-q', '-b', 'feature/rollback']);
    const sha = await work.commit('rb.txt', 'x');
    await pushOk('feature/rollback');
    const pr = await t.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repoId } });
    const ci = t.app.get(CiTriggerService);
    const before = (await runs()).length;
    await expect(
      t.prisma.$transaction(async (tx) => {
        const n = await ci.pullRequest(tx, { repositoryId: repoId, fullName: `${ns}/${SLUG}`, gitDir }, { id: pr.id, sourceBranch: 'feature/rollback', targetBranch: 'main', headSha: sha }, owner.id);
        expect(n).toBeGreaterThan(0);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect((await runs()).length).toBe(before);
    expect(await statuses(sha)).toEqual([]);
    await local(['checkout', '-q', 'main']);
  });
});
