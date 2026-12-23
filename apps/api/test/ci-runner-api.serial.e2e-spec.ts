import { CI_LEASE_HEADER, CI_LOG_MAX_BYTES, CiClaimResponseSchema, RepositorySchema, type CiLease } from '@tayyar/shared';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { CiRunnerService } from '../src/modules/ci/ci-runner.service.js';
import { encryptCiSecret } from '../src/modules/ci/ci-secret-crypto.js';
import { APP_CONFIG } from '../src/core/config/config.module.js';
import type { AppConfig } from '../src/core/config/env.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, workdir } from './helpers/git-client.js';

/**
 * The runner's internal API (PHASE_12 plan P12-05, ADR-060 §4-5, §8, §12,
 * criteria L3, L4): runner token, leases with SKIP LOCKED, the commit as a
 * tar, masked and size-limited logs, step and job results with commit
 * statuses, cancellation through heartbeats, the sweep for lost runners.
 * A fake runner talks to the real internal listener. Claims are global, so
 * this file runs alone after the others (vitest.config.e2e.ts) and first
 * cancels the jobs other files (or earlier runs) left queued or running.
 */
describe('CI runner API (e2e)', () => {
  const TOKEN = 'runner-token-'.padEnd(48, 'x');
  const SECRET = 'super-secret-value-42';
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let pat: string;
  let repoId: string;
  let work: Awaited<ReturnType<typeof workdir>>;
  let n = 0;

  const internal = () => request(t.internal!.getHttpServer());
  const runner = { name: 'runner-1', version: '0.1.0', maxJobs: 2 };
  const claim = async (name = 'runner-1') =>
    CiClaimResponseSchema.parse((await internal().post('/internal/ci/claim').set('Authorization', `Bearer ${TOKEN}`).send({ runner: { ...runner, name } }).expect(200)).body).job;
  const call = (method: 'get' | 'post', path: string, lease: string) =>
    internal()[method](path).set('Authorization', `Bearer ${TOKEN}`).set(CI_LEASE_HEADER, lease);
  const remote = () => `http://${ns}:${pat}@127.0.0.1:${port}/git/${ns}/app.git`;
  /** a new commit on main, so a new run */
  const push = async () => {
    await work.commit('index.html', `<h1>${++n}</h1>`);
    const res = await git(['push', '--porcelain', remote(), 'main'], { cwd: work.dir });
    if (res.code !== 0) throw new Error(res.stderr);
  };
  const job = (id: string) => t.prisma.ciJob.findUniqueOrThrow({ where: { id }, include: { steps: { orderBy: { index: 'asc' } }, run: true } });
  const lastStatus = async (id: string) => (await t.prisma.commitStatus.findMany({ where: { ciJobId: id }, orderBy: { createdAt: 'desc' }, take: 1 }))[0]!;
  beforeAll(async () => {
    t = await createTestApp({ CI_RUNNER_TOKEN: TOKEN }, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const o = as(t, await activeSession(t, owner));
    pat = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    repoId = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'app' }).expect(201)).body).id;
    const config = t.app.get<AppConfig>(APP_CONFIG);
    await t.prisma.ciSecret.create({ data: { repositoryId: repoId, name: 'API_KEY', updatedById: owner.id, ...encryptCiSecret(config, repoId, 'API_KEY', SECRET) } });
    await t.prisma.ciJob.updateMany({ where: { state: { in: ['QUEUED', 'RUNNING'] } }, data: { state: 'CANCELLED', finishedAt: new Date(), leaseTokenHash: null, leasedUntil: null } });
    work = await workdir();
    await work.commit('.tayyar/ci.yml', 'jobs:\n  build:\n    image: node:22\n    timeout: 5\n    env: { NODE_ENV: test }\n    steps:\n      - name: Kur\n        run: npm ci\n      - run: npm test\n  lint:\n    image: node:22\n    steps: [npm run lint]\n');
  });

  afterAll(async () => {
    await t.close();
  });

  it('refuses a missing or wrong runner token', async () => {
    await internal().post('/internal/ci/claim').send({ runner }).expect(401);
    await internal().post('/internal/ci/claim').set('Authorization', `Bearer ${TOKEN.replace('x', 'y')}`).send({ runner }).expect(401);
    await internal().post('/internal/ci/claim').set('Authorization', `Bearer ${TOKEN}`).send({ runner: { ...runner, name: 'a b' } }).expect(400);
  });

  it('leases each job once, oldest first; the lease carries env, secrets and TAYYAR_* values', async () => {
    await push();
    const [a, b] = await Promise.all([claim('runner-1'), claim('runner-2')]);
    expect(await claim()).toBeNull();
    expect(new Set([a!.name, b!.name])).toEqual(new Set(['build', 'lint']));
    const build = (a!.name === 'build' ? a : b) as CiLease;
    const sha = (await t.prisma.ciRun.findFirstOrThrow({ where: { repositoryId: repoId }, orderBy: { number: 'desc' } })).sha;
    expect(build).toMatchObject({
      image: 'node:22',
      timeoutMinutes: 5,
      steps: [
        { index: 0, name: 'Kur', script: 'npm ci' },
        { index: 1, name: 'npm test', script: 'npm test' },
      ],
      run: { repository: `${ns}/app`, sha, branch: 'main' },
    });
    expect(build.env).toEqual({
      NODE_ENV: 'test',
      API_KEY: SECRET,
      CI: 'true',
      TAYYAR_SHA: sha,
      TAYYAR_REF: 'refs/heads/main',
      TAYYAR_BRANCH: 'main',
      TAYYAR_REPOSITORY: `${ns}/app`,
      TAYYAR_RUN_NUMBER: String(build.run.number),
      TAYYAR_EVENT: 'push',
      TAYYAR_PR_NUMBER: '',
    });
    const row = await job(build.id);
    expect(row).toMatchObject({ state: 'RUNNING', runnerName: a === build ? 'runner-1' : 'runner-2' });
    expect(row.run.state).toBe('RUNNING');
    expect(row.leaseTokenHash).not.toBeNull();
    expect(Buffer.from(row.leaseTokenHash!).toString('base64url')).not.toBe(build.leaseToken);
    expect(await lastStatus(build.id)).toMatchObject({ context: 'ci/build', state: 'PENDING', description: 'Çalışıyor' });
    expect(await t.prisma.ciRunner.findUnique({ where: { name: 'runner-2' } })).toMatchObject({ version: '0.1.0', maxJobs: 2 });
    for (const j of [a!, b!]) await call('post', `/internal/ci/jobs/${j.id}/finish`, j.leaseToken).send({ state: 'CANCELLED' }).expect(204);
  });

  it('serves the commit as a tar to the lease holder only', async () => {
    await push();
    const a = (await claim())!;
    const b = (await claim())!;
    const res = await call('get', `/internal/ci/jobs/${a.id}/source`, a.leaseToken).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    expect(res.headers['content-type']).toBe('application/x-tar');
    const tar = (res.body as Buffer).toString('latin1');
    expect(tar).toContain('.tayyar/ci.yml');
    expect(tar).toContain('index.html');
    expect(tar).toContain(`<h1>${n}</h1>`);
    expect(tar).not.toContain('.git/');
    await call('get', `/internal/ci/jobs/${a.id}/source`, b.leaseToken).expect(409);
    await call('get', `/internal/ci/jobs/${a.id}/source`, 'short').expect(401);
    await internal().get(`/internal/ci/jobs/${a.id}/source`).set(CI_LEASE_HEADER, a.leaseToken).expect(401);
    for (const j of [a, b]) await call('post', `/internal/ci/jobs/${j.id}/finish`, j.leaseToken).send({ state: 'CANCELLED' }).expect(204);
  });

  it('masks secrets in the log, stores each chunk once and cuts the log at 4 MB', async () => {
    await push();
    const a = (await claim())!;
    const b = (await claim())!;
    const log = (seq: number, content: string, step: number | null = 0) => call('post', `/internal/ci/jobs/${a.id}/log`, a.leaseToken).send({ seq, step, content });
    await log(0, `key=${SECRET}\n`).expect(204);
    await log(0, 'duplicate\n').expect(204);
    await log(1, 'ok\n', null).expect(204);
    let chunks = await t.prisma.ciLogChunk.findMany({ where: { jobId: a.id }, orderBy: { seq: 'asc' } });
    expect(chunks.map((c) => [c.seq, c.stepIndex, c.content])).toEqual([
      [0, 0, 'key=***\n'],
      [1, null, 'ok\n'],
    ]);
    expect((await job(a.id)).logBytes).toBe(Buffer.byteLength('key=***\nok\n'));

    await t.prisma.ciJob.update({ where: { id: a.id }, data: { logBytes: CI_LOG_MAX_BYTES - 5 } });
    await log(2, '0123456789\n').expect(204);
    await log(3, 'after the cut\n').expect(204);
    chunks = await t.prisma.ciLogChunk.findMany({ where: { jobId: a.id }, orderBy: { seq: 'asc' } });
    expect(chunks.at(-1)!.content).toMatch(/^01234\n\[Tayyar\] Log 4 MB sınırına ulaştı/);
    expect(chunks.length).toBe(3);
    expect((await job(a.id)).logTruncated).toBe(true);
    await log(4, 'x'.repeat(64 * 1024 + 1)).expect(400);
    for (const j of [a, b]) await call('post', `/internal/ci/jobs/${j.id}/finish`, j.leaseToken).send({ state: 'CANCELLED' }).expect(204);
  });

  it('step and job results write statuses and settle the run; a failed run notifies the pusher; the lease ends', async () => {
    await push();
    const a = (await claim())!;
    const b = (await claim())!;
    const [build, lint] = a.name === 'build' ? [a, b] : [b, a];
    const step = (j: CiLease, i: number, body: object) => call('post', `/internal/ci/jobs/${j.id}/steps/${i}`, j.leaseToken).send(body);
    await step(build, 0, { state: 'RUNNING' }).expect(204);
    await step(build, 0, { state: 'SUCCESS', exitCode: 0 }).expect(204);
    await step(build, 1, { state: 'RUNNING' }).expect(204);
    await step(build, 1, { state: 'FAILURE', exitCode: 1 }).expect(204);
    await step(build, 7, { state: 'RUNNING' }).expect(404);
    await call('post', `/internal/ci/jobs/${build.id}/finish`, build.leaseToken).send({ state: 'FAILURE' }).expect(204);
    const done = await job(build.id);
    expect(done).toMatchObject({ state: 'FAILURE', leaseTokenHash: null, leasedUntil: null });
    expect(done.steps.map((s) => [s.state, s.exitCode])).toEqual([
      ['SUCCESS', 0],
      ['FAILURE', 1],
    ]);
    expect(done.run.state).toBe('RUNNING');
    expect(await lastStatus(build.id)).toMatchObject({ state: 'FAILURE', description: '"npm test" adımı başarısız' });

    await step(lint, 0, { state: 'RUNNING' }).expect(204);
    await call('post', `/internal/ci/jobs/${lint.id}/finish`, lint.leaseToken).send({ state: 'SUCCESS' }).expect(204);
    const after = await job(lint.id);
    expect(after.steps[0]!.state).toBe('SUCCESS');
    expect(after.run).toMatchObject({ state: 'FAILURE' });
    expect(after.run.finishedAt).not.toBeNull();
    expect((await lastStatus(lint.id)).description).toMatch(/^Başarılı · \d+ sn$/);
    const notes = await t.prisma.notification.findMany({ where: { ciRunId: after.runId } });
    expect(notes.map((x) => [x.userId, x.type])).toEqual([[owner.id, 'ci.run_failed']]);

    await call('post', `/internal/ci/jobs/${lint.id}/heartbeat`, lint.leaseToken).expect(409);
    await call('post', `/internal/ci/jobs/${lint.id}/finish`, lint.leaseToken).send({ state: 'SUCCESS' }).expect(409);
  });

  it('heartbeats extend the lease and carry cancellation and the timeout', async () => {
    await push();
    const a = (await claim())!;
    const b = (await claim())!;
    const beat = async (j: CiLease) => (await call('post', `/internal/ci/jobs/${j.id}/heartbeat`, j.leaseToken).expect(200)).body as { cancel: boolean };
    const before = (await job(a.id)).leasedUntil!;
    t.clock.advance(5_000);
    expect(await beat(a)).toEqual({ cancel: false });
    expect((await job(a.id)).leasedUntil!.getTime()).toBeGreaterThanOrEqual(before.getTime() + 5_000);
    await t.prisma.ciJob.update({ where: { id: a.id }, data: { cancelRequested: true } });
    expect(await beat(a)).toEqual({ cancel: true });
    const timeout = (await job(b.id)).timeoutMinutes;
    t.clock.advance(timeout * 60_000 + 1_000);
    expect(await beat(b)).toEqual({ cancel: true });
    for (const j of [a, b]) await call('post', `/internal/ci/jobs/${j.id}/finish`, j.leaseToken).send({ state: 'CANCELLED' }).expect(204);
    expect((await job(a.id)).run.state).toBe('CANCELLED');
    expect((await lastStatus(a.id)).description).toBe('İptal edildi');
  });

  it('the sweep ends jobs whose runner went quiet and cancels queued jobs of archived repositories', async () => {
    await push();
    const a = (await claim())!;
    const sweep = () => t.app.get(CiRunnerService).sweep();
    expect(await sweep()).toBe(0);
    t.clock.advance(61_000);
    expect(await sweep()).toBe(1);
    expect(await job(a.id)).toMatchObject({ state: 'ERROR', error: 'Çalıştırıcıya ulaşılamadı; iş yarıda kaldı.' });
    expect((await job(a.id)).steps.every((s) => s.state === 'SKIPPED')).toBe(true);
    expect(await lastStatus(a.id)).toMatchObject({ state: 'ERROR', description: 'Çalıştırıcıya ulaşılamadı; iş yarıda kaldı.' });
    await call('post', `/internal/ci/jobs/${a.id}/log`, a.leaseToken).send({ seq: 0, step: null, content: 'late\n' }).expect(409);

    const queued = await t.prisma.ciJob.findFirstOrThrow({ where: { run: { repositoryId: repoId }, state: 'QUEUED' } });
    await t.prisma.repository.update({ where: { id: repoId }, data: { isArchived: true } });
    expect(await claim()).toBeNull();
    expect(await sweep()).toBe(1);
    expect(await job(queued.id)).toMatchObject({ state: 'CANCELLED', error: 'Repo arşivlendi veya silindi.' });
    const run = (await job(queued.id)).run;
    expect(run.state).toBe('ERROR');
    await t.prisma.repository.update({ where: { id: repoId }, data: { isArchived: false } });
  });

  it('the run page and the runners take the jobs in file order, also when created in one transaction', async () => {
    const order = ['zeta', '2', '10', 'alpha', '1', 'mid'];
    await work.commit('.tayyar/ci.yml', `jobs:\n${order.map((name) => `  "${name}":\n    image: node:22\n    steps: [echo ${name}]\n`).join('')}`);
    const res = await git(['push', '--porcelain', remote(), 'main'], { cwd: work.dir });
    expect(res.code).toBe(0);
    const run = await t.prisma.ciRun.findFirstOrThrow({ where: { repositoryId: repoId }, orderBy: { number: 'desc' }, include: { jobs: true } });
    expect(new Set(run.jobs.map((j) => j.createdAt.getTime())).size).toBe(1); // the case that used to be undefined
    expect(run.jobs.map((j) => [j.name, j.position]).sort((a, b) => Number(a[1]) - Number(b[1])).map(([name]) => name)).toEqual(order);

    const o = as(t, await activeSession(t, owner));
    const detail = (await o.get(`/api/v1/repos/${ns}/app/ci/runs/${run.number}`).expect(200)).body as { jobs: { name: string }[] };
    expect(detail.jobs.map((j) => j.name)).toEqual(order);

    const leased: CiLease[] = [];
    for (let i = 0; i < order.length; i++) leased.push((await claim())!);
    expect(leased.map((j) => j.name)).toEqual(order);
    expect(await claim()).toBeNull();
    // finishing rewrites the rows (in reverse here): the page keeps the file order
    for (const j of [...leased].reverse()) await call('post', `/internal/ci/jobs/${j.id}/finish`, j.leaseToken).send({ state: 'CANCELLED' }).expect(204);
    const after = (await o.get(`/api/v1/repos/${ns}/app/ci/runs/${run.number}`).expect(200)).body as { jobs: { name: string }[] };
    expect(after.jobs.map((j) => j.name)).toEqual(order);
    // back to the two jobs the next test expects (pushed with its commit)
    await work.commit('.tayyar/ci.yml', 'jobs:\n  build:\n    image: node:22\n    steps: [npm test]\n  lint:\n    image: node:22\n    steps: [npm run lint]\n');
  });

  it('a job no runner takes within a day ends with an error', async () => {
    await push();
    const queued = await t.prisma.ciJob.findMany({ where: { run: { repositoryId: repoId }, state: 'QUEUED' } });
    expect(queued.length).toBe(2);
    const sweep = () => t.app.get(CiRunnerService).sweep();
    t.clock.advance(23 * 3_600_000);
    expect(await sweep()).toBe(0);
    t.clock.advance(2 * 3_600_000);
    expect(await sweep()).toBe(2);
    for (const j of queued) expect(await job(j.id)).toMatchObject({ state: 'ERROR', error: 'Bir gün içinde çalıştırıcı bulunamadı.' });
    expect((await job(queued[0]!.id)).run.state).toBe('ERROR');
  });

});
