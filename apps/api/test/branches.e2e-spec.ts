import { BranchListSchema, BranchSchema, RepositorySchema } from '@tayyar/shared';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { APP_CONFIG } from '../src/core/config/config.module.js';
import type { AppConfig } from '../src/core/config/env.js';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/**
 * Branch API and default branch (PHASE_5 plan E10, ADR-040 §11): CAS on
 * create and delete, the default branch cannot be deleted, permissions,
 * archived repositories and the write freeze.
 */
describe('Branches (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let ns: string;
  let o: ReturnType<typeof as>;
  let gitDir: string;
  let main: string;
  let feature: string;

  const session = async (user: User) => as(t, await activeSession(t, user));
  const base = () => `/api/v1/repos/${ns}/app`;
  const heads = () => gitSync(gitDir, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads']).split('\n').filter(Boolean);

  beforeAll(async () => {
    t = await createTestApp();
    owner = await createUser(t);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'app', initReadme: true }).expect(201)).body);
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    main = gitSync(gitDir, ['rev-parse', 'refs/heads/main']);
    feature = commitFiles(gitDir, [{ path: 'f.txt', content: 'feature' }], { branch: 'feature/login', parent: main, message: 'Add <b>feature</b>' });
  });

  afterAll(async () => {
    await t.close();
  });

  it('shows the HTTPS clone address; no SSH address without GIT_SSH_URL (ADR-040 §13)', async () => {
    const repo = RepositorySchema.parse((await o.get(base()).expect(200)).body);
    expect(repo.cloneUrls).toEqual({ https: `${t.app.get<AppConfig>(APP_CONFIG).APP_ORIGINS[0]}/${ns}/app.git`, ssh: null });
  });

  it('lists branches with their latest commit, the default branch first', async () => {
    const list = BranchListSchema.parse((await o.get(`${base()}/branches`).expect(200)).body);
    expect(list.defaultBranch).toBe('main');
    expect(list.truncated).toBe(false);
    expect(list.branches.map((b) => [b.name, b.isDefault])).toEqual([
      ['main', true],
      ['feature/login', false],
    ]);
    expect(list.branches[1]!.commit).toMatchObject({ oid: feature, subject: 'Add <b>feature</b>' });
  });

  it('creates a branch from a branch, a tag or a commit id; audited', async () => {
    gitSync(gitDir, ['tag', 'v1', main]);
    for (const [name, from, oid] of [
      ['from-branch', 'feature/login', feature],
      ['from-tag', 'v1', main],
      ['nested/from-oid', main, main],
    ] as const) {
      const created = BranchSchema.parse((await o.post(`${base()}/branches`, { name, from }).expect(201)).body);
      expect(created).toMatchObject({ name, isDefault: false, commit: { oid } });
      expect(gitSync(gitDir, ['rev-parse', `refs/heads/${name}`])).toBe(oid);
    }
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'branch.created', actorId: owner.id }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ branch: 'nested/from-oid', oid: main, from: main });
  });

  it('refuses existing, conflicting and invalid names and unknown starting points', async () => {
    expect((await o.post(`${base()}/branches`, { name: 'main', from: 'feature/login' }).expect(409)).body.message).toBe('branch_exists');
    // "feature/login" exists, so "feature" cannot (git D/F conflict) and neither can "feature/login/x".
    expect((await o.post(`${base()}/branches`, { name: 'feature', from: 'main' }).expect(409)).body.message).toBe('ref_conflict');
    expect((await o.post(`${base()}/branches`, { name: 'feature/login/x', from: 'main' }).expect(409)).body.message).toBe('ref_conflict');
    for (const name of ['-x', 'a..b', 'HEAD', 'a b', 'x.lock', 'a~1', '']) {
      await o.post(`${base()}/branches`, { name, from: 'main' }).expect(400);
    }
    for (const from of ['main~1', 'main^{tree}', '--all']) await o.post(`${base()}/branches`, { name: 'n', from }).expect(400);
    expect((await o.post(`${base()}/branches`, { name: 'n', from: 'nope' }).expect(404)).body.message).toBe('ref_not_found');
    expect(heads()).not.toContain('n');
  });

  it('deletes with compare-and-swap; the default branch cannot be deleted', async () => {
    await o.post(`${base()}/branches`, { name: 'tmp/a', from: 'main' }).expect(201);
    expect((await o.delete(`${base()}/branches/tmp/a`).query({ expectedOid: feature }).expect(409)).body.message).toBe('ref_changed');
    expect(heads()).toContain('tmp/a');
    await o.delete(`${base()}/branches/tmp/a`).query({ expectedOid: main }).expect(204);
    expect(heads()).not.toContain('tmp/a');
    expect((await o.delete(`${base()}/branches/tmp/a`).expect(404)).body.message).toBe('branch_not_found');

    await o.post(`${base()}/branches`, { name: 'tmp/b', from: 'main' }).expect(201);
    await o.delete(`${base()}/branches/tmp/b`).expect(204);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'branch.deleted', actorId: owner.id }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ branch: 'tmp/b', oid: main });

    expect((await o.delete(`${base()}/branches/main`).expect(409)).body.message).toBe('default_branch');
    await o.delete(`${base()}/branches/main`).query({ expectedOid: 'xyz' }).expect(400);
    expect(heads()).toContain('main');
  });

  it('changes the default branch in the database and HEAD; audited', async () => {
    const updated = RepositorySchema.parse((await o.patch(base(), { defaultBranch: 'feature/login' }).expect(200)).body);
    expect(updated.defaultBranch).toBe('feature/login');
    expect(gitSync(gitDir, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/feature/login');
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.updated', actorId: owner.id }, orderBy: { seq: 'desc' } });
    expect(audit.metadata).toMatchObject({ fields: ['defaultBranch'], previousDefaultBranch: 'main', defaultBranch: 'feature/login' });
    // the old default branch may be deleted now, the new one not
    await o.post(`${base()}/branches`, { name: 'keep-main', from: 'main' }).expect(201);
    expect((await o.delete(`${base()}/branches/feature/login`).expect(409)).body.message).toBe('default_branch');

    expect((await o.patch(base(), { defaultBranch: 'missing' }).expect(400)).body.message).toBe('branch_not_found');
    await o.patch(base(), { defaultBranch: '../x' }).expect(400);
    await o.patch(base(), {}).expect(400);
    // description alone still works
    expect((await o.patch(base(), { description: 'x' }).expect(200)).body.defaultBranch).toBe('feature/login');
    await o.patch(base(), { defaultBranch: 'main' }).expect(200);
    expect(gitSync(gitDir, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
  });

  it('REPORTER reads only; DEVELOPER writes branches but not the default; strangers see nothing', async () => {
    const reporter = await createUser(t);
    const developer = await createUser(t);
    await o.post(`${base()}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
    await o.post(`${base()}/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
    const r = await session(reporter);
    const d = await session(developer);
    await r.get(`${base()}/branches`).expect(200);
    await r.post(`${base()}/branches`, { name: 'r', from: 'main' }).expect(403);
    await r.delete(`${base()}/branches/keep-main`).expect(403);
    await d.post(`${base()}/branches`, { name: 'dev', from: 'main' }).expect(201);
    await d.delete(`${base()}/branches/dev`).expect(204);
    await d.patch(base(), { defaultBranch: 'keep-main' }).expect(403);
    const stranger = await session(await createUser(t));
    await stranger.get(`${base()}/branches`).expect(404);
    await stranger.post(`${base()}/branches`, { name: 's', from: 'main' }).expect(404);
  });

  it('PATs: api:read lists, api:write creates and deletes', async () => {
    const pat = async (scopes: string[]) => (await o.post('/api/v1/auth/tokens', { name: `t-${scopes.join()}`, scopes, expiresInDays: 1 }).expect(201)).body.token as string;
    const read = await pat(['api:read']);
    const write = await pat(['api:write']);
    const repoOnly = await pat(['repository:write']);
    const http = () => request(t.http);
    await http().get(`${base()}/branches`).set('Authorization', `Bearer ${read}`).expect(200);
    await http().post(`${base()}/branches`).set('Authorization', `Bearer ${read}`).send({ name: 'p', from: 'main' }).expect(403);
    await http().post(`${base()}/branches`).set('Authorization', `Bearer ${repoOnly}`).send({ name: 'p', from: 'main' }).expect(403);
    await http().post(`${base()}/branches`).set('Authorization', `Bearer ${write}`).send({ name: 'p', from: 'main' }).expect(201);
    await http().delete(`${base()}/branches/p`).set('Authorization', `Bearer ${write}`).expect(204);
  });

  it('a write freeze refuses writes with 503; reads go on', async () => {
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, '');
    try {
      expect((await o.post(`${base()}/branches`, { name: 'frozen', from: 'main' }).expect(503)).body.message).toBe('write_freeze');
      await o.delete(`${base()}/branches/keep-main`).expect(503);
      await o.patch(base(), { defaultBranch: 'keep-main' }).expect(503);
      await o.patch(base(), { description: 'still fine' }).expect(200);
      await o.get(`${base()}/branches`).expect(200);
    } finally {
      rmSync(freeze);
    }
    expect(heads()).toContain('keep-main');
  });

  it('an archived repository refuses branch writes and default-branch changes with 403', async () => {
    await o.post(`${base()}/archive`).expect(200);
    try {
      await o.post(`${base()}/branches`, { name: 'arch', from: 'main' }).expect(403);
      await o.delete(`${base()}/branches/keep-main`).expect(403);
      expect((await o.patch(base(), { defaultBranch: 'keep-main' }).expect(403)).body.message).toBe('repository_archived');
      await o.get(`${base()}/branches`).expect(200);
    } finally {
      await o.post(`${base()}/unarchive`).expect(200);
    }
    expect(gitSync(gitDir, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
  });
});
