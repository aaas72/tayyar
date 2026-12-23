import { BlobSchema, ReadmeSchema, RefsSchema, RepositorySchema, TreeSchema } from '@tayyar/shared';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import type { User } from '../src/generated/prisma/client.js';
import { RepoStorage } from '../src/modules/git/repo-storage.js';
import { activeSession, as, createTestApp, createUser, type TestApp } from './helpers/app.js';
import { BINARY_BYTES, buildStandardFixture, gitSync, PNG_BYTES, SUBMODULE_OID, XSS, type StandardFixture } from './helpers/git-fixture.js';

/**
 * Phase 4 browsing (PHASE_4_IMPLEMENTATION_PLAN D4–D8, D12): refs, tree,
 * blob, README and /raw against a real repository with the standard fixture.
 */
describe('repository browsing (e2e)', () => {
  let t: TestApp;
  let owner: User;
  let fixture: StandardFixture;
  let base: string;
  let fullName: string;
  let o: ReturnType<typeof as>;

  beforeAll(async () => {
    t = await createTestApp({ GIT_VIEW_MAX_BYTES: 64 * 1024, GIT_RAW_MAX_BYTES: 150 * 1024 });
    owner = await createUser(t);
    await t.prisma.namespace.create({ data: { path: owner.username, kind: 'USER', userId: owner.id } });
    o = await session(owner);
    const res = await o.post(`/api/v1/repos/${owner.username}`, { slug: 'fixture' }).expect(201);
    const repo = RepositorySchema.parse(res.body);
    fullName = repo.fullName;
    base = `/api/v1/repos/${fullName}`;
    fixture = buildStandardFixture(t.app.get(RepoStorage).pathFor(repo.id));
  });

  afterAll(async () => {
    await t.close();
  });

  const session = async (user: User) => as(t, await activeSession(t, user));
  const ownerGet = (path: string, query: Record<string, string> = {}) => o.get(path).query(query);

  describe('refs and tree (D4, D5)', () => {
    it('lists branches and tags; an annotated tag is peeled to its commit', async () => {
      const refs = RefsSchema.parse((await (ownerGet(`${base}/refs`)).expect(200)).body);
      expect(refs.defaultBranch).toBe('main');
      expect(refs.branches).toEqual([
        { name: 'feature/x', oid: fixture.feature },
        { name: 'main', oid: fixture.main },
      ]);
      expect(refs.tags).toEqual([
        { name: 'light', oid: fixture.feature },
        { name: 'v1.0', oid: fixture.main },
      ]);
    });

    it('lists the root: directories first, kinds and sizes, the last commit', async () => {
      const tree = TreeSchema.parse((await (ownerGet(`${base}/tree`, { ref: 'main' })).expect(200)).body);
      expect(tree).toMatchObject({ ref: 'main', path: '', truncated: false });
      expect(tree.commit).toMatchObject({ oid: fixture.main, subject: 'Initial fixture' });
      const byName = Object.fromEntries(tree.entries.map((e) => [e.name, e]));
      expect(tree.entries.slice(0, 4).map((e) => e.kind)).toEqual(['tree', 'tree', 'tree', 'tree']);
      expect(byName['vendor']).toMatchObject({ kind: 'tree' });
      expect(byName['link']).toMatchObject({ kind: 'symlink', size: 9 });
      expect(byName['big.txt']).toMatchObject({ kind: 'blob', size: fixture.bigSize });
      expect(byName['-rf']).toMatchObject({ kind: 'blob', path: '-rf' });
      expect(byName['ü ş.txt']).toMatchObject({ kind: 'blob' });
    });

    it('lists a nested directory, a submodule entry and other refs', async () => {
      const deep = TreeSchema.parse((await (ownerGet(`${base}/tree`, { ref: 'main', path: 'a/b/c/' })).expect(200)).body);
      expect(deep.path).toBe('a/b/c');
      expect(deep.entries).toMatchObject([{ name: 'deep.txt', path: 'a/b/c/deep.txt', kind: 'blob', size: 5 }]);
      const vendor = TreeSchema.parse((await (ownerGet(`${base}/tree`, { ref: 'v1.0', path: 'vendor' })).expect(200)).body);
      expect(vendor.entries).toMatchObject([{ name: 'lib', kind: 'submodule', oid: SUBMODULE_OID, size: null }]);
      const feature = await (ownerGet(`${base}/tree`, { ref: 'feature/x' })).expect(200);
      expect(feature.body.entries.map((e: { name: string }) => e.name)).toContain('feature.txt');
      const byOid = await (ownerGet(`${base}/tree`, { ref: fixture.main })).expect(200);
      expect(byOid.body.entries.map((e: { name: string }) => e.name)).not.toContain('feature.txt');
    });

    it('cuts a directory at 1000 entries and says so', async () => {
      const res = await o.post(`/api/v1/repos/${owner.username}`, { slug: 'wide' }).expect(201);
      const gitDir = t.app.get(RepoStorage).pathFor(res.body.id);
      const blob = gitSync(gitDir, ['hash-object', '-w', '--stdin'], 'x');
      const listing = Array.from({ length: 1_001 }, (_, i) => `100644 blob ${blob}\tf${String(i).padStart(4, '0')}\0`).join('');
      const tree = gitSync(gitDir, ['mktree', '-z'], listing);
      const commit = gitSync(gitDir, ['commit-tree', '-m', 'wide', tree]);
      gitSync(gitDir, ['update-ref', 'refs/heads/main', commit]);
      const wide = TreeSchema.parse((await ownerGet(`/api/v1/repos/${res.body.fullName}/tree`, { ref: 'main' }).expect(200)).body);
      expect(wide.truncated).toBe(true);
      expect(wide.entries).toHaveLength(1_000);
      expect(wide.entries.at(-1)!.name).toBe('f0999');
    });

    it('404 for an unknown ref or path, 400 for a file as directory', async () => {
      expect((await (ownerGet(`${base}/tree`, { ref: 'nope' })).expect(404)).body.message).toBe('ref_not_found');
      expect((await (ownerGet(`${base}/tree`, { ref: 'b'.repeat(40) })).expect(404)).body.message).toBe('ref_not_found');
      expect((await (ownerGet(`${base}/tree`, { ref: 'main', path: 'nope' })).expect(404)).body.message).toBe('path_not_found');
      expect((await (ownerGet(`${base}/tree`, { ref: 'main', path: 'big.txt' })).expect(400)).body.message).toBe('not_a_directory');
    });
  });

  describe('blob and README (D6, D7)', () => {
    const blob = async (path: string, ref = 'main') => BlobSchema.parse((await (ownerGet(`${base}/blob`, { ref, path })).expect(200)).body);

    it('returns text, binary, image, too_large, symlink and submodule displays', async () => {
      expect(await blob('src/index.ts')).toMatchObject({ display: 'text', content: 'export const answer = 42;\n', name: 'index.ts' });
      expect(await blob('ü ş.txt')).toMatchObject({ display: 'text', content: 'unicode\n' });
      expect(await blob('-rf')).toMatchObject({ display: 'text', content: 'dash\n' });
      expect(await blob('bin/data.bin')).toMatchObject({ display: 'binary', content: null, size: BINARY_BYTES.length });
      expect(await blob('docs/logo.png')).toMatchObject({ display: 'image', content: null, size: PNG_BYTES.length });
      expect(await blob('big.txt')).toMatchObject({ display: 'too_large', content: null, size: fixture.bigSize });
      expect(await blob('link')).toMatchObject({ display: 'symlink', content: 'README.md' });
      expect(await blob('vendor/lib')).toMatchObject({ display: 'submodule', content: SUBMODULE_OID });
      // XSS payloads are returned as data; rendering them safely is the web's job (tested there).
      expect(await blob('page.html')).toMatchObject({ display: 'text', content: XSS.html });
      expect(await blob('image.svg')).toMatchObject({ display: 'text', content: XSS.svg });
      // .gitattributes drivers are not run: content is the stored blob.
      expect((await blob('src/run.sh')).content).toBe('#!/bin/sh\necho hi\n');
    });

    it('400 for a directory, 404 for a missing file', async () => {
      expect((await (ownerGet(`${base}/blob`, { ref: 'main', path: 'src' })).expect(400)).body.message).toBe('not_a_file');
      expect((await (ownerGet(`${base}/blob`, { ref: 'main', path: 'src/nope.ts' })).expect(404)).body.message).toBe('path_not_found');
      expect((await (ownerGet(`${base}/blob`, { ref: 'main', path: 'feature.txt' })).expect(404)).body.message).toBe('path_not_found');
    });

    it('finds the README of the root and of a sub directory', async () => {
      const root = ReadmeSchema.parse((await (ownerGet(`${base}/readme`, { ref: 'main' })).expect(200)).body);
      expect(root).toEqual({ path: 'README.md', name: 'README.md', markdown: true, content: XSS.readme });
      const docs = ReadmeSchema.parse((await (ownerGet(`${base}/readme`, { ref: 'main', path: 'docs' })).expect(200)).body);
      expect(docs).toEqual({ path: 'docs/README', name: 'README', markdown: false, content: 'plain readme\n' });
      expect((await (ownerGet(`${base}/readme`, { ref: 'main', path: 'src' })).expect(404)).body.message).toBe('readme_not_found');
    });
  });

  describe('raw (D8, ADR-020)', () => {
    const raw = (spec: string) => o.get(`${base}/raw/${spec}`).buffer(true).parse(binaryParser);

    function expectSandboxed(res: request.Response) {
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
      expect(res.headers['cache-control']).toBe('private, no-store');
    }

    it('serves text as text/plain, HTML/SVG/JS included', async () => {
      for (const [path, body] of [
        ['src/index.ts', 'export const answer = 42;\n'],
        ['page.html', XSS.html],
        ['image.svg', XSS.svg],
        ['script.js', XSS.js],
      ] as const) {
        const res = await (raw(`main/${path}`)).expect(200);
        expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
        expect(res.headers['content-disposition']).toMatch(/^inline;/);
        expect(res.body.toString()).toBe(body);
        expectSandboxed(res);
      }
    });

    it('serves PNG as an image and binary as an attachment', async () => {
      const png = await (raw('main/docs/logo.png')).expect(200);
      expect(png.headers['content-type']).toBe('image/png');
      expect(Buffer.compare(png.body, PNG_BYTES)).toBe(0);
      expectSandboxed(png);
      const bin = await (raw('main/bin/data.bin')).expect(200);
      expect(bin.headers['content-type']).toBe('application/octet-stream');
      expect(bin.headers['content-disposition']).toBe(`attachment; filename="data.bin"; filename*=UTF-8''data.bin`);
      expect(Buffer.compare(bin.body, BINARY_BYTES)).toBe(0);
      expectSandboxed(bin);
    });

    it('splits a ref with "/" from the path, handles odd names and tags', async () => {
      expect((await (raw('feature/x/feature.txt')).expect(200)).body.toString()).toBe('feature\n');
      expect((await (raw('v1.0/-rf')).expect(200)).body.toString()).toBe('dash\n');
      const unicode = await (raw(`main/${encodeURIComponent('ü ş.txt')}`)).expect(200);
      expect(unicode.body.toString()).toBe('unicode\n');
      expect(unicode.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent('ü ş.txt')}`);
    });

    it('refuses unknown refs, directories, submodules, traversal and oversize files', async () => {
      expect((await (raw('nope/README.md')).expect(404)).body.toString()).toContain('ref_not_found');
      expect((await (raw('main/nope.txt')).expect(404)).body.toString()).toContain('path_not_found');
      await (raw('main/src')).expect(400);
      await (raw('main/vendor/lib')).expect(400);
      expect((await (raw('main')).expect(400)).body.toString()).toContain('invalid_path');
      await (raw('main/a/%2e%2e/README.md')).expect(400);
      // Nginx passes the path encoded as the browser sent it.
      await (raw('main/..%2f..%2f..%2fetc%2fpasswd')).expect(400);
      await (raw('main/%2e%2e/%2e%2e/etc/passwd')).expect(400);
      expect((await (raw('main/big.txt')).expect(413)).body.toString()).toContain('file_too_large');
    });
  });

  describe('input hardening (D12)', () => {
    it('refuses option-like, revision-syntax and traversal input before git runs', async () => {
      for (const ref of ['--output=/tmp/x', '-n', 'main:README.md', 'main^{tree}', 'HEAD@{1}', 'main~1', 'a..b', 'x y', '']) {
        await (ownerGet(`${base}/tree`, { ref })).expect(400);
      }
      for (const path of ['../etc/passwd', 'a/../../x', '/etc/passwd', 'a//b', 'src/\0x', './README.md']) {
        await (ownerGet(`${base}/blob`, { ref: 'main', path })).expect(400);
      }
      await (ownerGet(`${base}/tree`, { ref: 'main', path: 'src', extra: '1' })).expect(400);
    });

    it('shell syntax is never interpreted: legal names are looked up literally (404), the rest is 400', async () => {
      const marker = join(tmpdir(), `tayyar-inject-${process.pid}-${Date.now()}`);
      const shellish = [`$(touch ${marker})`, `\`touch ${marker}\``, `;touch ${marker}`, `|touch ${marker}`, `&&touch ${marker}`];
      for (const value of shellish) {
        const ref = await ownerGet(`${base}/tree`, { ref: value });
        expect([400, 404]).toContain(ref.status);
        const path = await ownerGet(`${base}/blob`, { ref: 'main', path: value });
        expect([400, 404]).toContain(path.status);
        const rawRes = await o.get(`${base}/raw/main/${encodeURIComponent(value)}`);
        expect([400, 404]).toContain(rawRes.status);
      }
      // ";ls" style names are valid git ref names: not found, not executed.
      expect((await ownerGet(`${base}/tree`, { ref: ';ls' }).expect(404)).body.message).toBe('ref_not_found');
      await ownerGet(`${base}/tree`, { ref: 'a'.repeat(256) }).expect(400);
      await ownerGet(`${base}/blob`, { ref: 'main', path: 'a/'.repeat(2100) + 'x' }).expect(400);
      expect(existsSync(marker)).toBe(false);
    });

    it('pathspec magic is literal: no glob or :(top) expansion', async () => {
      for (const path of ['*', 'src/*', ':(top)README.md', ':/README.md', '[R]EADME.md']) {
        await (ownerGet(`${base}/blob`, { ref: 'main', path })).expect(404);
      }
    });
  });

  describe('access (D4)', () => {
    it('outsiders get 404 everywhere; a PAT with api:read reads', async () => {
      const outsider = await session(await createUser(t));
      for (const path of ['refs', 'tree?ref=main', 'blob?ref=main&path=README.md', 'readme?ref=main', 'raw/main/README.md']) {
        await outsider.get(`${base}/${path}`).expect(404);
      }
      const s = await session(owner);
      const token = (await s.post('/api/v1/auth/tokens', { name: 'read', scopes: ['api:read'], expiresInDays: 1 }).expect(201)).body
        .token as string;
      const res = await request(t.http).get(`${base}/raw/main/src/index.ts`).set('Authorization', `Bearer ${token}`).expect(200);
      expect(res.text).toBe('export const answer = 42;\n');
      await request(t.http).get(`${base}/tree?ref=main`).set('Authorization', `Bearer ${token}`).expect(200);
    });

    it('ADMIN and AUDITOR read without membership; the access is audited once a day', async () => {
      for (const role of ['ADMIN', 'AUDITOR'] as const) {
        const user = await createUser(t, { role });
        const s = await session(user);
        await s.get(`${base}/tree?ref=main`).expect(200);
        await s.get(`${base}/raw/main/README.md`).expect(200);
        const audits = await t.prisma.auditLog.findMany({ where: { action: 'admin.repository.accessed', actorId: user.id } });
        expect(audits).toHaveLength(1);
      }
    });

    it('an empty repository has no refs and answers 404 for main', async () => {
      const res = await o.post(`/api/v1/repos/${owner.username}`, { slug: 'empty' }).expect(201);
      const empty = `/api/v1/repos/${res.body.fullName}`;
      const refs = RefsSchema.parse((await (ownerGet(`${empty}/refs`)).expect(200)).body);
      expect(refs).toEqual({ defaultBranch: 'main', branches: [], tags: [] });
      expect((await (ownerGet(`${empty}/tree`, { ref: 'main' })).expect(404)).body.message).toBe('ref_not_found');
      expect((await (ownerGet(`${empty}/readme`, { ref: 'main' })).expect(404)).body.message).toBe('ref_not_found');
    });

    it('a repository missing on disk answers 500 without detail', async () => {
      const res = await o.post(`/api/v1/repos/${owner.username}`, { slug: 'vanished' }).expect(201);
      const { rmSync } = await import('node:fs');
      rmSync(t.app.get(RepoStorage).pathFor(res.body.id), { recursive: true });
      const failed = await (ownerGet(`/api/v1/repos/${res.body.fullName}/refs`)).expect(500);
      expect(failed.body).toEqual({ statusCode: 500, message: 'repository_storage_missing' });
    });
  });
});

/** Collects the body as a Buffer whatever the content type. */
function binaryParser(res: request.Response, done: (err: Error | null, body: Buffer) => void) {
  const stream = res as unknown as NodeJS.ReadableStream;
  const chunks: Buffer[] = [];
  stream.on('data', (c: Buffer) => chunks.push(c));
  stream.on('end', () => done(null, Buffer.concat(chunks)));
}
