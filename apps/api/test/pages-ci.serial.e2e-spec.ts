import { CI_LEASE_HEADER, CiClaimResponseSchema, CiPagesResultSchema, PagesInfoSchema, RepositorySchema } from '@tayyar/shared';
import { readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { PagesBuildJobs } from '../src/modules/pages/pages-build.jobs.js';
import { PagesStorage } from '../src/modules/pages/pages-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { tarEntry, tarOf } from './helpers/tar.js';

/**
 * CI as a Pages source (PHASE_15 plan P15-05, ADR-066 §6, criterion O1/O2
 * for CI): the lease asks for the folder only when a CI site wants the
 * commit; the upload is checked like any build and goes live or becomes
 * a preview. Claims are global, so this file runs with the serial ones.
 */
describe('Pages from CI (e2e)', () => {
  const TOKEN = 'runner-token-'.padEnd(48, 'p');
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let pat: string;
  let o: ReturnType<typeof as>;
  let work: Awaited<ReturnType<typeof workdir>>;
  let n = 0;

  const SLUG = 'web';
  const api = () => `/api/v1/repos/${ns}/${SLUG}`;
  const internal = () => request(t.internal!.getHttpServer());
  const claim = async () =>
    CiClaimResponseSchema.parse(
      (await internal().post('/internal/ci/claim').set('Authorization', `Bearer ${TOKEN}`).send({ runner: { name: 'pages-runner', version: '0.1.0', maxJobs: 1 } }).expect(200)).body,
    ).job;
  const upload = (id: string, lease: string, tar: Buffer | null) => {
    const r = internal().put(`/internal/ci/jobs/${id}/pages${tar ? '' : '?missing=1'}`).set('Authorization', `Bearer ${TOKEN}`).set(CI_LEASE_HEADER, lease);
    return tar ? r.set('Content-Type', 'application/x-tar').send(tar) : r;
  };
  const finish = (id: string, lease: string) =>
    internal().post(`/internal/ci/jobs/${id}/finish`).set('Authorization', `Bearer ${TOKEN}`).set(CI_LEASE_HEADER, lease).send({ state: 'SUCCESS' }).expect(204);
  const push = async (branch = 'main') => {
    await work.commit('src/index.txt', `${++n}`);
    const res = await git(['push', '--porcelain', '-f', `http://${ns}:${pat}@127.0.0.1:${port}/git/${ns}/${SLUG}.git`, branch], { cwd: work.dir });
    if (res.code !== 0) throw new Error(res.stderr);
    return gitOk(['rev-parse', 'HEAD'], { cwd: work.dir });
  };
  const info = async () => PagesInfoSchema.parse((await o.get(`${api()}/pages`).expect(200)).body);
  const dist = (html: string) => tarOf([tarEntry('dist/', '', '5'), tarEntry('dist/index.html', html), tarEntry('dist/assets/', '', '5'), tarEntry('dist/assets/app.js', 'run()')]);
  const live = async (file: string) => {
    const s = await t.prisma.pagesSite.findFirstOrThrow({ where: { label: `${ns}-web` } });
    return readFileSync(join(t.app.get(PagesStorage).buildDir(s.id, s.liveBuildId!), file), 'utf8');
  };

  beforeAll(async () => {
    t = await createTestApp({ CI_RUNNER_TOKEN: TOKEN, PAGES_DOMAIN: 'pages.test', PAGES_SCHEME: 'http', SCHEDULER_ENABLED: false }, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    pat = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: SLUG }).expect(201)).body);
    await t.prisma.ciJob.updateMany({ where: { state: { in: ['QUEUED', 'RUNNING'] } }, data: { state: 'CANCELLED', finishedAt: new Date(), leaseTokenHash: null, leasedUntil: null } });
    work = await workdir();
    await work.commit(
      '.tayyar/ci.yml',
      'on:\n  push:\n    branches: [main, "feature/*"]\n  pull_request:\n    branches: [main]\njobs:\n  build:\n    image: node:22\n    steps: [npm run build]\n    pages: { path: dist }\n  lint:\n    image: node:22\n    steps: [npm run lint]\n',
    );
    await push();
    // the run of the first push is not wanted yet (no site): finish it
    for (let job = await claim(); job; job = await claim()) {
      expect(job.pagesPath).toBeNull();
      await finish(job.id, job.leaseToken);
    }
    await o.put(`${api()}/pages`, { source: 'ci', branch: 'main' }).expect(200);
  });

  afterAll(async () => {
    await t.close();
  });

  it('O1: a push to the source branch: the job with pages gets the path, its upload goes live', async () => {
    const sha = await push();
    const jobs = [await claim(), await claim()];
    const build = jobs.find((j) => j?.name === 'build')!;
    const lint = jobs.find((j) => j?.name === 'lint')!;
    expect(build.pagesPath).toBe('dist');
    expect(lint.pagesPath).toBeNull();
    const res = CiPagesResultSchema.parse((await upload(build.id, build.leaseToken, dist('<h1>CI 1</h1>')).expect(200)).body);
    expect(res).toEqual({ state: 'ready', error: null });
    expect(await live('index.html')).toBe('<h1>CI 1</h1>');
    expect(await live('assets/app.js')).toBe('run()');
    expect((await info()).site?.live).toMatchObject({ source: 'ci', sha, files: 2 });
    // a job without pages has nothing to upload
    expect((await upload(lint.id, lint.leaseToken, dist('x')).expect(200)).body).toEqual({ state: 'skipped', error: null });
    await finish(build.id, build.leaseToken);
    await finish(lint.id, lint.leaseToken);
    // the run page notes the upload on the job
    const run = (await t.prisma.ciJob.findUniqueOrThrow({ where: { id: build.id }, include: { run: true } })).run;
    const jobs2 = (await o.get(`${api()}/ci/runs/${run.number}`).expect(200)).body.jobs as { name: string; pages: unknown }[];
    expect(jobs2.find((j) => j.name === 'build')?.pages).toEqual({ state: 'ready', error: null, errorParams: null });
    expect(jobs2.find((j) => j.name === 'lint')?.pages).toBeNull();
    // the lease is gone: no more uploads
    await upload(build.id, build.leaseToken, dist('late')).expect(409);
  });

  it('O7: links, a missing folder or secrets fail the build; the live site stays', async () => {
    for (const [tar, error] of [
      [tarOf([tarEntry('dist/', '', '5'), tarEntry('dist/index.html', 'x'), tarEntry('dist/l', '', '2', '/etc/passwd')]), /bağlantı/i],
      [null, /CI işinden sonra klasör yok: dist/],
      [dist(`const k = "${['ghp', '_', 'R8vK2mQ9xL4tZ7wN1pS6dF3hJ0bC5yV8aE2u'].join('')}";`), /gizli bilgi/],
    ] as const) {
      await push();
      const jobs = [await claim(), await claim()];
      const build = jobs.find((j) => j?.name === 'build')!;
      const res = CiPagesResultSchema.parse((await upload(build.id, build.leaseToken, tar).expect(200)).body);
      expect(res.state).toBe('failed');
      expect(res.error).toMatch(error);
      for (const j of jobs) await finish(j!.id, j!.leaseToken);
      expect(await live('index.html')).toBe('<h1>CI 1</h1>');
    }
  });

  it('O2: with previews on, other branches upload too; a pull request opened later gets the build at once', async () => {
    await gitOk(['checkout', '-q', '-b', 'feature/a'], { cwd: work.dir });
    const sha = await push('feature/a');
    const jobs = [await claim(), await claim()];
    const build = jobs.find((j) => j?.name === 'build')!;
    expect(build.pagesPath).toBe('dist');
    expect((await upload(build.id, build.leaseToken, dist('<h1>PR</h1>')).expect(200)).body).toEqual({ state: 'ready', error: null });
    for (const j of jobs) await finish(j!.id, j!.leaseToken);
    // not the source branch: nothing goes live
    expect(await live('index.html')).toBe('<h1>CI 1</h1>');

    await o.post(`${api()}/pulls`, { title: 'A', source: 'feature/a', target: 'main' }).expect(201);
    // one run per commit: the pull request starts none, the build of the push is its preview
    expect(await claim()).toBeNull();
    const preview = await t.prisma.pagesPreview.findFirstOrThrow({ where: { headSha: sha }, include: { build: true } });
    expect(preview.build).toMatchObject({ sha, state: 'READY' });

    await o.put(`${api()}/pages`, { source: 'ci', branch: 'main', previews: false }).expect(200);
    await push('feature/a');
    for (let job = await claim(); job; job = await claim()) {
      expect(job.pagesPath).toBeNull();
      await finish(job.id, job.leaseToken);
    }
    await o.put(`${api()}/pages`, { source: 'ci', branch: 'main', previews: true }).expect(200);
    await gitOk(['checkout', '-q', 'main'], { cwd: work.dir });
  });

  it('after a restore a CI build without files is dropped until CI runs again', async () => {
    const before = await t.prisma.pagesSite.findFirstOrThrow({ where: { label: `${ns}-web` } });
    rmSync(t.app.get(PagesStorage).buildDir(before.id, before.liveBuildId!), { recursive: true, force: true });
    expect(await t.app.get(PagesBuildJobs).repairMissing()).toMatchObject({ expired: 1 });
    const now = await info();
    expect(now.site?.live).toBeNull();
    expect(now.builds.find((b) => b.id === before.liveBuildId)).toMatchObject({ state: 'expired', error: 'pages_files_gone' });
  });

  it('a stopped site is not asked', async () => {
    const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    await admin.put(`/api/v1/admin/repos/${ns}/${SLUG}/pages`, { enabled: false, reason: 'Deneme durdurma' }).expect(204);
    await push();
    for (let job = await claim(); job; job = await claim()) {
      expect(job.pagesPath).toBeNull();
      await finish(job.id, job.leaseToken);
    }
    await admin.put(`/api/v1/admin/repos/${ns}/${SLUG}/pages`, { enabled: true, reason: 'Deneme açma' }).expect(204);
  });
});
