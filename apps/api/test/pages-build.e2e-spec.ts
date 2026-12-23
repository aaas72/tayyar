import { PagesInfoSchema, RepositorySchema, PullRequestDetailSchema, type PagesInfo } from '@tayyar/shared';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { User } from '../src/generated/prisma/client.js';
import { PagesBuildJobs } from '../src/modules/pages/pages-build.jobs.js';
import { PagesStorage } from '../src/modules/pages/pages-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';

/**
 * Pages settings, builds and what goes live (PHASE_15 plan P15-03, P15-04,
 * P15-08; ADR-066 §3, §6, §7; criteria O1, O2, O7, O8): real pushes over
 * HTTPS, the build queue run by hand, files on disk.
 */
describe('Pages settings and builds (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ns: string;
  let token: string;
  let o: ReturnType<typeof as>;
  let repoId: string;
  let jobs: PagesBuildJobs;
  let storage: PagesStorage;
  let work: Awaited<ReturnType<typeof workdir>>;

  const SLUG = 'kampanya.site';
  const api = () => `/api/v1/repos/${ns}/${SLUG}`;
  const remote = () => `http://${ns}:${token}@127.0.0.1:${port}/git/${ns}/${SLUG}.git`;
  const push = async (...refspecs: string[]) => {
    const res = await git(['push', '--porcelain', '-f', remote(), ...refspecs], { cwd: work.dir });
    if (res.code !== 0) throw new Error(`push failed: ${res.stderr}`);
  };
  const info = async (s = o): Promise<PagesInfo> => PagesInfoSchema.parse((await s.get(`${api()}/pages`).expect(200)).body);
  const site = () => t.prisma.pagesSite.findUniqueOrThrow({ where: { repositoryId: repoId } });
  const liveFile = async (file: string) => {
    const s = await site();
    return readFileSync(join(storage.buildDir(s.id, s.liveBuildId!), file), 'utf8');
  };
  const audits = (action: string) => t.prisma.auditLog.findMany({ where: { repositoryId: repoId, action }, orderBy: { seq: 'asc' } });

  async function member(role: 'DEVELOPER' | 'REPORTER' | 'MAINTAINER') {
    const user = await createUser(t);
    await o.post(`${api()}/collaborators`, { username: user.username, role }).expect(201);
    return as(t, await activeSession(t, user));
  }

  beforeAll(async () => {
    t = await createTestApp({ PAGES_DOMAIN: 'pages.test', PAGES_SCHEME: 'http', PAGES_PORT: '8080', SCHEDULER_ENABLED: false }, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    jobs = t.app.get(PagesBuildJobs);
    // the queue is global: builds an interrupted earlier run left behind would be counted here
    // (only this file runs the queue; other Pages tests build directly)
    await t.prisma.$executeRaw`
      UPDATE pages_builds SET state = 'FAILED', error = 'e2e: earlier run', finished_at = now(), leased_until = NULL
      WHERE state IN ('QUEUED', 'RUNNING') AND source = 'BRANCH'`;
    storage = t.app.get(PagesStorage);
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    token = (await o.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
    repoId = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: SLUG }).expect(201)).body).id;
    work = await workdir();
    await work.commit('README.md', '# Kampanya\n');
    await work.commit('site/index.html', '<h1>v1</h1>\n');
    await push('main');
  });

  afterAll(async () => {
    await t.close();
  });

  it('starts without a site; the branch must exist', async () => {
    expect(await info()).toEqual({ configured: true, site: null, builds: [], canManage: true });
    await o.put(`${api()}/pages`, { source: 'branch', branch: 'yok' }).expect(422, /pages_branch_not_found/);
  });

  it('O1: turning Pages on builds the folder of the branch head and puts it live', async () => {
    const res = PagesInfoSchema.parse((await o.put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: '/site/' }).expect(200)).body);
    expect(res.site).toMatchObject({ label: `${ns}-kampanya-site`, url: `http://${ns}-kampanya-site.pages.test:8080/`, folder: 'site', visibility: 'repository', live: null });
    expect(res.builds).toMatchObject([{ state: 'queued', folder: 'site', live: false }]);
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    const after = await info();
    expect(after.site?.live).toMatchObject({ state: 'ready', files: 1, bytes: 12, live: true });
    expect(await liveFile('index.html')).toBe('<h1>v1</h1>\n');
    // the repository header links the live site
    expect((await o.get(api()).expect(200)).body.pagesUrl).toBe(`http://${ns}-kampanya-site.pages.test:8080/`);
    const [enabled] = await audits('pages.enabled');
    expect(enabled?.metadata).toMatchObject({ label: `${ns}-kampanya-site`, source: 'BRANCH', branch: 'main', folder: 'site', visibility: 'REPOSITORY' });
  });

  it('O1: a push to the source branch goes live; pushes elsewhere do nothing', async () => {
    await work.commit('site/index.html', '<h1>v2</h1>\n');
    await push('main');
    await gitOk(['checkout', '-q', '-b', 'other'], { cwd: work.dir });
    await work.commit('site/index.html', '<h1>other</h1>\n');
    await push('other');
    await gitOk(['checkout', '-q', 'main'], { cwd: work.dir });
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    expect(await liveFile('index.html')).toBe('<h1>v2</h1>\n');
    expect((await info()).builds).toHaveLength(2);
  });

  it('O7: a failed build (folder gone) leaves the live site as it was', async () => {
    await gitOk(['rm', '-q', '-r', 'site'], { cwd: work.dir });
    await gitOk(['commit', '-q', '-m', 'remove site'], { cwd: work.dir });
    await push('main');
    expect(await jobs.buildNow()).toEqual({ ready: 0, failed: 1 });
    const now = await info();
    expect(now.builds[0]).toMatchObject({ state: 'failed', error: 'pages_folder_missing' });
    expect(await liveFile('index.html')).toBe('<h1>v2</h1>\n');
  });

  it('O7: secrets in the output refuse the build, even with the push check off; the value is never shown', async () => {
    const fake = ['ghp', '_', 'R8vK2mQ9xL4tZ7wN1pS6dF3hJ0bC5yV8aE2u'].join('');
    await o.patch(api(), { secretScanEnabled: false }).expect(200);
    await work.commit('site/index.html', '<h1>v3</h1>\n');
    await work.commit('site/app.min.js', `var a=1;var t="${fake}";var b=2;\n`);
    await push('main');
    expect(await jobs.buildNow()).toEqual({ ready: 0, failed: 1 });
    const [failed] = (await info()).builds;
    expect(failed?.error).toBe('pages_secrets');
    const row = await t.prisma.pagesBuild.findUniqueOrThrow({ where: { id: failed!.id }, select: { errorParams: true } });
    expect(JSON.stringify(row.errorParams)).toMatch(/"list":"app\.min\.js/);
    expect(JSON.stringify(row.errorParams)).not.toContain(fake);
    expect(await liveFile('index.html')).toBe('<h1>v2</h1>\n');

    await gitOk(['rm', '-q', 'site/app.min.js'], { cwd: work.dir });
    await gitOk(['commit', '-q', '-m', 'remove bundle'], { cwd: work.dir });
    await push('main');
    await o.patch(api(), { secretScanEnabled: true }).expect(200);
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    expect(await liveFile('index.html')).toBe('<h1>v3</h1>\n');
  });

  it('O8: a ready build can be put back live (rollback), audited', async () => {
    const before = await info();
    const v2 = before.builds.find((b) => b.state === 'ready' && !b.live)!;
    const res = PagesInfoSchema.parse((await o.post(`${api()}/pages/builds/${v2.id}/activate`).expect(200)).body);
    expect(res.site?.live?.id).toBe(v2.id);
    expect(await liveFile('index.html')).toBe('<h1>v2</h1>\n');
    const failed = before.builds.find((b) => b.state === 'failed')!;
    await o.post(`${api()}/pages/builds/${failed.id}/activate`).expect(409, /pages_build_not_ready/);
    expect((await audits('pages.build_activated')).at(-1)?.metadata).toMatchObject({ sha: v2.sha });
  });

  it('O2: an open pull request gets a preview of its head; closing it removes the preview', async () => {
    await gitOk(['checkout', '-q', '-b', 'feature/banner'], { cwd: work.dir });
    await work.commit('site/index.html', '<h1>banner</h1>\n');
    await push('feature/banner');
    const pr = PullRequestDetailSchema.parse((await o.post(`${api()}/pulls`, { title: 'Banner', source: 'feature/banner', target: 'main' }).expect(201)).body);
    const { id: prId } = await t.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repoId, number: pr.number }, select: { id: true } });
    const preview = await t.prisma.pagesPreview.findUniqueOrThrow({ where: { pullRequestId: prId } });
    expect(preview).toMatchObject({ number: pr.number, buildId: null });
    expect((await o.get(`${api()}/pulls/${pr.number}/pages-preview`).expect(200)).body).toEqual({
      preview: { state: 'queued', url: `http://${ns}-kampanya-site--pr-${pr.number}.pages.test:8080/`, sha: preview.headSha, error: null, errorParams: null, source: 'branch' },
    });
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    const built = await t.prisma.pagesPreview.findUniqueOrThrow({ where: { pullRequestId: prId }, include: { build: true } });
    expect((await o.get(`${api()}/pulls/${pr.number}/pages-preview`).expect(200)).body.preview).toMatchObject({ state: 'ready', error: null });
    expect(built.build?.sha).toBe(built.headSha);
    expect(readFileSync(join(storage.buildDir(built.siteId, built.buildId!), 'index.html'), 'utf8')).toBe('<h1>banner</h1>\n');
    // the preview does not touch the live site
    expect(await liveFile('index.html')).toBe('<h1>v2</h1>\n');

    await o.post(`${api()}/pulls/${pr.number}/close`, {}).expect(200);
    await jobs.sweep();
    expect(await t.prisma.pagesPreview.findUnique({ where: { pullRequestId: prId } })).toBeNull();
    expect((await o.get(`${api()}/pulls/${pr.number}/pages-preview`).expect(200)).body).toEqual({ preview: null });
    await gitOk(['checkout', '-q', 'main'], { cwd: work.dir });
  });

  it('O8: settings changes are audited with the previous values; labels are unique and checked', async () => {
    await o.put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: 'site', visibility: 'internal', spa: true }).expect(200);
    const [updated] = (await audits('pages.updated')).slice(-1);
    expect(updated?.metadata).toMatchObject({ changed: ['visibility', 'spa'], visibility: 'INTERNAL', previousVisibility: 'REPOSITORY', spa: true, previousSpa: false });
    await o.put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: 'site', label: 'www' }).expect(400);
    await o.put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: 'site', label: 'a--b' }).expect(400);

    const other = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'ikinci', initReadme: true }).expect(201)).body);
    await o.put(`/api/v1/repos/${other.fullName}/pages`, { source: 'branch', branch: 'main', label: `${ns}-kampanya-site` }).expect(409, /pages_label_taken/);
    const second = PagesInfoSchema.parse((await o.put(`/api/v1/repos/${other.fullName}/pages`, { source: 'branch', branch: 'main', label: `ikinci-${ns}` }).expect(200)).body);
    expect(second.site?.label).toBe(`ikinci-${ns}`);
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
  });

  it('who may see and change the settings', async () => {
    const dev = await member('DEVELOPER');
    const reporter = await member('REPORTER');
    expect((await info(reporter)).canManage).toBe(false);
    await dev.put(`${api()}/pages`, { source: 'branch', branch: 'main' }).expect(403);
    await dev.delete(`${api()}/pages`).expect(403);
    await dev.post(`${api()}/pages/builds`).expect(403);
    const stranger = as(t, await activeSession(t, await createUser(t)));
    await stranger.get(`${api()}/pages`).expect(404);
    await (await member('MAINTAINER')).put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: 'site', visibility: 'repository', spa: true }).expect(200);
  });

  it('the system ADMIN stops a site with a reason; a stopped site builds nothing', async () => {
    const admin = as(t, await activeSession(t, await createUser(t, { role: 'ADMIN' })));
    const path = `/api/v1/admin/repos/${ns}/${SLUG}/pages`;
    await o.put(path, { enabled: false, reason: 'Kişisel veri yayında' }).expect(403);
    await admin.put(path, { enabled: false }).expect(400);
    await admin.put(path, { enabled: false, reason: 'Kişisel veri yayında' }).expect(204);
    expect((await info()).site?.suspended).toMatchObject({ reason: 'Kişisel veri yayında' });
    expect((await o.get(api()).expect(200)).body.pagesUrl).toBeNull();
    const [audit] = await audits('admin.pages_suspended');
    expect(audit).toMatchObject({ adminOverride: true });
    await work.commit('site/index.html', '<h1>durdu</h1>\n');
    await push('main');
    expect(await jobs.buildNow()).toEqual({ ready: 0, failed: 0 });
    await o.post(`${api()}/pages/builds`).expect(403, /pages_suspended/);
    await admin.put(path, { enabled: true, reason: 'İçerik temizlendi' }).expect(204);
    expect((await info()).site?.suspended).toBeNull();
    await o.post(`${api()}/pages/builds`).expect(202);
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    expect(await liveFile('index.html')).toBe('<h1>durdu</h1>\n');
  });

  it('after a restore (files gone, rows kept) branch builds are made again and stay live', async () => {
    const s = await site();
    const dir = storage.buildDir(s.id, s.liveBuildId!);
    rmSync(dir, { recursive: true, force: true });
    expect(await jobs.repairMissing()).toEqual({ requeued: 1, expired: 0 });
    expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    expect((await site()).liveBuildId).toBe(s.liveBuildId);
    expect(await liveFile('index.html')).toBe('<h1>durdu</h1>\n');
  });

  it('keeps the live build and the newest published ones; turning Pages off removes the files', async () => {
    for (let i = 0; i < 6; i++) {
      await work.commit('site/index.html', `<h1>r${i}</h1>\n`);
      await push('main');
      expect(await jobs.buildNow()).toEqual({ ready: 1, failed: 0 });
    }
    const s = await site();
    // published ones: the rollback list; the preview build (never published) stays for a day
    const ready = await t.prisma.pagesBuild.findMany({ where: { siteId: s.id, state: 'READY', publishedAt: { not: null } } });
    expect(ready).toHaveLength(5);
    expect(ready.map((b) => b.id)).toContain(s.liveBuildId);
    await jobs.sweep();
    const dir = storage.siteDir(s.id);
    expect(existsSync(storage.buildDir(s.id, s.liveBuildId!))).toBe(true);

    await o.delete(`${api()}/pages`).expect(204);
    expect(await info()).toMatchObject({ site: null });
    expect((await audits('pages.disabled')).length).toBe(1);
    await jobs.sweep();
    expect(existsSync(dir)).toBe(false);
  });

  it('archived repositories keep their site but cannot change it', async () => {
    await o.put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: 'site' }).expect(200);
    await o.post(`${api()}/archive`).expect(200);
    await o.put(`${api()}/pages`, { source: 'branch', branch: 'main', folder: '' }).expect(403, /repository_archived/);
    await o.post(`${api()}/unarchive`).expect(200);
  });
});

describe('Pages without PAGES_DOMAIN (e2e, O9)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ PAGES_DOMAIN: undefined, SCHEDULER_ENABLED: false });
  });
  afterAll(async () => {
    await t.close();
  });

  it('reports the feature as not configured and refuses changes', async () => {
    const owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    const o = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'site', initReadme: true }).expect(201)).body);
    expect((await o.get(`/api/v1/repos/${repo.fullName}/pages`).expect(200)).body).toEqual({ configured: false, site: null, builds: [], canManage: true });
    await o.put(`/api/v1/repos/${repo.fullName}/pages`, { source: 'branch', branch: 'main' }).expect(404, /pages_disabled/);
  });
});
