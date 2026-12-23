import { RepositorySchema } from '@tayyar/shared';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { activeSession, as, cookie, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';

/**
 * Smart HTTP with the real git client (PHASE_5 plan E1, E3, E4, E7):
 * clone, fetch and push over protocol v0 and v2, Basic PAT, scopes,
 * repository visibility and the refused-push audit.
 */
describe('Git over HTTPS (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let o: ReturnType<typeof as>;
  let ns: string;
  const tokens: Record<string, string> = {};

  const session = async (user: User) => as(t, await activeSession(t, user));
  const pat = async (s: ReturnType<typeof as>, scopes: string[]) =>
    (await s.post('/api/v1/auth/tokens', { name: scopes.join('+'), scopes, expiresInDays: 1 }).expect(201)).body.token as string;
  const url = (user: string, token: string, repo = 'app', namespace = ns) =>
    `http://${user}:${token}@127.0.0.1:${port}/git/${namespace}/${repo}.git`;
  const basic = (user: string, token: string) => `Basic ${Buffer.from(`${user}:${token}`).toString('base64')}`;

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'app' }).expect(201)).body);
    tokens.write = await pat(o, ['repository:write']);
    tokens.read = await pat(o, ['repository:read']);
    tokens.api = await pat(o, ['api:write']);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('push, clone and fetch (E1)', () => {
    let work: Awaited<ReturnType<typeof workdir>>;
    let first: string;

    it('pushes the first commit into the empty repository', async () => {
      work = await workdir();
      first = await work.commit('README.md', '# app\n');
      await gitOk(['push', '-q', url(ns, tokens.write!), 'main'], { cwd: work.dir });
      const refs = (await o.get(`/api/v1/repos/${ns}/app/refs`).expect(200)).body;
      expect(refs.branches).toEqual([{ name: 'main', oid: first }]);
      // The repository lists show when it was last pushed to (ADR-055 §2).
      expect((await o.get(`/api/v1/repos/${ns}/app`).expect(200)).body.pushedAt).toEqual(expect.any(String));
    });

    it.each(['0', '2'])('clones with protocol v%s and a read-only token', async (version) => {
      const target = join(work.dir, '..', `clone-v${version}-${Date.now()}`);
      const res = await git(['-c', `protocol.version=${version}`, 'clone', '-q', url(ns, tokens.read!), target], {
        env: { GIT_TRACE_PACKET: '0' },
      });
      expect(res.code).toBe(0);
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe('# app\n');
      expect(await gitOk(['rev-parse', 'HEAD'], { cwd: target })).toBe(first);
    });

    it('serves protocol v2 when asked for it (capability advertisement, no service line)', async () => {
      const res = await request(t.http)
        .get(`/git/${ns}/app.git/info/refs`)
        .query({ service: 'git-upload-pack' })
        .set('Authorization', basic(ns, tokens.read!))
        .set('Git-Protocol', 'version=2')
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(res.headers['content-type']).toBe('application/x-git-upload-pack-advertisement');
      expect(res.headers['cache-control']).toContain('no-cache');
      const text = (res.body as Buffer).toString('latin1');
      expect(text.startsWith('000eversion 2\n')).toBe(true);
      expect(text).not.toContain('# service=');
    });

    it('fetches a later push, then pushes a branch and a deletion', async () => {
      const target = join(work.dir, '..', `fetch-${Date.now()}`);
      await gitOk(['clone', '-q', url(ns, tokens.read!), target]);
      const second = await work.commit('src/a.txt', 'a\n');
      await gitOk(['push', '-q', url(ns, tokens.write!), 'main', 'main:feature/x'], { cwd: work.dir });
      await gitOk(['fetch', '-q', 'origin'], { cwd: target });
      expect(await gitOk(['rev-parse', 'origin/main'], { cwd: target })).toBe(second);
      expect(await gitOk(['rev-parse', 'origin/feature/x'], { cwd: target })).toBe(second);
      await gitOk(['push', '-q', url(ns, tokens.write!), ':feature/x'], { cwd: work.dir });
      const refs = (await o.get(`/api/v1/repos/${ns}/app/refs`).expect(200)).body;
      expect(refs.branches.map((b: { name: string }) => b.name)).toEqual(['main']);
    });

    it('accepts a gzip request body and rejects a corrupt one', async () => {
      const post = (body: Buffer) =>
        request(t.http)
          .post(`/git/${ns}/app.git/git-upload-pack`)
          .set('Authorization', basic(ns, tokens.read!))
          .set('Content-Type', 'application/x-git-upload-pack-request')
          .set('Content-Encoding', 'gzip')
          .send(body);
      await post(gzipSync(Buffer.from('0000'))).expect(200);
      const bad = await post(Buffer.from('not gzip at all')).expect(400);
      expect(bad.text).toBe('Invalid request body\n');
    });
  });

  describe('authentication and scopes (E3)', () => {
    const refs = (path = `/git/${ns}/app.git/info/refs`, service = 'git-upload-pack') => request(t.http).get(path).query({ service });

    it('challenges a request without credentials, for existing and missing repositories alike', async () => {
      for (const path of [`/git/${ns}/app.git/info/refs`, `/git/${ns}/nope.git/info/refs`, '/git/nobody/x.git/info/refs']) {
        const res = await refs(path).expect(401);
        expect(res.headers['www-authenticate']).toBe('Basic realm="Tayyar", charset="UTF-8"');
      }
    });

    it('refuses a wrong token, a username that is not the owner and the account password', async () => {
      const stranger = await createUser(t);
      for (const auth of [basic(ns, 'tyrp_wrong'), basic(stranger.username, tokens.read!), basic(ns, 'mavi bisiklet sabah yedide')]) {
        const res = await refs().set('Authorization', auth).expect(401);
        expect(res.headers['www-authenticate']).toContain('Basic');
      }
    });

    it('ignores session cookies and bearer tokens', async () => {
      const s = await activeSession(t, owner);
      await refs().set('Cookie', cookie(s.token)).expect(401);
      await refs().set('Authorization', `Bearer ${tokens.read}`).expect(401);
    });

    it('accepts the owner name in any case', async () => {
      await refs().set('Authorization', basic(ns.toUpperCase(), tokens.read!)).expect(200);
    });

    it('needs repository:* scopes: api:* tokens are refused, read tokens cannot push', async () => {
      const api = await refs().set('Authorization', basic(ns, tokens.api!)).expect(403);
      expect(api.text).toBe('The token needs the repository:read scope\n');
      await refs(undefined, 'git-receive-pack').set('Authorization', basic(ns, tokens.read!)).expect(403);
      await refs(undefined, 'git-receive-pack').set('Authorization', basic(ns, tokens.write!)).expect(200);

      const work = await workdir();
      await work.commit('x.txt', 'x');
      const push = await git(['push', url(ns, tokens.read!), 'HEAD:refs/heads/nope'], { cwd: work.dir });
      expect(push.code).not.toBe(0);
      expect(push.stderr).toContain('403');
    });

    it('does not accept repository tokens on the REST API', async () => {
      await request(t.http).get('/api/v1/user').set('Authorization', `Bearer ${tokens.write}`).expect(403);
    });
  });

  describe('repository access (E3, E4)', () => {
    let reporter: User;
    let reporterToken: string;

    beforeAll(async () => {
      reporter = await createUser(t);
      await o.post(`/api/v1/repos/${ns}/app/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
      reporterToken = await pat(await session(reporter), ['repository:write']);
    });

    it('a stranger gets the same 404 for a hidden and a missing repository', async () => {
      const stranger = await createUser(t);
      const token = await pat(await session(stranger), ['repository:write']);
      const hidden = await request(t.http)
        .get(`/git/${ns}/app.git/info/refs`)
        .query({ service: 'git-upload-pack' })
        .set('Authorization', basic(stranger.username, token))
        .expect(404);
      const missing = await request(t.http)
        .get(`/git/${ns}/missing.git/info/refs`)
        .query({ service: 'git-upload-pack' })
        .set('Authorization', basic(stranger.username, token))
        .expect(404);
      expect(hidden.text).toBe('Repository not found\n');
      expect(missing.text).toBe(hidden.text);
      const clone = await git(['clone', url(stranger.username, token), join(t.gitRoot, '..', `x-${Date.now()}`)]);
      expect(clone.code).not.toBe(0);
    });

    it('a REPORTER clones but cannot push; the refusal is audited', async () => {
      const target = join(t.gitRoot, '..', `rep-${Date.now()}`);
      await gitOk(['clone', '-q', url(reporter.username, reporterToken), target]);
      await gitOk(['commit', '-q', '--allow-empty', '-m', 'nope'], { cwd: target });
      const push = await git(['push', 'origin', 'HEAD:main'], { cwd: target });
      expect(push.code).not.toBe(0);
      expect(push.stderr).toContain('Permission denied');
      const audit = await t.prisma.auditLog.findFirst({
        where: { action: 'git.push.rejected', actorId: reporter.id },
        orderBy: { occurredAt: 'desc' },
      });
      expect(audit).toMatchObject({ actorType: 'TOKEN', targetType: 'repository' });
      expect(audit?.metadata).toMatchObject({ transport: 'https', reason: 'insufficient_permission', credential: 'pat' });
    });

    it('an archived repository is cloned but not pushed to', async () => {
      await o.post(`/api/v1/repos/${ns}/app/archive`, {}).expect(200);
      try {
        await gitOk(['clone', '-q', url(ns, tokens.read!), join(t.gitRoot, '..', `arch-${Date.now()}`)]);
        const res = await request(t.http)
          .get(`/git/${ns}/app.git/info/refs`)
          .query({ service: 'git-receive-pack' })
          .set('Authorization', basic(ns, tokens.write!))
          .expect(403);
        expect(res.text).toBe('This repository is archived (read-only)\n');
      } finally {
        await o.post(`/api/v1/repos/${ns}/app/unarchive`, {}).expect(200);
      }
    });

    it('an ADMIN outside the repository clones it and the access is audited', async () => {
      const admin = await createUser(t, { role: 'ADMIN' });
      const token = await pat(await session(admin), ['repository:read']);
      await gitOk(['clone', '-q', url(admin.username, token), join(t.gitRoot, '..', `adm-${Date.now()}`)]);
      const audit = await t.prisma.auditLog.findFirst({ where: { action: 'admin.repository.accessed', actorId: admin.id } });
      expect(audit).toMatchObject({ actorType: 'TOKEN' });
    });

    it('a suspended user is refused at once (E4)', async () => {
      const user = await createUser(t);
      await o.post(`/api/v1/repos/${ns}/app/collaborators`, { username: user.username, role: 'DEVELOPER' }).expect(201);
      const token = await pat(await session(user), ['repository:write']);
      const refs = () =>
        request(t.http).get(`/git/${ns}/app.git/info/refs`).query({ service: 'git-receive-pack' }).set('Authorization', basic(user.username, token));
      await refs().expect(200);
      await t.prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
      await refs().expect(401);
    });
  });

  describe('protocol surface and injection (E7)', () => {
    const auth = () => basic(ns, tokens.write!);

    it('serves no dumb HTTP and no other service', async () => {
      await request(t.http).get(`/git/${ns}/app.git/info/refs`).set('Authorization', auth()).expect(404);
      for (const service of ['git-upload-archive', 'upload-pack', 'git-upload-pack ', '']) {
        await request(t.http).get(`/git/${ns}/app.git/info/refs`).query({ service }).set('Authorization', auth()).expect(404);
      }
      for (const path of ['HEAD', 'objects/info/packs', 'config', 'git-upload-archive']) {
        const res = await request(t.http).get(`/git/${ns}/app.git/${path}`).set('Authorization', auth());
        expect(res.status).toBe(404);
      }
    });

    it('requires the Git content type on POST (no cross-site simple requests)', async () => {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/x-git-receive-pack-request']) {
        await request(t.http).post(`/git/${ns}/app.git/git-upload-pack`).set('Authorization', auth()).set('Content-Type', type).send('0000').expect(415);
      }
      await request(t.http)
        .post(`/git/${ns}/app.git/git-upload-pack`)
        .set('Authorization', auth())
        .set('Content-Type', 'application/x-git-upload-pack-request')
        .set('Content-Encoding', 'br')
        .send('0000')
        .expect(415);
    });

    it('is not reachable under /api', async () => {
      await request(t.http).get(`/api/git/${ns}/app.git/info/refs`).query({ service: 'git-upload-pack' }).set('Authorization', auth()).expect(404);
    });

    it('treats hostile names as unknown repositories without side effects', async () => {
      const marker = join(t.gitRoot, 'pwned');
      const names: Array<[string, string]> = [
        [ns, '-oProxyCommand=touch%20pwned.git'],
        [ns, '--upload-pack=touch%20pwned.git'],
        [ns, '..%2F..%2Fetc.git'],
        [ns, 'app'],
        [ns, '%24(touch%20pwned).git'],
        [ns, 'app.git.git'],
        ['--help', 'app.git'],
        ['..', 'app.git'],
        [`${ns}%00`, 'app.git'],
      ];
      for (const [namespace, repo] of names) {
        const res = await request(t.http).get(`/git/${namespace}/${repo}/info/refs`).query({ service: 'git-upload-pack' }).set('Authorization', auth());
        expect([400, 404]).toContain(res.status);
      }
      expect(existsSync(marker)).toBe(false);
    });
  });
});

/**
 * Push size limit (PHASE_5 plan E13, ADR-040 §14): git's own
 * receive.maxInputSize refuses a pack over GIT_PUSH_MAX_BYTES; no ref moves.
 */
describe('Git over HTTPS: push size limit (e2e)', () => {
  const LIMIT = 64 * 1024;
  let t: TestApp;
  let port: number;
  let ns: string;
  let o: ReturnType<typeof as>;
  let token: string;

  beforeAll(async () => {
    t = await createTestApp({ GIT_PUSH_MAX_BYTES: LIMIT }, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    const owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = as(t, await activeSession(t, owner));
    await o.post(`/api/v1/repos/${ns}`, { slug: 'app' }).expect(201);
    token = (await o.post('/api/v1/auth/tokens', { name: 'w', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token as string;
  });

  afterAll(async () => {
    await t.close();
  });

  it('accepts a small push and refuses larger ones without moving refs', async () => {
    const url = `http://${ns}:${token}@127.0.0.1:${port}/git/${ns}/app.git`;
    const work = await workdir();
    const first = await work.commit('README.md', '# small\n');
    await gitOk(['push', '-q', url, 'main'], { cwd: work.dir });

    // Incompressible, a few times the limit: git's receive.maxInputSize.
    await work.commit('mid.txt', randomBytes(4 * LIMIT).toString('base64'));
    const mid = await git(['push', url, 'main'], { cwd: work.dir });
    expect(mid.code).not.toBe(0);
    expect(mid.stderr).toMatch(/pack exceeds maximum allowed size|unpack failed|remote unpack/i);

    // Far beyond the limit and the HTTP slack (1 MiB, byte-limit.spec.ts):
    // git stops reading first, either way the push fails.
    await work.commit('big.txt', randomBytes(2 * 1024 * 1024).toString('base64'));
    const big = await git(['push', url, 'main'], { cwd: work.dir });
    expect(big.code).not.toBe(0);

    const refs = (await o.get(`/api/v1/repos/${ns}/app/refs`).expect(200)).body;
    expect(refs.branches).toEqual([{ name: 'main', oid: first }]);
    // Three real pushes with megabytes of random data: well over the 5 s default when the suite runs in parallel.
  }, 60_000);
});
