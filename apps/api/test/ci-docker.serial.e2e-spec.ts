import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CiLogSchema, CiRunSchema, CommitStatusesSchema, PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import { ApiClient } from '../../runner/src/api-client.js';
import { loadConfig as runnerConfig } from '../../runner/src/config.js';
import { DockerClient } from '../../runner/src/docker.js';
import { Runner } from '../../runner/src/runner.js';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, workdir } from './helpers/git-client.js';

/**
 * The whole CI path with the real runner and real Docker (PHASE_12 plan
 * P12-12, criteria L1-L4): git push → run → runner leases the job, pulls
 * the source, runs the steps in a container → log (secret masked), steps,
 * commit status → required check blocks the merge until a fixing push
 * passes. Only with TAYYAR_DOCKER_TESTS=1 and a local alpine:3 image; jobs use
 * the default bridge network.
 */
const SOCKET = process.env.DOCKER_SOCKET ?? (existsSync('/var/run/docker.sock') ? '/var/run/docker.sock' : `${process.env.HOME}/.docker/run/docker.sock`);

describe.skipIf(process.env.TAYYAR_DOCKER_TESTS !== '1')('CI with the real runner and Docker (e2e)', () => {
  const TOKEN = 'docker-e2e-runner-token-'.padEnd(48, 'z');
  const SECRET = `e2e-${randomBytes(9).toString('hex')}`;
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let pat: string;
  let o: ReturnType<typeof as>;
  let runner: Runner;
  let work: Awaited<ReturnType<typeof workdir>>;
  const api = () => `/api/v1/repos/${ns}/site`;
  const remote = () => `http://${ns}:${pat}@127.0.0.1:${port}/git/${ns}/site.git`;
  const push = async (ref: string) => {
    const res = await git(['push', '--porcelain', remote(), ref], { cwd: work.dir });
    if (res.code !== 0) throw new Error(res.stderr);
  };
  const config = (test: string) =>
    [
      'on: [push, pull_request]',
      'jobs:',
      '  build:',
      '    image: alpine:3',
      '    timeout: 5',
      '    steps:',
      '      - name: Kaynak',
      '        run: ls -a && cat index.html',
      '      - name: Secret',
      '        run: echo "anahtar=$API_KEY"',
      '      - name: Test',
      `        run: ${test}`,
      '',
    ].join('\n');
  /** waits for run `number` to finish and returns it */
  const finished = async (number: number) => {
    for (let i = 0; i < 300; i++) {
      const run = CiRunSchema.parse((await o.get(`${api()}/ci/runs/${number}`).expect(200)).body);
      if (!['queued', 'running'].includes(run.state)) return run;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`run ${number} did not finish`);
  };
  const latestRun = async () => (await t.prisma.ciRun.findFirstOrThrow({ where: { repository: { slug: 'site', namespace: { path: ns } } }, orderBy: { number: 'desc' } })).number;
  const fullLog = async (jobId: string) => {
    let text = '';
    let after = -1;
    for (;;) {
      const page = CiLogSchema.parse((await o.get(`${api()}/ci/jobs/${jobId}/log?after=${after}`).expect(200)).body);
      text += page.chunks.map((c) => c.content).join('');
      if (!page.more) return text;
      after = page.chunks.at(-1)!.seq;
    }
  };

  beforeAll(async () => {
    t = await createTestApp({ CI_RUNNER_TOKEN: TOKEN }, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    // Claims are global: nothing left over from other files may be leased here.
    await t.prisma.ciJob.updateMany({ where: { state: { in: ['QUEUED', 'RUNNING'] } }, data: { state: 'CANCELLED', finishedAt: new Date(), leaseTokenHash: null, leasedUntil: null } });
    await t.prisma.ciAllowedImage.upsert({ where: { pattern: 'alpine:3*' }, create: { pattern: 'alpine:3*', note: 'e2e' }, update: {} });
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    pat = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'site' }).expect(201)).body);
    await o.put(`${api()}/ci/secrets/API_KEY`, { value: SECRET }).expect(201);

    const internalPort = ((t.internal!.getHttpServer() as Server).address() as AddressInfo).port;
    const cfg = runnerConfig({
      TAYYAR_INTERNAL_API: `http://127.0.0.1:${internalPort}`,
      CI_RUNNER_TOKEN: TOKEN,
      CI_RUNNER_NAME: 'e2e-docker',
      CI_JOB_NETWORK: 'bridge',
      CI_RUNNER_POLL_SECONDS: '1',
      CI_JOB_MEMORY_MB: '512',
      CI_JOB_CPUS: '1',
      DOCKER_SOCKET: SOCKET,
    });
    runner = new Runner(new ApiClient(cfg.internalApi, cfg.token), new DockerClient(cfg.dockerSocket), cfg, () => {});
    await runner.start();
    work = await workdir();
  }, 60_000);

  afterAll(async () => {
    await runner?.stop();
    // the allow list is global: leave it as the other suites expect it
    await t?.prisma.ciAllowedImage.deleteMany({ where: { pattern: 'alpine:3*', note: 'e2e' } });
    await t.close();
  });

  it('a push runs the job in a container: source, masked secret, steps and a success status', async () => {
    await work.commit('index.html', '<h1>Tayyar</h1>\n');
    await work.commit('.tayyar/ci.yml', config('test -f index.html'));
    await push('main');
    const run = await finished(await latestRun());
    expect(run).toMatchObject({ state: 'success', event: 'push', branch: 'main' });
    const [job] = run.jobs;
    expect(job!.steps.map((s) => [s.name, s.state, s.exitCode])).toEqual([
      ['Kaynak', 'success', 0],
      ['Secret', 'success', 0],
      ['Test', 'success', 0],
    ]);
    const log = await fullLog(job!.id);
    expect(log).toContain('<h1>Tayyar</h1>');
    expect(log).not.toContain('.git\n');
    expect(log).toContain('anahtar=***');
    expect(log).not.toContain(SECRET);
    const statuses = CommitStatusesSchema.parse((await o.get(`${api()}/commits/${run.sha}/statuses`).expect(200)).body);
    expect(statuses.state).toBe('success');
    expect(statuses.statuses[0]).toMatchObject({ context: 'ci/build', state: 'success' });
    expect(statuses.statuses[0]!.description).toMatch(/^Başarılı · \d+ sn$/);
  }, 120_000);

  it('a required check blocks the merge of a failing pull request until a fixing push passes', async () => {
    await o.post(`${api()}/branch-protections`, { pattern: 'main', requiredApprovals: 0, requiredStatusChecks: ['ci/build'] }).expect(201);
    await git(['checkout', '-b', 'bozuk'], { cwd: work.dir });
    await work.commit('.tayyar/ci.yml', config('echo "test başarısız" && exit 3'));
    await push('bozuk');
    const failedRun = await finished(await latestRun());
    expect(failedRun.state).toBe('failure');
    expect(failedRun.jobs[0]!.steps.at(-1)).toMatchObject({ name: 'Test', state: 'failure', exitCode: 3 });
    expect(await fullLog(failedRun.jobs[0]!.id)).toContain('test başarısız');
    expect(await t.prisma.notification.count({ where: { userId: owner.id, type: 'ci.run_failed' } })).toBe(1);

    const pr = PullRequestDetailSchema.parse((await o.post(`${api()}/pulls`, { title: 'Bozuk', source: 'bozuk', target: 'main' }).expect(201)).body);
    // the push already ran this commit: opening the pull request adds no run
    expect(await latestRun()).toBe(failedRun.number);
    const blocked = await o.post(`${api()}/pulls/${pr.number}/merge`, { method: 'merge', expectedHeadOid: pr.headOid }).expect(409);
    expect(blocked.body).toMatchObject({ message: 'merge_blocked', reasons: ['status_checks'], requirements: { missingChecks: ['ci/build'] } });

    await work.commit('.tayyar/ci.yml', config('exit 0'));
    await push('bozuk');
    const fixed = await finished(await latestRun());
    // one run per commit: the branch push triggers first, the pull request update finds it (ADR-060 §3)
    expect(fixed).toMatchObject({ state: 'success', event: 'push', branch: 'bozuk' });
    expect(await t.prisma.ciRun.count({ where: { sha: fixed.sha } })).toBe(1);
    const head = PullRequestDetailSchema.parse((await o.get(`${api()}/pulls/${pr.number}`).expect(200)).body);
    expect(head.mergeability).toMatchObject({ status: 'mergeable', requirements: { missingChecks: [] } });
    expect(PullRequestDetailSchema.parse((await o.post(`${api()}/pulls/${pr.number}/merge`, { method: 'merge', expectedHeadOid: head.headOid }).expect(200)).body).state).toBe('merged');
  }, 180_000);
});
