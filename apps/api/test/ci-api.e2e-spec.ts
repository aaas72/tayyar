import { CiAdminStatusSchema, CiLogSchema, CiRunListSchema, CiRunSchema, CiSecretListSchema, CommitStatusBatchSchema, CommitStatusesSchema, RepositorySchema } from '@tayyar/shared';
import type { User } from '../src/generated/prisma/client.js';
import { APP_CONFIG } from '../src/core/config/config.module.js';
import type { AppConfig } from '../src/core/config/env.js';
import { CiTriggerService } from '../src/modules/ci-trigger/ci-trigger.service.js';
import { decryptCiSecret } from '../src/modules/ci/ci-secret-crypto.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles } from './helpers/git-fixture.js';

const CONFIG = 'jobs:\n  build:\n    image: node:22\n    steps: [npm ci, npm test]\n  lint:\n    image: node:22\n    steps: [npm run lint]\n';

/**
 * CI for users (PHASE_12 plan P12-06, ADR-060 §8-14): runs, jobs, logs and
 * statuses for readers; re-run and cancel for DEVELOPER and up; secrets for
 * MAINTAINER, never shown and encrypted at rest; ADMIN image list. Runs are
 * created through CiTriggerService (what a push does); no job is leased.
 */
describe('CI user API (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let ns: string;
  let repositoryId: string;
  let gitDir: string;
  let head: string;
  type Session = ReturnType<typeof as>;
  const people: Record<'owner' | 'maintainer' | 'developer' | 'reporter' | 'outsider' | 'admin' | 'auditor', { user: User; s: Session }> = {} as never;
  const api = () => `/api/v1/repos/${ns}/site`;
  let n = 0;

  /** a new commit on main and its run, as a push would make it */
  const pushRun = async (files = [{ path: '.tayyar/ci.yml', content: CONFIG }]) => {
    head = commitFiles(gitDir, [...files, { path: 'n.txt', content: `${++n}\n` }], { branch: 'main', message: `commit ${n}`, parent: head });
    const number = await t.prisma.$transaction((tx) =>
      t.app.get(CiTriggerService).pushed(tx, { repositoryId, fullName: `${ns}/site`, gitDir }, 'main', head, owner.id),
    );
    return number!;
  };

  beforeAll(async () => {
    t = await createTestApp({ CI_RUNNER_TOKEN: 'x'.repeat(40) });
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    const os = as(t, await activeSession(t, owner));
    repositoryId = RepositorySchema.parse((await os.post(`/api/v1/repos/${ns}`, { slug: 'site' }).expect(201)).body).id;
    gitDir = t.app.get(RepoStorage).pathFor(repositoryId);
    head = commitFiles(gitDir, [{ path: 'index.html', content: '<h1>x</h1>\n' }], { branch: 'main', message: 'first' });
    await t.prisma.repository.update({ where: { id: repositoryId }, data: { isEmpty: false } });
    for (const [key, role] of [
      ['owner', null],
      ['maintainer', 'MAINTAINER'],
      ['developer', 'DEVELOPER'],
      ['reporter', 'REPORTER'],
      ['outsider', null],
    ] as const) {
      const user = key === 'owner' ? owner : await createUser(t);
      if (role) await os.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
      people[key] = { user, s: key === 'owner' ? os : as(t, await activeSession(t, user)) };
    }
    for (const role of ['ADMIN', 'AUDITOR'] as const) {
      const user = await createUser(t, { role });
      people[role === 'ADMIN' ? 'admin' : 'auditor'] = { user, s: as(t, await activeSession(t, user)) };
    }
  });

  afterAll(async () => {
    await t.close();
  });

  it('lists runs and offers the suggested configuration until the default branch has one', async () => {
    const empty = CiRunListSchema.parse((await people.reporter.s.get(`${api()}/ci/runs`).expect(200)).body);
    expect(empty).toMatchObject({ items: [], total: 0, hasConfig: false, canRun: false });

    const number = await pushRun();
    const list = CiRunListSchema.parse((await people.developer.s.get(`${api()}/ci/runs`).expect(200)).body);
    expect(list).toMatchObject({ hasConfig: true, canRun: true });
    expect(list.items[0]).toMatchObject({ number, sha: head, branch: 'main', title: `commit ${n}`, event: 'push', state: 'queued', pullRequest: null, triggeredBy: { username: ns } });
    expect(CiRunListSchema.parse((await people.reporter.s.get(`${api()}/ci/runs?state=success`).expect(200)).body).items).toEqual([]);
    expect(CiRunListSchema.parse((await people.reporter.s.get(`${api()}/ci/runs?branch=other`).expect(200)).body).total).toBe(0);
    await people.reporter.s.get(`${api()}/ci/runs?state=bogus`).expect(400);

    const run = CiRunSchema.parse((await people.reporter.s.get(`${api()}/ci/runs/${number}`).expect(200)).body);
    expect(run.jobs.map((j) => [j.name, j.state, j.steps.map((s) => [s.name, s.state])])).toEqual([
      ['build', 'queued', [['npm ci', 'queued'], ['npm test', 'queued']]],
      ['lint', 'queued', [['npm run lint', 'queued']]],
    ]);
    expect(run).toMatchObject({ configError: null, rerunOf: null, canRun: false });
    await people.reporter.s.get(`${api()}/ci/runs/9999`).expect(404);
    await people.reporter.s.get(`${api()}/ci/runs/abc`).expect(400);
  });

  it('hides everything from users who cannot read the repository', async () => {
    const number = await pushRun();
    const run = CiRunSchema.parse((await people.owner.s.get(`${api()}/ci/runs/${number}`).expect(200)).body);
    const o = people.outsider.s;
    await o.get(`${api()}/ci/runs`).expect(404);
    await o.get(`${api()}/ci/runs/${number}`).expect(404);
    await o.get(`${api()}/ci/jobs/${run.jobs[0]!.id}/log`).expect(404);
    await o.get(`${api()}/commits/${head}/statuses`).expect(404);
    await o.post(`${api()}/ci/runs/${number}/cancel`).expect(404);
    await o.get(`${api()}/ci/secrets`).expect(404);
  });

  it('cancel: REPORTER cannot; DEVELOPER ends queued jobs and flags running ones; a finished run answers 409; audited', async () => {
    const number = await pushRun();
    await people.reporter.s.post(`${api()}/ci/runs/${number}/cancel`).expect(403);
    const before = CiRunSchema.parse((await people.developer.s.get(`${api()}/ci/runs/${number}`).expect(200)).body);
    const build = before.jobs.find((j) => j.name === 'build')!;
    // As if a runner had leased "build".
    await t.prisma.ciJob.update({ where: { id: build.id }, data: { state: 'RUNNING', startedAt: new Date(), runnerName: 'r1', leaseTokenHash: Buffer.alloc(32), leasedUntil: new Date(Date.now() + 60_000) } });
    await t.prisma.ciRun.updateMany({ where: { repositoryId, number }, data: { state: 'RUNNING', startedAt: new Date() } });

    const after = CiRunSchema.parse((await people.developer.s.post(`${api()}/ci/runs/${number}/cancel`).expect(200)).body);
    expect(after.state).toBe('running');
    expect(after.jobs.find((j) => j.name === 'build')).toMatchObject({ state: 'running', cancelRequested: true });
    expect(after.jobs.find((j) => j.name === 'lint')).toMatchObject({ state: 'cancelled', steps: [{ state: 'skipped' }] });
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'ci.run.cancelled', repositoryId }, orderBy: { seq: 'desc' } });
    expect(audit).toMatchObject({ actorId: people.developer.user.id, targetType: 'ci_run' });
    expect(audit.metadata).toMatchObject({ repository: `${ns}/site`, number });

    const statuses = CommitStatusesSchema.parse((await people.reporter.s.get(`${api()}/commits/${head}/statuses`).expect(200)).body);
    expect(statuses.statuses.map((s) => [s.context, s.state, s.description])).toEqual([
      ['ci/build', 'pending', 'Sırada'],
      ['ci/lint', 'error', 'İptal edildi'],
    ]);
    expect(statuses.state).toBe('failure');
    expect(statuses.statuses[0]!.targetUrl).toBe(`/${ns}/site/ci/runs/${number}`);

    await t.prisma.ciJob.update({ where: { id: build.id }, data: { state: 'CANCELLED', finishedAt: new Date(), leaseTokenHash: null, leasedUntil: null } });
    await t.prisma.ciRun.updateMany({ where: { repositoryId, number }, data: { state: 'CANCELLED', finishedAt: new Date() } });
    await people.developer.s.post(`${api()}/ci/runs/${number}/cancel`).expect(409);
  });

  it('re-run: a new run of the same commit, linked to the old one; not while the old one is active; audited', async () => {
    const number = await pushRun();
    await people.developer.s.post(`${api()}/ci/runs/${number}/rerun`).expect(409);
    await people.developer.s.post(`${api()}/ci/runs/${number}/cancel`).expect(200);
    await people.reporter.s.post(`${api()}/ci/runs/${number}/rerun`).expect(403);
    const rerun = CiRunSchema.parse((await people.developer.s.post(`${api()}/ci/runs/${number}/rerun`).expect(201)).body);
    expect(rerun).toMatchObject({ number: number + 1, sha: head, event: 'rerun', rerunOf: number, state: 'queued', triggeredBy: { username: people.developer.user.username } });
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'ci.run.rerun', repositoryId }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ number, rerun: number + 1 });
    expect(CommitStatusesSchema.parse((await people.reporter.s.get(`${api()}/commits/${head}/statuses`).expect(200)).body).state).toBe('pending');
  });

  it('a configuration error shows on the run with its line and as the "ci" status', async () => {
    const number = await pushRun([{ path: '.tayyar/ci.yml', content: 'jobs:\n  build:\n    image: node:22\n    steps:\n      - uses: actions/checkout@v4\n' }]);
    const run = CiRunSchema.parse((await people.reporter.s.get(`${api()}/ci/runs/${number}`).expect(200)).body);
    expect(run).toMatchObject({ state: 'failure', jobs: [] });
    // a code with its values (ADR-084); the web words it
    expect(run.configError).toBe('ci_config_unknown_key');
    const statuses = CommitStatusesSchema.parse((await people.reporter.s.get(`${api()}/commits/${head}/statuses`).expect(200)).body);
    expect(statuses.statuses.map((s) => [s.context, s.state])).toEqual([['ci', 'error']]);
    await people.reporter.s.get(`${api()}/commits/${head.slice(0, 7)}/statuses`).expect(404);
    expect(CommitStatusesSchema.parse((await people.reporter.s.get(`${api()}/commits/${'0'.repeat(40)}/statuses`).expect(200)).body)).toEqual({ sha: '0'.repeat(40), state: null, statuses: [] });
  });

  it('commit lists get the combined state of many commits in one call', async () => {
    const before = head;
    await pushRun();
    const none = '1'.repeat(40);
    const batch = CommitStatusBatchSchema.parse((await people.reporter.s.get(`${api()}/commit-statuses?shas=${head},${before},${none},${head}`).expect(200)).body);
    expect(Object.fromEntries(batch.items.map((i) => [i.sha, i.state]))).toEqual({ [head]: 'pending', [before]: 'failure' });
    await people.reporter.s.get(`${api()}/commit-statuses?shas=abc`).expect(400);
    await people.reporter.s.get(`${api()}/commit-statuses?shas=${Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(40, '0')).join(',')}`).expect(400);
  });

  it('log: chunks after a sequence number, page by page; done once the job finished; other repositories\' jobs are not found', async () => {
    const number = await pushRun();
    const run = CiRunSchema.parse((await people.reporter.s.get(`${api()}/ci/runs/${number}`).expect(200)).body);
    const jobId = run.jobs[0]!.id;
    const big = 'y'.repeat(60 * 1024);
    await t.prisma.ciLogChunk.createMany({ data: Array.from({ length: 12 }, (_, seq) => ({ jobId, seq, stepIndex: seq === 0 ? null : 0, content: seq === 0 ? 'hello\n' : big })) });
    const first = CiLogSchema.parse((await people.reporter.s.get(`${api()}/ci/jobs/${jobId}/log`).expect(200)).body);
    expect(first.done).toBe(false);
    expect(first.more).toBe(true);
    expect(first.chunks[0]).toEqual({ seq: 0, step: null, content: 'hello\n' });
    const last = first.chunks.at(-1)!.seq;
    const rest = CiLogSchema.parse((await people.reporter.s.get(`${api()}/ci/jobs/${jobId}/log?after=${last}`).expect(200)).body);
    expect(rest.chunks[0]!.seq).toBe(last + 1);
    expect(rest.chunks.at(-1)!.seq).toBe(11);
    expect(rest.more).toBe(false);
    await t.prisma.ciJob.update({ where: { id: jobId }, data: { state: 'SUCCESS', finishedAt: new Date() } });
    expect(CiLogSchema.parse((await people.reporter.s.get(`${api()}/ci/jobs/${jobId}/log?after=11`).expect(200)).body)).toEqual({ chunks: [], done: true, more: false });

    const otherOwner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: otherOwner.username, kind: 'USER', userId: otherOwner.id } });
    const other = as(t, await activeSession(t, otherOwner));
    await other.post(`/api/v1/repos/${otherOwner.username}`, { slug: 'x' }).expect(201);
    await other.get(`/api/v1/repos/${otherOwner.username}/x/ci/jobs/${jobId}/log`).expect(404);
  });

  it('secrets: MAINTAINER writes, nobody reads the value; encrypted at rest; the audit has the name only', async () => {
    const VALUE = 'çok-gizli-değer-123';
    await people.developer.s.get(`${api()}/ci/secrets`).expect(403);
    await people.developer.s.put(`${api()}/ci/secrets/API_KEY`, { value: VALUE }).expect(403);
    const created = await people.maintainer.s.put(`${api()}/ci/secrets/API_KEY`, { value: VALUE }).expect(201);
    expect(created.body).toMatchObject({ name: 'API_KEY', updatedBy: { username: people.maintainer.user.username } });
    expect(JSON.stringify(created.body)).not.toContain(VALUE);
    await people.maintainer.s.put(`${api()}/ci/secrets/API_KEY`, { value: `${VALUE}-2` }).expect(200);
    await people.maintainer.s.put(`${api()}/ci/secrets/api_key`, { value: 'x' }).expect(422);
    await people.maintainer.s.put(`${api()}/ci/secrets/TAYYAR_TOKEN`, { value: 'x' }).expect(422);
    await people.maintainer.s.put(`${api()}/ci/secrets/EMPTY`, { value: '' }).expect(400);

    const list = await people.maintainer.s.get(`${api()}/ci/secrets`).expect(200);
    expect(CiSecretListSchema.parse(list.body).items.map((s) => s.name)).toEqual(['API_KEY']);
    expect(JSON.stringify(list.body)).not.toContain(VALUE);

    const row = await t.prisma.ciSecret.findFirstOrThrow({ where: { repositoryId, name: 'API_KEY' } });
    expect(Buffer.from(row.ciphertext).toString('utf8')).not.toContain('gizli');
    expect(decryptCiSecret(t.app.get<AppConfig>(APP_CONFIG), row)).toBe(`${VALUE}-2`);

    const audits = await t.prisma.auditLog.findMany({ where: { repositoryId, action: { startsWith: 'ci.secret.' } }, orderBy: { seq: 'asc' } });
    expect(audits.map((a) => a.action)).toEqual(['ci.secret.created', 'ci.secret.updated']);
    for (const a of audits) {
      expect(a.metadata).toEqual({ repository: `${ns}/site`, name: 'API_KEY' });
      expect(JSON.stringify(a, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v))).not.toContain('gizli');
    }

    await people.maintainer.s.delete(`${api()}/ci/secrets/API_KEY`).expect(204);
    await people.maintainer.s.delete(`${api()}/ci/secrets/API_KEY`).expect(404);
    expect((await t.prisma.auditLog.findFirstOrThrow({ where: { repositoryId, action: 'ci.secret.deleted' } })).metadata).toEqual({ repository: `${ns}/site`, name: 'API_KEY' });
  });

  it('a repository holds at most 50 secrets', async () => {
    const config = t.app.get<AppConfig>(APP_CONFIG);
    const { encryptCiSecret } = await import('../src/modules/ci/ci-secret-crypto.js');
    await t.prisma.ciSecret.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({ repositoryId, name: `S_${i}`, updatedById: owner.id, ...encryptCiSecret(config, repositoryId, `S_${i}`, 'v') })),
    });
    await people.maintainer.s.put(`${api()}/ci/secrets/ONE_MORE`, { value: 'x' }).expect(409);
    await people.maintainer.s.put(`${api()}/ci/secrets/S_1`, { value: 'replaced' }).expect(200);
    await t.prisma.ciSecret.deleteMany({ where: { repositoryId } });
  });

  it('admin: ADMIN manages the image list, AUDITOR reads, others get 403; audited', async () => {
    await people.owner.s.get('/api/v1/admin/ci').expect(403);
    const status = CiAdminStatusSchema.parse((await people.auditor.s.get('/api/v1/admin/ci').expect(200)).body);
    expect(status.runnerTokenConfigured).toBe(true);
    expect(status.images.map((i) => i.pattern)).toEqual(expect.arrayContaining(['node:20*', 'node:22*', 'node:24*', 'python:3.12*', 'python:3.13*']));
    await people.auditor.s.post('/api/v1/admin/ci/images', { pattern: 'ruby:3*' }).expect(403);

    const pattern = `php:8.${Math.floor(Math.random() * 1e6)}*`;
    const added = (await people.admin.s.post('/api/v1/admin/ci/images', { pattern, note: 'PHP siteleri' }).expect(201)).body as { id: string };
    await people.admin.s.post('/api/v1/admin/ci/images', { pattern }).expect(409);
    await people.admin.s.post('/api/v1/admin/ci/images', { pattern: 'php' }).expect(400);
    await people.admin.s.delete(`/api/v1/admin/ci/images/${added.id}`).expect(204);
    await people.admin.s.delete(`/api/v1/admin/ci/images/${added.id}`).expect(404);
    const audits = await t.prisma.auditLog.findMany({ where: { action: 'admin.ci_settings.updated', actorId: people.admin.user.id }, orderBy: { seq: 'asc' } });
    expect(audits.map((a) => a.metadata)).toEqual([
      { change: 'image_added', pattern },
      { change: 'image_removed', pattern },
    ]);
  });
});
