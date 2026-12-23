import { RepositorySchema } from '@tayyar/shared';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { HookContextService } from '../src/modules/git-transport/hook-context.service.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { git, gitOk, workdir } from './helpers/git-client.js';
import { gitSync } from './helpers/git-fixture.js';

/**
 * Push hooks (PHASE_5 plan E5, E6, E8): pre-receive rules, post-receive
 * bookkeeping, fail-closed behaviour and the internal listener.
 */
describe('push hooks (e2e)', () => {
  let t: TestApp;
  let port: number;
  let owner: User;
  let ownerToken: string;
  let ns: string;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const pat = async (user: User) =>
    (await (await session(user)).post('/api/v1/auth/tokens', { name: 'git', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body
      .token as string;
  const url = (user: string, token: string, repo: string) => `http://${user}:${token}@127.0.0.1:${port}/git/${ns}/${repo}.git`;

  async function createRepo(slug: string, extra: Record<string, unknown> = {}) {
    const o = await session(owner);
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug, ...extra }).expect(201)).body);
    return { repo, gitDir: t.app.get(RepoStorage).pathFor(repo.id) };
  }

  beforeAll(async () => {
    t = await createTestApp({}, false, { internal: true });
    await t.app.listen(0, '127.0.0.1');
    port = ((t.http as Server).address() as AddressInfo).port;
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    ownerToken = await pat(owner);
  });

  afterAll(async () => {
    await t.close();
  });

  describe('installation', () => {
    it('writes executable hooks that run this Node binary', () => {
      const hooks = join(t.gitRoot, 'hooks');
      for (const name of ['pre-receive', 'post-receive']) {
        const file = join(hooks, name);
        expect(statSync(file).mode & 0o777).toBe(0o500);
        expect(readFileSync(file, 'utf8').split('\n')[0]).toBe(`#!${process.execPath}`);
      }
      expect(JSON.parse(readFileSync(join(hooks, 'package.json'), 'utf8'))).toEqual({ type: 'commonjs' });
    });
  });

  describe('post-receive (E6)', () => {
    it('records the push, pushed_at, is_empty and picks the default branch of an empty repository', async () => {
      const { repo } = await createRepo('first');
      expect(repo).toMatchObject({ isEmpty: true, defaultBranch: 'main' });
      const work = await workdir();
      const head = await work.commit('a.txt', 'a');
      const push = await git(['push', url(ns, ownerToken, 'first'), 'HEAD:refs/heads/trunk'], { cwd: work.dir });
      expect(push.code).toBe(0);
      expect(push.stderr).toContain('remote: Tayyar: default branch set to trunk.');

      const row = await t.prisma.repository.findUniqueOrThrow({ where: { id: repo.id } });
      expect(row).toMatchObject({ isEmpty: false, defaultBranch: 'trunk' });
      expect(row.pushedAt).not.toBeNull();
      const refs = (await (await session(owner)).get(`/api/v1/repos/${ns}/first/refs`).expect(200)).body;
      expect(refs.defaultBranch).toBe('trunk');

      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push', repositoryId: repo.id } });
      expect(audit).toMatchObject({ actorType: 'TOKEN', actorId: owner.id });
      expect(audit.metadata).toMatchObject({
        transport: 'https',
        credential: 'pat',
        refCount: 1,
        refs: [{ ref: 'refs/heads/trunk', oldOid: '0'.repeat(40), newOid: head, forced: false }],
      });
      const attempted = await t.prisma.auditLog.count({ where: { action: 'git.push.attempted', repositoryId: repo.id } });
      expect(attempted).toBe(1);
    });

    it('flags a force push in the audit record', async () => {
      await createRepo('force');
      const work = await workdir();
      await work.commit('a.txt', 'a');
      const second = await work.commit('a.txt', 'b');
      await gitOk(['push', '-q', url(ns, ownerToken, 'force'), 'main'], { cwd: work.dir });
      await gitOk(['reset', '-q', '--hard', 'HEAD~1'], { cwd: work.dir });
      const rewritten = await work.commit('c.txt', 'c');
      await gitOk(['push', '-q', '--force', url(ns, ownerToken, 'force'), 'main'], { cwd: work.dir });
      const audit = await t.prisma.auditLog.findFirstOrThrow({
        where: { action: 'git.push', metadata: { path: ['refs', '0', 'newOid'], equals: rewritten } },
      });
      expect(audit.metadata).toMatchObject({ refs: [{ ref: 'refs/heads/main', oldOid: second, newOid: rewritten, forced: true }] });
    });
  });

  describe('pre-receive rules (E5)', () => {
    let developer: User;
    let maintainer: User;
    let devToken: string;
    let maintainerToken: string;
    let work: Awaited<ReturnType<typeof workdir>>;
    let gitDir: string;

    beforeAll(async () => {
      ({ gitDir } = await createRepo('rules'));
      developer = await createUser(t);
      maintainer = await createUser(t);
      const o = await session(owner);
      await o.post(`/api/v1/repos/${ns}/rules/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
      await o.post(`/api/v1/repos/${ns}/rules/collaborators`, { username: maintainer.username, role: 'MAINTAINER' }).expect(201);
      devToken = await pat(developer);
      maintainerToken = await pat(maintainer);
      work = await workdir();
      await work.commit('a.txt', 'a');
      await gitOk(['push', '-q', url(ns, ownerToken, 'rules'), 'main'], { cwd: work.dir });
    });

    it('a DEVELOPER pushes branches but not tags; a MAINTAINER pushes tags', async () => {
      await gitOk(['push', '-q', url(developer.username, devToken, 'rules'), 'main:feature/dev'], { cwd: work.dir });
      await gitOk(['tag', 'v1'], { cwd: work.dir });
      const refused = await git(['push', url(developer.username, devToken, 'rules'), 'v1'], { cwd: work.dir });
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain('remote: Tayyar: refs/tags/v1: creating, moving or deleting tags needs the Maintainer role.');
      const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'git.push.rejected', actorId: developer.id } });
      expect(audit.metadata).toMatchObject({ reason: 'ref_rule', refs: ['refs/tags/v1'] });
      await gitOk(['push', '-q', url(maintainer.username, maintainerToken, 'rules'), 'v1'], { cwd: work.dir });
    });

    it('applies the platform hooks even when the repository config points elsewhere', async () => {
      const elsewhere = join(t.gitRoot, 'tmp', 'no-hooks');
      mkdirSync(elsewhere, { recursive: true });
      gitSync(gitDir, ['config', 'core.hooksPath', elsewhere]);
      try {
        await gitOk(['tag', 'v2'], { cwd: work.dir });
        const refused = await git(['push', url(developer.username, devToken, 'rules'), 'v2'], { cwd: work.dir });
        expect(refused.code).not.toBe(0);
        expect(refused.stderr).toContain('needs the Maintainer role');
      } finally {
        gitSync(gitDir, ['config', 'core.hooksPath', join(t.gitRoot, 'hooks')]);
      }
    });

    it('the default branch cannot be deleted; other branches can', async () => {
      const refused = await git(['push', url(ns, ownerToken, 'rules'), ':main'], { cwd: work.dir });
      expect(refused.code).not.toBe(0);
      expect(refused.stderr).toContain('refs/heads/main: the default branch cannot be deleted.');
      await gitOk(['push', '-q', url(ns, ownerToken, 'rules'), ':feature/dev'], { cwd: work.dir });
    });

    it('only branches and tags can be pushed', async () => {
      const notes = await git(['push', url(ns, ownerToken, 'rules'), 'main:refs/notes/x'], { cwd: work.dir });
      expect(notes.code).not.toBe(0);
      expect(notes.stderr).toContain('refs/notes/x: only branches (refs/heads/) and tags (refs/tags/) can be pushed.');
      const pull = await git(['push', url(ns, ownerToken, 'rules'), 'main:refs/pull/1/head'], { cwd: work.dir });
      expect(pull.code).not.toBe(0);
    });

    it('a write freeze and a full disk refuse pushes with a message', async () => {
      const freeze = join(t.gitRoot, 'write-freeze');
      writeFileSync(freeze, '');
      try {
        const refused = await git(['push', url(ns, ownerToken, 'rules'), 'main:frozen'], { cwd: work.dir });
        expect(refused.code).not.toBe(0);
        expect(refused.stderr).toContain('Tayyar is in maintenance (backup), writes are paused.');
      } finally {
        rmSync(freeze);
      }
      await gitOk(['push', '-q', url(ns, ownerToken, 'rules'), 'main:thawed'], { cwd: work.dir });
    });
  });

  describe('hook tokens and the internal listener (E5, E8)', () => {
    const internal = () => request(t.internal!.getHttpServer());
    const body = { updates: [{ oldOid: '0'.repeat(40), newOid: 'a'.repeat(40), ref: 'refs/heads/x' }], quarantine: null };

    it('the internal routes do not exist on the public listener', async () => {
      await request(t.http).post('/internal/hooks/pre-receive').send(body).expect(404);
      await request(t.http).post('/api/internal/hooks/pre-receive').send(body).expect(404);
    });

    it('refuses missing, forged and expired hook tokens', async () => {
      await internal().post('/internal/hooks/pre-receive').send(body).expect(401);
      const tokens = t.app.get(HookContextService);
      const { repo } = await createRepo('tokens');
      const principal = { user: { id: owner.id, username: owner.username, systemRole: owner.systemRole }, credential: { kind: 'pat' as const, id: 'x' } };
      const valid = tokens.issue(repo.id, principal, 'https');
      const [claims, mac] = valid.split('.');
      const forgedClaims = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(claims!, 'base64url').toString()), userId: 'someone' })).toString('base64url');
      await internal().post('/internal/hooks/pre-receive').set('Authorization', `Bearer ${forgedClaims}.${mac}`).send(body).expect(401);
      t.clock.advance(61 * 60 * 1000);
      try {
        await internal().post('/internal/hooks/pre-receive').set('Authorization', `Bearer ${valid}`).send(body).expect(401);
      } finally {
        t.clock.advance(-61 * 60 * 1000);
      }
    });

    it('refuses at push time when the token was revoked or the repository archived meanwhile', async () => {
      // A real commit: pre-receive reads the pushed objects for the secret scan (ADR-064).
      const { repo, gitDir } = await createRepo('late', { initReadme: true });
      const head = gitSync(gitDir, ['rev-parse', 'HEAD']);
      const body = { updates: [{ oldOid: '0'.repeat(40), newOid: head, ref: 'refs/heads/x' }], quarantine: null };
      const o = await session(owner);
      const created = (await o.post('/api/v1/auth/tokens', { name: 'late', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body;
      const tokens = t.app.get(HookContextService);
      const principal = { user: { id: owner.id, username: owner.username, systemRole: owner.systemRole }, credential: { kind: 'pat' as const, id: created.pat.id } };
      const pre = () => internal().post('/internal/hooks/pre-receive').set('Authorization', `Bearer ${tokens.issue(repo.id, principal, 'https')}`).send(body).expect(200);
      expect((await pre()).body).toEqual({ allow: true, messages: [] });
      await o.post(`/api/v1/repos/${ns}/late/archive`, {}).expect(200);
      expect((await pre()).body).toEqual({ allow: false, messages: ['Tayyar: this repository is archived (read-only).'] });
      await o.post(`/api/v1/repos/${ns}/late/unarchive`, {}).expect(200);
      await o.delete(`/api/v1/auth/tokens/${created.pat.id}`).expect(204);
      expect((await pre()).body).toEqual({ allow: false, messages: ['Tayyar: permission denied.'] });
    });

    it('validates the hook request body', async () => {
      const { repo } = await createRepo('bodies');
      const tokens = t.app.get(HookContextService);
      const principal = { user: { id: owner.id, username: owner.username, systemRole: owner.systemRole }, credential: { kind: 'pat' as const, id: 'x' } };
      const auth = `Bearer ${tokens.issue(repo.id, principal, 'https')}`;
      for (const bad of [
        { updates: [{ oldOid: 'zz', newOid: 'a'.repeat(40), ref: 'refs/heads/x' }], quarantine: null },
        { updates: [{ oldOid: '0'.repeat(40), newOid: 'a'.repeat(40), ref: 'refs/heads/\nx' }], quarantine: null },
        { ...body, extra: true },
      ]) {
        await internal().post('/internal/hooks/pre-receive').set('Authorization', auth).send(bad).expect(400);
      }
    });

    it('refuses a quarantine path outside the repository', async () => {
      const { repo, gitDir } = await createRepo('quarantine');
      const tokens = t.app.get(HookContextService);
      const created = (await (await session(owner)).post('/api/v1/auth/tokens', { name: 'q', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body;
      const principal = { user: { id: owner.id, username: owner.username, systemRole: owner.systemRole }, credential: { kind: 'pat' as const, id: created.pat.id } };
      const auth = `Bearer ${tokens.issue(repo.id, principal, 'https')}`;
      const outside = join(t.gitRoot, 'tmp', 'tmp_objdir-incoming-abc123');
      mkdirSync(outside, { recursive: true });
      for (const quarantine of [outside, join(gitDir, 'objects', 'pack'), '/etc']) {
        const res = await internal().post('/internal/hooks/pre-receive').set('Authorization', auth).send({ ...body, quarantine }).expect(200);
        expect(res.body).toEqual({ allow: false, messages: ['Tayyar: the push could not be verified.'] });
      }
    });
  });
});

describe('push hooks without the platform (e2e)', () => {
  it('refuses pushes when the internal API is unreachable (fail closed) or the disk is full', async () => {
    const t = await createTestApp({ GIT_MIN_FREE_BYTES: Number.MAX_SAFE_INTEGER }, false, { internal: true });
    try {
      await t.app.listen(0, '127.0.0.1');
      const port = ((t.http as Server).address() as AddressInfo).port;
      const owner = await createUser(t);
      await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
      const o = as(t, await activeSession(t, owner));
      await o.post(`/api/v1/repos/${owner.username}`, { slug: 'x' }).expect(201);
      const token = (await o.post('/api/v1/auth/tokens', { name: 'g', scopes: ['repository:write'], expiresInDays: 1 }).expect(201)).body.token;
      const remote = `http://${owner.username}:${token}@127.0.0.1:${port}/git/${owner.username}/x.git`;
      const work = await workdir();
      await work.commit('a.txt', 'a');

      const full = await git(['push', remote, 'main'], { cwd: work.dir });
      expect(full.code).not.toBe(0);
      expect(full.stderr).toContain('Tayyar storage is almost full, writes are paused.');

      await t.internal!.close();
      const down = await git(['push', remote, 'main'], { cwd: work.dir });
      expect(down.code).not.toBe(0);
      expect(down.stderr).toContain('Tayyar: the platform is temporarily unavailable, the push was refused.');
      const refs = (await o.get(`/api/v1/repos/${owner.username}/x/refs`).expect(200)).body;
      expect(refs.branches).toEqual([]);
    } finally {
      t.internal = null;
      await t.close();
    }
  });
});
