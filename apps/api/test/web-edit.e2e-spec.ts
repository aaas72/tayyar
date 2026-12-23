import { EditContextSchema, RepositorySchema, WebCommitResponseSchema } from '@tayyar/shared';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { commitFiles, gitSync } from './helpers/git-fixture.js';

/** Assembled at run time: no secret-looking literal in the repository (ADR-064). */
const AWS_ID = ['AK', 'IA', 'QW3ERT7YUI2OP4AS'].join('');

/**
 * Browser file editing and upload (PHASE_16 plan P16-04/P16-05, ADR-067,
 * criteria P1-P9): one commit per save, the same refusals as a push,
 * concurrency on the touched paths only, CI/Pages/pull requests follow.
 */
describe('web commits (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let developer: User;
  let reporter: User;
  let stranger: User;
  let ns: string;
  let o: ReturnType<typeof as>;
  let dev: ReturnType<typeof as>;
  let rep: ReturnType<typeof as>;
  let out: ReturnType<typeof as>;
  let repoId: string;
  let gitDir: string;

  const api = (slug = 'web') => `/api/v1/repos/${ns}/${slug}`;
  const head = (branch = 'main', dir = gitDir) => gitSync(dir, ['rev-parse', `refs/heads/${branch}`]);
  const show = (rev: string, dir = gitDir) => gitSync(dir, ['show', rev]);
  const tree = (rev: string, dir = gitDir) => gitSync(dir, ['ls-tree', '-r', rev]);
  const context = async (s: ReturnType<typeof as>, ref: string, path = '', slug = 'web') =>
    EditContextSchema.parse((await s.get(`${api(slug)}/edit-context`).query({ ref, path }).expect(200)).body);
  /** Loosely typed on purpose: the tests also send what the schema refuses. */
  const body = (over: Record<string, unknown> = {}) => ({
    branch: 'main',
    baseOid: head(),
    message: 'README.md güncellendi',
    changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# Web\n' }],
    target: { kind: 'direct' },
    ...over,
  });
  const commit = async (s: ReturnType<typeof as>, b: object, status = 201, slug = 'web') => (await s.post(`${api(slug)}/commits`, b).expect(status)).body;

  beforeAll(async () => {
    t = await createTestApp(
      { SCHEDULER_ENABLED: false, WEB_COMMIT_MAX_FILE_BYTES: 4096, WEB_COMMIT_MAX_BYTES: 6144, WEB_COMMIT_MAX_FILES: 6 },
      false,
      { internal: true },
    );
    [owner, developer, reporter, stranger] = await Promise.all([createUser(t), createUser(t), createUser(t), createUser(t)]);
    ns = owner.username;
    await t.prisma.namespace.create({ data: { path: ns, kind: 'USER', userId: owner.id } });
    [o, dev, rep, out] = await Promise.all([owner, developer, reporter, stranger].map(async (u) => as(t, await activeSession(t, u))));
    const repo = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'web' }).expect(201)).body);
    repoId = repo.id;
    gitDir = t.app.get(RepoStorage).pathFor(repo.id);
    commitFiles(
      gitDir,
      [
        { path: 'README.md', content: '# Demo\n' },
        { path: 'run.sh', content: '#!/bin/sh\necho hi\n', mode: '100755' },
        { path: 'docs/kurulum.md', content: '﻿Bir\r\nİki\r\n' },
        { path: 'docs/eski.md', content: 'eski\n' },
        { path: 'logo.bin', content: 'PNG\0\x01\x02' },
        { path: 'modul', mode: '160000', oid: '1'.repeat(40) },
      ],
      { branch: 'main', message: 'ilk' },
    );
    await o.post(`${api()}/collaborators`, { username: developer.username, role: 'DEVELOPER' }).expect(201);
    await o.post(`${api()}/collaborators`, { username: reporter.username, role: 'REPORTER' }).expect(201);
  });

  afterAll(async () => {
    await t.close();
  });

  it('P16-05: edit context: branch head, permissions, a free branch name and the file as text', async () => {
    const c = await context(dev, 'main', 'docs/kurulum.md');
    expect(c).toMatchObject({ branch: 'main', headOid: head(), canCommit: true, directAllowed: true, directBlocked: null, suggestedBranch: `${developer.username}-patch-1` });
    expect(c.limits).toEqual({ fileBytes: 4096, totalBytes: 6144, files: 6 });
    // CRLF and BOM are reported and stripped; saving restores them (ADR-067 §9)
    expect(c.file).toMatchObject({ editable: true, eol: 'crlf', bom: true, content: 'Bir\nİki\n' });
    expect((await context(dev, 'main', 'logo.bin')).file).toMatchObject({ editable: false, reason: 'binary', content: null });
    expect((await context(dev, 'main', 'modul')).file).toMatchObject({ editable: false, reason: 'submodule' });
    expect((await context(dev, 'main', 'docs')).file).toBeNull();
    // a folder that does not exist yet: a new file may create it
    expect((await context(dev, 'main', 'yeni/klasor')).file).toBeNull();
    expect((await dev.get(`${api()}/edit-context`).query({ ref: 'main', path: '../x' }).expect(400)).body.message).toBe('invalid_path');
    expect((await dev.get(`${api()}/edit-context`).query({ ref: 'yok' }).expect(404)).body.message).toBe('ref_not_found');
    // a tag is not a branch; nothing to commit to
    gitSync(gitDir, ['tag', 'v1', head()]);
    expect(await context(dev, 'v1')).toMatchObject({ branch: null, headOid: null, canCommit: false, directAllowed: false });
    // REPORTER reads only; strangers do not see the repository
    expect(await context(rep, 'main')).toMatchObject({ canCommit: false, directAllowed: false });
    await out.get(`${api()}/edit-context`).query({ ref: 'main' }).expect(404);
  });

  it('P1: a DEVELOPER edit is one commit by them; only that file changes, modes stay', async () => {
    const before = head();
    const res = WebCommitResponseSchema.parse(await commit(dev, body({ message: 'README.md güncellendi', description: 'Ayrıntı satırı.' })));
    expect(res).toMatchObject({ branch: 'main', pullRequest: null });
    expect(head()).toBe(res.commit);
    expect(gitSync(gitDir, ['log', '-1', '--format=%an|%ae|%P|%B', res.commit])).toBe(`${developer.displayName}|${developer.email}|${before}|README.md güncellendi\n\nAyrıntı satırı.`);
    expect(show(`${res.commit}:README.md`)).toBe('# Web');
    const unchanged = (rev: string) => tree(rev).split('\n').filter((l) => !l.endsWith('\tREADME.md'));
    expect(unchanged(res.commit)).toEqual(unchanged(before));
    expect(tree(res.commit)).toMatch(/^100755 blob \S+\trun\.sh$/m);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.file_committed', actorId: developer.id } });
    expect(audit.metadata).toMatchObject({ branch: 'main', commit: res.commit, kind: 'direct', files: 1, paths: ['put README.md'] });
    expect(JSON.stringify(audit.metadata)).not.toContain('# Web');
  });

  it('P2: create, move, delete and upload in one commit; folders come and go', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
    const res = WebCommitResponseSchema.parse(
      await commit(
        o,
        body({
          message: 'Toplu değişiklik',
          changes: [
            { op: 'put', path: 'yeni/klasör/not.md', encoding: 'utf8', content: 'not\n', create: true },
            { op: 'put', path: 'docs/rehber.md', from: 'docs/eski.md', encoding: 'utf8', content: 'eski\n' },
            { op: 'put', path: 'gorseller/logo.png', encoding: 'base64', content: png.toString('base64') },
            { op: 'delete', path: 'logo.bin' },
          ],
        }),
      ),
    );
    const files = gitSync(gitDir, ['-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', res.commit]).split('\n');
    expect(files).toEqual(expect.arrayContaining(['yeni/klasör/not.md', 'docs/rehber.md', 'gorseller/logo.png']));
    expect(files).not.toContain('docs/eski.md');
    expect(files).not.toContain('logo.bin');
    expect(gitSync(gitDir, ['rev-parse', `${res.commit}:gorseller/logo.png`])).toBe(gitSync(gitDir, ['hash-object', '--stdin'], png));
    expect(gitSync(gitDir, ['rev-list', '--count', `${res.commit}^..${res.commit}`])).toBe('1');
  });

  it('P2: an empty repository gets its first file; HEAD is the default branch', async () => {
    const empty = RepositorySchema.parse((await o.post(`/api/v1/repos/${ns}`, { slug: 'bos' }).expect(201)).body);
    const dir = t.app.get(RepoStorage).pathFor(empty.id);
    expect(await context(o, 'main', '', 'bos')).toMatchObject({ branch: 'main', headOid: null, canCommit: true, directAllowed: true, file: null });
    const b = { branch: 'main', baseOid: null, message: 'README.md oluşturuldu', changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# İlk\n', create: true }], target: { kind: 'direct' } };
    const res = WebCommitResponseSchema.parse(await commit(o, b, 201, 'bos'));
    expect(head('main', dir)).toBe(res.commit);
    expect(gitSync(dir, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/main');
    // the repository is no longer empty, like after a push (found in Phase 17)
    const row = await t.prisma.repository.findUniqueOrThrow({ where: { id: empty.id } });
    expect(row.isEmpty).toBe(false);
    expect(row.pushedAt).not.toBeNull();
    // a second "first" commit is now a concurrent change
    expect((await commit(o, b, 409, 'bos')).message).toBe('file_changed');
  });

  it('P3: a protected branch refuses direct commits; a new branch with a pull request works', async () => {
    await o.post(`${api()}/branch-protections`, { pattern: 'main', requirePullRequest: true, requiredApprovals: 0, pushMinRole: 'DEVELOPER' }).expect(201);
    try {
      const c = await context(dev, 'main', 'README.md');
      expect(c).toMatchObject({ canCommit: true, directAllowed: false, directBlocked: 'pull_request_required' });
      const before = head();
      const refused = await commit(dev, body({ changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# Doğrudan\n' }] }), 403);
      expect(refused).toMatchObject({ message: 'branch_protected', reason: 'pull_request_required' });
      expect(head()).toBe(before);

      const name = c.suggestedBranch;
      const fix = [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# Düzeltilmiş\n' }];
      const res = WebCommitResponseSchema.parse(await commit(dev, body({ message: 'README düzeltmesi', description: 'Neden: yazım.', changes: fix, target: { kind: 'branch', branch: name } })));
      expect(res.branch).toBe(name);
      expect(res.pullRequest).toEqual(expect.any(Number));
      expect(head()).toBe(before);
      expect(head(name)).toBe(res.commit);
      const pr = await t.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repoId, number: res.pullRequest! } });
      expect(pr).toMatchObject({ title: 'README düzeltmesi', body: 'Neden: yazım.', sourceBranch: name, targetBranch: 'main', headSha: res.commit, authorId: developer.id });
      // the name is taken now; the next suggestion moves on
      expect((await commit(dev, body({ target: { kind: 'branch', branch: name } }), 409)).message).toBe('branch_exists');
      expect((await context(dev, 'main')).suggestedBranch).toBe(`${developer.username}-patch-2`);
      // a new branch onto a protected name is refused like a push would be
      await o.post(`${api()}/branch-protections`, { pattern: 'release/*', pushMinRole: 'MAINTAINER' }).expect(201);
      expect((await commit(dev, body({ target: { kind: 'branch', branch: 'release/x' } }), 403)).reason).toBe('push_role');
    } finally {
      await t.prisma.protectedBranch.deleteMany({ where: { repositoryId: repoId } });
    }
  });

  it('P4: REPORTER gets 403, strangers 404, a read-only token 403', async () => {
    expect((await commit(rep, body(), 403)).message).toBe('insufficient_permission');
    await commit(out, body(), 404);
    // tokens: api:read may look, only api:write may commit
    const pat = async (scopes: string[]) => (await dev.post('/api/v1/auth/tokens', { name: scopes[0], scopes, expiresInDays: 1 }).expect(201)).body.token as string;
    const send = (token: string) => request(t.http).post(`${api()}/commits`).set('Authorization', `Bearer ${token}`).send(body({ changes: [{ op: 'put', path: 'pat.txt', encoding: 'utf8', content: 'pat\n' }] }));
    await request(t.http).get(`${api()}/edit-context`).query({ ref: 'main' }).set('Authorization', `Bearer ${await pat(['api:read'])}`).expect(200);
    await send(await pat(['api:read'])).expect(403);
    const ok = WebCommitResponseSchema.parse((await send(await pat(['api:write'])).expect(201)).body);
    expect(show(`${ok.commit}:pat.txt`)).toBe('pat');
  });

  it('P5: secrets refuse the commit; the value is in no response or record; the branch stays', async () => {
    const before = head();
    const res = await commit(dev, body({ changes: [{ op: 'put', path: 'src/config.js', encoding: 'utf8', content: `const a = 1;\nconst id = "${AWS_ID}";\n` }] }), 422);
    expect(res).toMatchObject({ message: 'secret_detected', more: 0, findings: [{ path: 'src/config.js', line: 2, label: 'AWS erişim anahtarı', preview: 'AKIA… (20 karakter)' }] });
    expect(JSON.stringify(res)).not.toContain(AWS_ID);
    expect(head()).toBe(before);
    const audit = await t.prisma.auditLog.findFirstOrThrow({ where: { action: 'repository.file_commit_refused', actorId: developer.id } });
    expect(audit.metadata).toMatchObject({ reason: 'secret_detected', branch: 'main' });
    expect(JSON.stringify(audit.metadata)).not.toContain(AWS_ID);
    // the push marker works here too
    const allowed = WebCommitResponseSchema.parse(
      await commit(dev, body({ changes: [{ op: 'put', path: 'test/fixture.js', encoding: 'utf8', content: `const id = "${AWS_ID}"; // tayyar:allow-secret test fixture\n` }] })),
    );
    expect(head()).toBe(allowed.commit);
  });

  it('P6: archived repositories and the write freeze refuse commits', async () => {
    await o.post(`${api()}/archive`).expect(200);
    try {
      await commit(o, body(), 403);
      expect(await context(o, 'main')).toMatchObject({ canCommit: false });
    } finally {
      await o.post(`${api()}/unarchive`).expect(200);
    }
    const freeze = join(t.gitRoot, 'write-freeze');
    writeFileSync(freeze, '');
    try {
      expect((await commit(o, body(), 503)).message).toBe('write_freeze');
    } finally {
      rmSync(freeze);
    }
  });

  it('P7: the same file changed meanwhile is refused; another file changed meanwhile is fine', async () => {
    const base = head();
    await commit(o, body({ baseOid: base, changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# Sahip\n' }] }));
    const refused = await commit(dev, body({ baseOid: base, changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: '# Geliştirici\n' }] }), 409);
    expect(refused).toMatchObject({ message: 'file_changed', paths: ['README.md'], head: head() });
    expect(show(`${head()}:README.md`)).toBe('# Sahip');
    // a move counts its source as touched
    const moved = await commit(dev, body({ baseOid: base, changes: [{ op: 'put', path: 'BENIOKU.md', from: 'README.md', encoding: 'utf8', content: 'x' }] }), 409);
    expect(moved.paths).toEqual(['README.md']);
    const ok = WebCommitResponseSchema.parse(await commit(dev, body({ baseOid: base, changes: [{ op: 'put', path: 'docs/rehber.md', encoding: 'utf8', content: 'yeni rehber\n' }] })));
    expect(show(`${ok.commit}:README.md`)).toBe('# Sahip');
    expect(show(`${ok.commit}:docs/rehber.md`)).toBe('yeni rehber');
    // a branch that is gone
    expect((await commit(dev, body({ branch: 'yok' }), 404)).message).toBe('branch_not_found');
  });

  // Pages: web-edit-pages.serial.e2e-spec.ts (the build queue is global)
  it('P8: a web commit starts CI like a push and moves open pull requests', async () => {
    const ci = 'on:\n  push:\n    branches: [main, "ozellik"]\njobs:\n  build:\n    image: node:22\n    steps: [npm test]\n';
    const res = WebCommitResponseSchema.parse(await commit(o, body({ message: 'CI eklendi', changes: [{ op: 'put', path: '.tayyar/ci.yml', encoding: 'utf8', content: ci, create: true }] })));
    const run = await t.prisma.ciRun.findFirstOrThrow({ where: { repositoryId: repoId, sha: res.commit } });
    expect(run).toMatchObject({ branch: 'main', event: 'PUSH', triggeredById: owner.id });

    await o.post(`${api()}/branches`, { name: 'ozellik', from: 'main' }).expect(201);
    const first = WebCommitResponseSchema.parse(await commit(o, body({ branch: 'ozellik', baseOid: head('ozellik'), changes: [{ op: 'put', path: 'a.txt', encoding: 'utf8', content: '1\n', create: true }] })));
    const pr = (await o.post(`${api()}/pulls`, { title: 'Özellik', source: 'ozellik', target: 'main' }).expect(201)).body as { number: number };
    const second = WebCommitResponseSchema.parse(await commit(o, body({ branch: 'ozellik', baseOid: first.commit, changes: [{ op: 'put', path: 'a.txt', encoding: 'utf8', content: '2\n' }] })));
    const row = await t.prisma.pullRequest.findFirstOrThrow({ where: { repositoryId: repoId, number: pr.number } });
    expect(row.headSha).toBe(second.commit);
    expect(gitSync(gitDir, ['rev-parse', `refs/pull/${pr.number}/head`])).toBe(second.commit);
  });

  it('P9: path attacks, conflicts, unsupported entries and limits are refused; the repository stays sound', async () => {
    const before = head();
    for (const path of ['../x', '/etc/passwd', '.git/config', 'a/.GIT/hooks/x', '.git./config', 'GIT~1/config', '.g\u200cit/hooks/x', '.gitmodules', 'a\0b', 'a\\b', 'a//b', 'a/./b', '']) {
      await commit(o, body({ changes: [{ op: 'put', path, encoding: 'utf8', content: 'x' }] }), 400);
    }
    await commit(o, body({ changes: [{ op: 'delete', path: 'a.md' }, { op: 'delete', path: 'a.md' }] }), 400);
    await commit(o, body({ baseOid: 'HEAD' }), 400);
    expect((await commit(o, body({ changes: [{ op: 'put', path: 'README.md/x', encoding: 'utf8', content: 'x' }] }), 409)).message).toBe('path_conflict');
    expect((await commit(o, body({ changes: [{ op: 'put', path: 'docs', encoding: 'utf8', content: 'x' }] }), 409)).message).toBe('path_conflict');
    expect((await commit(o, body({ changes: [{ op: 'delete', path: 'yok.md' }] }), 409)).message).toBe('path_not_found');
    expect((await commit(o, body({ changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: 'x', create: true }] }), 409)).message).toBe('path_exists');
    expect((await commit(o, body({ changes: [{ op: 'delete', path: 'modul' }] }), 422)).message).toBe('unsupported_entry');
    expect((await commit(o, body({ changes: [{ op: 'put', path: 'b.bin', encoding: 'base64', content: 'not base64!' }] }), 422)).message).toBe('invalid_content');
    expect((await commit(o, body({ changes: [{ op: 'put', path: 'README.md', encoding: 'utf8', content: show(`${before}:README.md`) + '\n' }] }), 422)).message).toBe('no_changes');
    // limits: per file, per commit, file count, and the request body itself
    expect(await commit(o, body({ changes: [{ op: 'put', path: 'big.txt', encoding: 'utf8', content: 'x'.repeat(4097) }] }), 413)).toMatchObject({ message: 'too_large', limit: 'file', path: 'big.txt' });
    const three = [1, 2].map((i) => ({ op: 'put', path: `p${i}.txt`, encoding: 'utf8', content: 'x'.repeat(3500) }));
    expect(await commit(o, body({ changes: three }), 413)).toMatchObject({ limit: 'total' });
    const seven = Array.from({ length: 7 }, (_, i) => ({ op: 'put', path: `f${i}.txt`, encoding: 'utf8', content: 'x' }));
    expect(await commit(o, body({ changes: seven }), 413)).toMatchObject({ limit: 'files' });
    expect(await commit(o, body({ changes: [{ op: 'put', path: 'huge.txt', encoding: 'utf8', content: 'x'.repeat(1_100_000) }] }), 413)).toMatchObject({ limit: 'request' });
    expect(head()).toBe(before);
    gitSync(gitDir, ['fsck', '--strict', '--no-dangling']);
  });
});
