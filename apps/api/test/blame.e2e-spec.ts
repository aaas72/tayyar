import { BlameSchema, RepositorySchema, WebCommitResponseSchema, type Blame } from '@tayyar/shared';
import request from 'supertest';
import { vi } from 'vitest';
import type { User } from '../src/generated/prisma/client.js';
import { GitTimeoutError } from '../src/modules/git/git.errors.js';
import { GitReader } from '../src/modules/git/git-reader.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';

type Session = ReturnType<typeof as>;
type Change = { op: 'put'; path: string; encoding: 'utf8' | 'base64'; content: string };

const XSS = '<img src=x onerror="alert(1)">';

/**
 * Blame (PHASE_18 plan P18-04; ADR-069; criteria B1, B5, B6, B7): commits by
 * two people through the web commit API, blame read over HTTP.
 */
describe('blame (e2e)', { timeout: 60_000 }, () => {
  let t: TestApp;
  let owner: User;
  let dev: User;
  let o: Session;
  let d: Session;
  let x: Session;
  let repo: string;
  const heads: string[] = [];

  const put = (path: string, content: string): Change => ({ op: 'put', path, encoding: 'utf8', content });
  const commit = async (s: Session, changes: Change[], message: string) => {
    const res = await s.post(`/api/v1/repos/${repo}/commits`, { branch: 'main', baseOid: heads.at(-1) ?? null, message, changes, target: { kind: 'direct' } });
    if (res.status !== 201) throw new Error(`commit ${res.status}: ${JSON.stringify(res.body)}`);
    heads.push(WebCommitResponseSchema.parse(res.body).commit);
  };
  const url = (path: string, ref: string) => `/api/v1/repos/${repo}/blame?ref=${encodeURIComponent(ref)}&path=${encodeURIComponent(path)}`;
  const blame = async (s: Session, path: string, ref = 'main'): Promise<Blame> => BlameSchema.parse((await s.get(url(path, ref)).expect(200)).body);
  /** The error code of a refused blame. */
  const fail = async (s: Session, path: string, ref: string, status: number): Promise<string> => (await s.get(url(path, ref)).expect(status)).body.message;
  const owners = (b: Blame) => b.lines.map((_, i) => b.ranges.find((r) => r.start <= i + 1 && i + 1 < r.start + r.count)!.commit);

  beforeAll(async () => {
    t = await createTestApp({ SCHEDULER_ENABLED: false });
    owner = await createUser(t);
    dev = await createUser(t);
    const stranger = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    d = as(t, await activeSession(t, dev));
    x = as(t, await activeSession(t, stranger));
    repo = `${owner.username}/${RepositorySchema.parse((await o.post(`/api/v1/repos/${owner.username}`, { slug: 'blame' }).expect(201)).body).slug}`;
    await o.post(`/api/v1/repos/${repo}/collaborators`, { username: dev.username, role: 'DEVELOPER' }).expect(201);
    await commit(o, [put('src/app.ts', 'bir\niki\nüç\n'), put('img.png', '')], `İlk ${XSS}`);
    await commit(d, [put('src/app.ts', `bir\nİKİ\nüç\n${XSS}\n`)], 'İkinci satır');
  });
  afterAll(async () => {
    await t.close();
  });

  it('every line with its commit, author and subject; text stays text (B1, B7)', async () => {
    const [c1, c2] = heads as [string, string];
    const b = await blame(o, 'src/app.ts');
    expect(b).toMatchObject({ ref: 'main', commit: c2, path: 'src/app.ts', lines: ['bir', 'İKİ', 'üç', XSS] });
    expect(owners(b)).toEqual([c1, c2, c1, c2]);
    expect(b.ranges.map((r) => [r.start, r.count])).toEqual([[1, 1], [2, 1], [3, 1], [4, 1]]);
    expect(b.commits[c1]).toMatchObject({ summary: `İlk ${XSS}`, boundary: true, previous: null });
    expect(b.commits[c2]).toMatchObject({ summary: 'İkinci satır', boundary: false, previous: { oid: c1, path: 'src/app.ts' } });
    expect([b.commits[c1]!.author, b.commits[c2]!.author]).toEqual([owner.displayName, dev.displayName]);
    // no e-mail addresses in the answer
    expect(JSON.stringify(b)).not.toContain('@');

    // an older commit, by id
    const old = await blame(o, 'src/app.ts', c1);
    expect(old.lines).toEqual(['bir', 'iki', 'üç']);
    expect(new Set(owners(old))).toEqual(new Set([c1]));
  });

  it('the same commit and path are answered from memory: git runs once', async () => {
    const reader = t.app.get(GitReader);
    const spy = vi.spyOn(reader, 'blame');
    try {
      await blame(o, 'src/app.ts', heads[0]!);
      await blame(d, 'src/app.ts', heads[0]!);
      await blame(o, 'src/app.ts', 'main');
      // heads[0] was blamed in the first test already; main too
      expect(spy).not.toHaveBeenCalled();
      // a path not asked for yet does run git (the spy sees calls), then only once
      expect((await blame(o, 'img.png', heads[0]!)).lines).toEqual([]);
      await blame(o, 'img.png', heads[0]!);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('who may read: a stranger gets 404, an api:read token works (B6)', async () => {
    await fail(x, 'src/app.ts', 'main', 404);
    await request(t.http).get(`/api/v1/repos/${repo}/blame?ref=main&path=src/app.ts`).expect(401);
    const token = (await o.post('/api/v1/auth/tokens', { name: 'okuma', scopes: ['api:read'], expiresInDays: 1 }).expect(201)).body.token as string;
    const res = await request(t.http).get(`/api/v1/repos/${repo}/blame?ref=main&path=src/app.ts`).set('Authorization', `Bearer ${token}`).expect(200);
    expect(BlameSchema.parse(res.body).lines).toHaveLength(4);
  });

  it('binary, too large, directories, missing paths and refs are explained (B5)', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString('base64');
    await commit(
      o,
      [
        { op: 'put', path: 'img.png', encoding: 'base64', content: png },
        put('nul.txt', 'a\u0000b\n'),
        put('uzun.txt', Array.from({ length: 5_001 }, (_, i) => `satır ${i}`).join('\n') + '\n'),
        put('tam.txt', Array.from({ length: 5_000 }, (_, i) => `satır ${i}`).join('\n') + '\n'),
        put('buyuk.txt', 'x'.repeat(1024 * 1024 + 1)),
      ],
      'Sınırlar',
    );
    expect(await fail(o, 'img.png', 'main', 422)).toBe('blame_binary');
    expect(await fail(o, 'nul.txt', 'main', 422)).toBe('blame_binary');
    expect(await fail(o, 'uzun.txt', 'main', 422)).toBe('blame_too_large');
    expect(await fail(o, 'buyuk.txt', 'main', 422)).toBe('blame_too_large');
    expect((await blame(o, 'tam.txt')).lines).toHaveLength(5_000);
    expect(await fail(o, 'src', 'main', 400)).toBe('not_a_file');
    expect(await fail(o, 'yok.txt', 'main', 404)).toBe('path_not_found');
    expect(await fail(o, 'src/app.ts', 'yok', 404)).toBe('ref_not_found');
    await o.get(`/api/v1/repos/${repo}/blame?ref=main&path=${encodeURIComponent('../etc/passwd')}`).expect(400);

    // git past the time limit (killed by the runner, unit test): 503 blame_timeout, and the next request works
    const spy = vi.spyOn(t.app.get(GitReader), 'blame').mockRejectedValueOnce(new GitTimeoutError('git blame timed out after 10000 ms'));
    try {
      // src/app.ts at the newest commit: not asked for yet, so not in the cache
      expect(await fail(o, 'src/app.ts', heads.at(-1)!, 503)).toBe('blame_timeout');
    } finally {
      spy.mockRestore();
    }
    expect((await blame(o, 'src/app.ts', heads.at(-1)!)).lines).toHaveLength(4);
  });
});
