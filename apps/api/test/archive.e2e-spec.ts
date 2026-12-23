import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { RepositorySchema } from '@tayyar/shared';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { ArchiveCacheJob } from '../src/modules/repositories/archive-cache.job.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, tagCommit } from './helpers/git-fixture.js';

/** supertest: collect the body as bytes whatever the content type. */
const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

/** Names in a ustar archive (no long names in these fixtures). */
function tarNames(tar: Buffer): string[] {
  const names: string[] = [];
  for (let off = 0; off + 512 <= tar.length; ) {
    const name = tar.subarray(off, off + 100).toString('utf8').replace(/\0.*$/s, '');
    if (!name) break;
    const size = parseInt(tar.subarray(off + 124, off + 136).toString('latin1').replace(/\0.*$/s, '').trim() || '0', 8);
    const type = String.fromCharCode(tar[off + 156]!);
    if (type !== 'g' && type !== 'x') names.push(name);
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

/**
 * Archive downloads (PHASE_8 plan P8-06, ADR-044 §8, criterion H7): zip and
 * tar.gz of branches, tags and commits; headers; export-ignore; cache;
 * limits; permissions.
 */
describe('archive download (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let ns: string;
  let gitDir: string;
  let repositoryId: string;
  let main: string;
  let s: ReturnType<typeof as>;

  const url = (ref: string, format?: string) => `/api/v1/repos/${ns}/demo/download?${new URLSearchParams({ ref, ...(format ? { format } : {}) })}`;
  const get = (session: ReturnType<typeof as>, path: string, status = 200) => session.get(path).buffer(true).parse(binary).expect(status);
  const cacheDir = () => join(t.gitRoot, 'cache', 'archives', repositoryId);
  const cached = () => (existsSync(cacheDir()) ? readdirSync(cacheDir()) : []);

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    s = as(t, await activeSession(t, owner));
    const repo = RepositorySchema.parse((await s.post(`/api/v1/repos/${ns}`, { slug: 'demo' }).expect(201)).body);
    repositoryId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    main = commitFiles(
      gitDir,
      [
        { path: 'README.md', content: '# demo\n' },
        { path: 'src/index.ts', content: 'export const x = 1;\n' },
        { path: 'internal/secret.txt', content: 'gizli\n' },
        { path: '.gitattributes', content: 'internal export-ignore\n' },
      ],
      { branch: 'main', message: 'first' },
    );
    commitFiles(gitDir, [{ path: 'feature.txt', content: 'f\n' }], { branch: 'feature/x', message: 'feature', parent: main });
    tagCommit(gitDir, 'v1.0.0', main, true);
    await t.prisma.repository.update({ where: { id: repositoryId }, data: { isEmpty: false } });
  });

  afterAll(async () => {
    await t.close();
  });

  it('serves a zip of a branch as an attachment with safe headers; export-ignore applies', async () => {
    const res = await get(s, url('main'));
    const body = res.body as Buffer;
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="demo-main.zip"; filename*=UTF-8''demo-main.zip`);
    expect(res.headers['content-length']).toBe(String(body.length));
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(body.subarray(0, 4).toString('latin1')).toBe('PK\x03\x04');
    const listing = body.toString('latin1');
    expect(listing).toContain('demo-main/README.md');
    expect(listing).toContain('demo-main/src/index.ts');
    expect(listing).not.toContain('secret.txt');
  });

  it('serves tar.gz of a tag, a branch with "/" and a commit id', async () => {
    const tag = await get(s, url('v1.0.0', 'tar.gz'));
    expect(tag.headers['content-type']).toBe('application/gzip');
    expect(tag.headers['content-disposition']).toContain('filename="demo-v1.0.0.tar.gz"');
    expect(tarNames(gunzipSync(tag.body as Buffer))).toEqual(expect.arrayContaining(['demo-v1.0.0/README.md', 'demo-v1.0.0/src/index.ts']));
    const feature = await get(s, url('feature/x', 'tar.gz'));
    expect(feature.headers['content-disposition']).toContain('filename="demo-feature-x.tar.gz"');
    expect(tarNames(gunzipSync(feature.body as Buffer))).toContain('demo-feature-x/feature.txt');
    const commit = await get(s, url(main, 'zip'));
    expect(commit.headers['content-disposition']).toContain(`filename="demo-${main}.zip"`);
  });

  it('builds once: repeated and concurrent requests share the cached file; the job removes it after an hour', async () => {
    await t.app.get(ArchiveCacheJob).run(new Date(Date.now() + 2 * 3_600_000));
    expect(cached()).toEqual([]);
    const bodies = await Promise.all(Array.from({ length: 5 }, () => get(s, url('main', 'tar.gz')).then((r) => r.body as Buffer)));
    for (const b of bodies) expect(b.equals(bodies[0]!)).toBe(true);
    expect(cached()).toHaveLength(1);
    await get(s, url('main', 'tar.gz'));
    await get(s, url('main', 'zip'));
    expect(cached()).toHaveLength(2);
    expect(await t.app.get(ArchiveCacheJob).run(new Date())).toBe(0);
    expect(await t.app.get(ArchiveCacheJob).run(new Date(Date.now() + 2 * 3_600_000))).toBe(2);
    expect(existsSync(cacheDir())).toBe(false);
  });

  it('validates the query; unknown refs are 404', async () => {
    for (const q of ['format=tar&ref=main', 'ref=--output%3D%2Ftmp%2Fx', 'ref=main~1', 'ref=main&format=zip&extra=1', 'format=zip']) {
      await s.get(`/api/v1/repos/${ns}/demo/download?${q}`).expect(400);
    }
    expect((await s.get(url('nope')).expect(404)).body.message).toBe('ref_not_found');
    const empty = RepositorySchema.parse((await s.post(`/api/v1/repos/${ns}`, { slug: 'empty' }).expect(201)).body);
    expect(empty.isEmpty).toBe(true);
    expect((await s.get(`/api/v1/repos/${ns}/empty/download?ref=main`).expect(404)).body.message).toBe('ref_not_found');
  });

  it('readers and api:read tokens download; strangers and anonymous callers do not', async () => {
    const reporter = await createUser(t);
    await s.post(`/api/v1/repos/${ns}/demo/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
    await get(as(t, await activeSession(t, reporter)), url('main'));
    const stranger = as(t, await activeSession(t, await createUser(t)));
    await stranger.get(url('main')).expect(404);
    await request(t.http).get(url('main')).expect(401);
    const token = (await s.post('/api/v1/auth/tokens', { name: 'dl', scopes: ['api:read'], expiresInDays: 1 }).expect(201)).body.token as string;
    await request(t.http).get(url('main')).set('Authorization', `Bearer ${token}`).buffer(true).parse(binary).expect(200);
    const gitOnly = (await s.post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:read'], expiresInDays: 1 }).expect(201)).body.token as string;
    await request(t.http).get(url('main')).set('Authorization', `Bearer ${gitOnly}`).expect(403);
  });

  it('refuses an archive over GIT_ARCHIVE_MAX_BYTES with 413 and leaves nothing behind', async () => {
    const small = await createTestApp({ GIT_ARCHIVE_MAX_BYTES: 4_096 });
    try {
      const user = await createUser(small);
      await small.prisma.namespace.create({ data: { path: user.username, kind: 'USER', userId: user.id } });
      const us = as(small, await activeSession(small, user));
      const repo = RepositorySchema.parse((await us.post(`/api/v1/repos/${user.username}`, { slug: 'big' }).expect(201)).body);
      commitFiles(small.app.get(RepoStorage).pathFor(repo.id), [{ path: 'noise.bin', content: randomBytes(64 * 1024) }], { branch: 'main' });
      const res = await us.get(`/api/v1/repos/${user.username}/big/download?ref=main&format=tar.gz`).expect(413);
      expect(res.body.message).toBe('archive_too_large');
      const dir = join(small.gitRoot, 'cache', 'archives', repo.id);
      expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
      await us.get(`/api/v1/repos/${user.username}/big/download?ref=main&format=tar.gz`).expect(413);
    } finally {
      await small.close();
    }
  });
});
