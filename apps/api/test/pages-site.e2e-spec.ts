import { PAGES_COOKIE, PagesAuthResponseSchema, PullRequestDetailSchema, RepositorySchema } from '@tayyar/shared';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { CleanupJobs } from '../src/core/scheduler/cleanup.jobs.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { PAGES_ACCESS_CACHE_MS } from '../src/modules/pages/pages-access.service.js';
import { PagesBuilder } from '../src/modules/pages/pages-builder.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Serving sites and the login hand-off (PHASE_15 plan P15-06, P15-07;
 * ADR-066 §3-5; criteria O3-O6). Sites and builds are written directly
 * (never QUEUED), so this file does not race the build queue of
 * pages-build.e2e-spec.ts.
 */
describe('Pages sites and their login (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let o: ReturnType<typeof as>;
  let label: string;
  let siteId: string;
  let repoId: string;
  let gitDir: string;
  let prNumber: number;

  const DOMAIN = 'pages.test';
  const hostOf = (preview?: number) => `${preview ? `${label}--pr-${preview}` : label}.${DOMAIN}:8080`;
  const pathOf = (preview?: number) => `/_pages/${preview ? `${label}--pr-${preview}` : label}`;
  const site = (path: string, opts: { cookie?: string; preview?: number; method?: 'get' | 'head' | 'post' } = {}) => {
    const r = request(t.http)[opts.method ?? 'get'](`${pathOf(opts.preview)}${path}`).set('Host', hostOf(opts.preview));
    return opts.cookie ? r.set('Cookie', `${PAGES_COOKIE}=${opts.cookie}`) : r;
  };
  const sessionOf = async (user: User) => {
    const s = await activeSession(t, user);
    return { s, req: as(t, s) };
  };

  /** Through the app and the callback: the site cookie of this user. */
  async function login(req: ReturnType<typeof as>, preview?: number, path = '/'): Promise<string> {
    const { url } = PagesAuthResponseSchema.parse((await req.post('/api/v1/pages-auth', { site: label, ...(preview ? { preview } : {}), path }).expect(200)).body);
    const u = new URL(url);
    expect(u.host).toBe(hostOf(preview));
    const res = await site(`${u.pathname}${u.search}`, { preview }).expect(302);
    expect(res.headers.location).toBe(path);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith(`${PAGES_COOKIE}=`))!;
    expect(cookie).toMatch(/; Path=\/; Expires=.+; HttpOnly; Secure; SameSite=Lax$/);
    expect(cookie).not.toMatch(/Domain=/i);
    return cookie.split(';')[0]!.slice(PAGES_COOKIE.length + 1);
  }

  async function readyBuild(sha: string): Promise<string> {
    const build = await t.prisma.pagesBuild.create({ data: { siteId, sha, source: 'BRANCH', folder: 'site', state: 'RUNNING', startedAt: new Date() } });
    const out = await t.app.get(PagesBuilder).fromBranch(gitDir, { siteId, buildId: build.id }, sha, 'site');
    if (!out.ok) throw new Error(out.error.code);
    await t.prisma.pagesBuild.update({ where: { id: build.id }, data: { state: 'READY', files: out.files, bytes: BigInt(out.bytes), finishedAt: new Date(), publishedAt: new Date() } });
    return build.id;
  }

  beforeAll(async () => {
    t = await createTestApp({ PAGES_DOMAIN: DOMAIN, PAGES_SCHEME: 'http', PAGES_PORT: '8080', SCHEDULER_ENABLED: false, APP_PUBLIC_URL: 'http://app.test:8080' });
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = (await sessionOf(owner)).req;
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'site' }).expect(201)).body);
    repoId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    const main = commitFiles(
      gitDir,
      [
        { path: 'site/index.html', content: '<h1>Ana sayfa</h1>\n' },
        { path: 'site/about.html', content: 'Hakkımızda\n' },
        { path: 'site/docs/index.html', content: 'Belgeler\n' },
        { path: 'site/app.js', content: 'console.log(1)\n' },
      ],
      { branch: 'main' },
    );
    const feature = commitFiles(gitDir, [{ path: 'site/index.html', content: '<h1>Önizleme</h1>\n' }], { branch: 'feature/x', parent: main });
    // the pull request before the site: no preview build is queued
    const pr = PullRequestDetailSchema.parse((await o.post(`/api/v1/repos/${repo.fullName}/pulls`, { title: 'X', source: 'feature/x', target: 'main' }).expect(201)).body);
    prNumber = pr.number;
    label = `${owner.username}-site`;
    const created = await t.prisma.pagesSite.create({ data: { repositoryId: repoId, label, source: 'BRANCH', branch: 'main', folder: 'site', previewsEnabled: true } });
    siteId = created.id;
    const live = await readyBuild(main);
    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { liveBuildId: live } });
    const previewBuild = await readyBuild(feature);
    const { id: prId } = await t.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repoId, number: prNumber } });
    await t.prisma.pagesPreview.create({ data: { siteId, pullRequestId: prId, number: prNumber, headSha: feature, buildId: previewBuild } });
    expect(gitSync(gitDir, ['rev-parse', 'refs/heads/main'])).toBe(main);
  });

  afterAll(async () => {
    await t.close();
  });

  it('only a site host reaches a site, and only under its own label', async () => {
    await request(t.http).get(`/_pages/${label}/`).set('Host', '127.0.0.1:3001').expect(404);
    await request(t.http).get(`/_pages/${label}/`).set('Host', `other.${DOMAIN}`).expect(404);
    await request(t.http).get(`/_pages/${label}/`).set('Host', `${label}.pages.evil`).expect(404);
    await request(t.http).get(`/api/_pages/${label}/`).set('Host', hostOf()).expect(404);
  });

  it('O4: without a site login the browser goes to the app, with the path', async () => {
    const res = await site('/docs/?tab=2').expect(302);
    expect(res.headers.location).toBe(`http://app.test:8080/pages-auth?site=${label}&path=%2Fdocs%2F%3Ftab%3D2`);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    // unknown labels look the same: no existence check without a login
    await request(t.http).get('/_pages/yok-boyle/').set('Host', `yok-boyle.${DOMAIN}`).expect(302);
    await site('/', { cookie: 'uydurma' }).expect(302);
  });

  it('O4: the code is used once; the cookie is the site’s own', async () => {
    const { url } = PagesAuthResponseSchema.parse((await o.post('/api/v1/pages-auth', { site: label, path: '/about' }).expect(200)).body);
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe(`http://${hostOf()}/__tayyar/callback`);
    const first = await site(`${u.pathname}${u.search}`).expect(302);
    expect(first.headers.location).toBe('/about');
    expect(first.headers['referrer-policy']).toBe('no-referrer');
    await site(`${u.pathname}${u.search}`).expect(400);
    // codes are stored as hashes only
    const stored = await t.prisma.pagesAuthCode.findMany({ where: { siteId } });
    expect(JSON.stringify(stored.map((c) => Buffer.from(c.codeHash).toString('base64url')))).not.toContain(u.searchParams.get('code'));
    // a code of this site does not open the preview
    const again = PagesAuthResponseSchema.parse((await o.post('/api/v1/pages-auth', { site: label }).expect(200)).body);
    const code = new URL(again.url).search;
    await site(`/__tayyar/callback${code}`, { preview: prNumber }).expect(400);
  });

  it('O3, O5: files with the site headers; paths resolve; nothing but GET/HEAD', async () => {
    const cookie = await login(o);
    const home = await site('/', { cookie }).expect(200);
    expect(home.text).toBe('<h1>Ana sayfa</h1>\n');
    expect(home.headers).toMatchObject({
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "frame-ancestors 'self'",
      'x-content-type-options': 'nosniff',
      'x-robots-tag': 'noindex',
      'cache-control': 'private, no-cache',
    });
    const js = await site('/app.js', { cookie }).expect(200);
    expect(js.headers).toMatchObject({ 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'private, max-age=300' });
    await site('/app.js', { cookie }).set('If-None-Match', js.headers.etag as string).expect(304);
    const head = await site('/app.js', { cookie, method: 'head' }).expect(200);
    expect(head.headers['content-length']).toBe('15');
    expect((await site('/about', { cookie }).expect(200)).text).toBe('Hakkımızda\n');
    expect((await site('/docs', { cookie }).expect(301)).headers.location).toBe('/docs/');
    expect((await site('/docs/', { cookie }).expect(200)).text).toBe('Belgeler\n');
    await site('/yok', { cookie }).expect(404);
    await site('/..%2f..%2fetc/passwd', { cookie }).expect(400);
    await site('/', { cookie, method: 'post' }).expect(405);

    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { spa: true } });
    expect((await site('/urunler/42', { cookie }).expect(200)).text).toBe('<h1>Ana sayfa</h1>\n');
    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { spa: false } });
  });

  it('O6: repository sites: members only; ADMIN without membership is not let in; company-wide: everyone signed in', async () => {
    const stranger = await createUser(t);
    const s = (await sessionOf(stranger)).req;
    // the same answer as for a site that does not exist: no way to confirm a private repository
    const hidden = await s.post('/api/v1/pages-auth', { site: label }).expect(404, /pages_site_not_found/);
    const admin = (await sessionOf(await createUser(t, { role: 'ADMIN' }))).req;
    await admin.post('/api/v1/pages-auth', { site: label }).expect(404, /pages_site_not_found/);
    const missing = await s.post('/api/v1/pages-auth', { site: 'yok-boyle' }).expect(404, /pages_site_not_found/);
    expect(hidden.body).toEqual(missing.body);

    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { visibility: 'INTERNAL' } });
    const cookie = await login(s);
    await site('/', { cookie }).expect(200);
    // previews stay with repository readers
    await s.post('/api/v1/pages-auth', { site: label, preview: prNumber }).expect(404, /pages_preview_not_found/);
    await s.post('/api/v1/pages-auth', { site: label, preview: 9999 }).expect(404, /pages_preview_not_found/);
    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { visibility: 'REPOSITORY' } });
    t.clock.advance(PAGES_ACCESS_CACHE_MS + 1_000);
    await site('/', { cookie }).expect(403);
  });

  it('O6: losing access, signing out or a stopped site ends the site login', async () => {
    const reader = await createUser(t);
    await o.post(`/api/v1/repos/${owner.username}/site/collaborators`, { username: reader.username, role: 'REPORTER' }).expect(201);
    const { req } = await sessionOf(reader);
    const cookie = await login(req);
    await site('/', { cookie }).expect(200);
    await o.delete(`/api/v1/repos/${owner.username}/site/collaborators/${reader.id}`).expect(204);
    // the decision is reused for at most 15 s
    await site('/', { cookie }).expect(200);
    t.clock.advance(PAGES_ACCESS_CACHE_MS + 1_000);
    await site('/', { cookie }).expect(403);

    const { s: os2, req: o2 } = await sessionOf(owner);
    const ownerCookie = await login(o2);
    await request(t.http).post('/api/v1/auth/logout').set('Cookie', `__Host-tayyar_session=${os2.token}`).set('Origin', 'http://127.0.0.1:3000').set('X-CSRF-Token', os2.csrf).expect(204);
    t.clock.advance(PAGES_ACCESS_CACHE_MS + 1_000);
    await site('/', { cookie: ownerCookie }).expect(302);

    const ownerCookie2 = await login(o);
    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { suspendedAt: new Date(), suspendedReason: 'Deneme durdurma' } });
    await site('/', { cookie: ownerCookie2 }).expect(404);
    await o.post('/api/v1/pages-auth', { site: label }).expect(404);
    await t.prisma.pagesSite.update({ where: { id: siteId }, data: { suspendedAt: null, suspendedReason: null } });
    await site('/', { cookie: ownerCookie2 }).expect(200);
  });

  it('O4: codes last 60 seconds and belong to the app session that asked', async () => {
    const { url } = PagesAuthResponseSchema.parse((await o.post('/api/v1/pages-auth', { site: label }).expect(200)).body);
    t.clock.advance(61_000);
    await site(new URL(url).pathname + new URL(url).search).expect(400);

    const { req } = await sessionOf(owner);
    const fresh = PagesAuthResponseSchema.parse((await req.post('/api/v1/pages-auth', { site: label }).expect(200)).body);
    // the app session that asked ends before the code is used
    await t.prisma.session.updateMany({ where: { id: (await t.prisma.pagesAuthCode.findFirstOrThrow({ where: { siteId }, orderBy: { createdAt: 'desc' } })).sessionId }, data: { revokedAt: new Date() } });
    await site(new URL(fresh.url).pathname + new URL(fresh.url).search).expect(400);
  });

  it('O2: previews are served from their own host while the pull request is open', async () => {
    const cookie = await login(o, prNumber);
    expect((await site('/', { cookie, preview: prNumber }).expect(200)).text).toBe('<h1>Önizleme</h1>\n');
    // the site cookie and the preview cookie are not interchangeable
    const siteCookie = await login(o);
    await site('/', { cookie: siteCookie, preview: prNumber }).expect(302);
    await site('/', { cookie, preview: undefined }).expect(302);

    await o.post(`/api/v1/repos/${owner.username}/site/pulls/${prNumber}/close`, {}).expect(200);
    await site('/', { cookie, preview: prNumber }).expect(404);
    await o.post('/api/v1/pages-auth', { site: label, preview: prNumber }).expect(404, /pages_preview_not_found/);
  });

  it('cleanup removes ended codes and site logins', async () => {
    t.clock.advance(13 * 3_600_000);
    const result = await t.app.get(CleanupJobs).cleanupPagesLogins();
    expect(result).toMatchObject({ job: 'pages_logins', ran: true });
    expect(await t.prisma.pagesAuthCode.count({ where: { siteId } })).toBe(0);
    expect(await t.prisma.pagesSession.count({ where: { siteId } })).toBe(0);
  });
});
