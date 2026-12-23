import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitFiles, gitSync, gitTestConfig, PNG_BYTES, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitReader } from '../git/git-reader.js';
import { GitRunner } from '../git/git-runner.js';
import { PagesBuilder } from './pages-builder.js';
import { PagesStorage } from './pages-storage.js';

const SITE = '0193a3c0-2222-7abc-8def-0000000000a1';
const B1 = '0193a3c0-2222-7abc-8def-0000000000b1';
const B2 = '0193a3c0-2222-7abc-8def-0000000000b2';
const B3 = '0193a3c0-2222-7abc-8def-0000000000b3';
// assembled at run time so secret scanners do not flag this file
const FAKE_TOKEN = ['ghp', '_', 'R8vK2mQ9xL4tZ7wN1pS6dF3hJ0bC5yV8aE2u'].join('');

async function files(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1)).sort();
}

/** ADR-066 §6, with the real git CLI (GIT_ENGINE_DESIGN §13). */
describe('PagesBuilder (real git)', () => {
  let root: string;
  let gitDir: string;
  let storage: PagesStorage;
  let builder: PagesBuilder;
  let main: string;
  let noDocs: string;

  beforeAll(async () => {
    root = tempStorageRoot();
    const config = gitTestConfig(root, { PAGES_MAX_SITE_BYTES: 1024 * 1024, PAGES_MAX_FILES: 50 });
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    storage = new PagesStorage(config);
    await storage.onModuleInit();
    builder = new PagesBuilder(runner, new GitReader(runner), storage, config);
    gitDir = join(root, 'repositories', 'fixture.git');
    gitSync(null, ['init', '--bare', '-q', '-b', 'main', gitDir]);
    main = commitFiles(
      gitDir,
      [
        { path: 'README.md', content: '# Site\n' },
        { path: 'docs/index.html', content: '<!doctype html><h1>Merhaba</h1>\n' },
        { path: 'docs/img/logo.png', content: PNG_BYTES },
        { path: 'docs/link', content: '../README.md', mode: '120000' },
        { path: 'docs/vendor', mode: '160000', oid: 'a'.repeat(40) },
        { path: 'big/a.bin', content: Buffer.alloc(700 * 1024) },
        { path: 'big/b.bin', content: Buffer.alloc(700 * 1024, 1) },
        { path: 'leak/index.html', content: `<script>const token = "${FAKE_TOKEN}";</script>\n` },
        { path: 'envy/index.html', content: 'x' },
        { path: 'envy/.env', content: 'A=1\n' },
      ],
      { branch: 'main' },
    );
    noDocs = commitFiles(gitDir, [{ path: 'README.md', content: '# yok\n' }], { branch: 'other' });
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('publishes a folder of a commit; links and submodules are skipped', async () => {
    const r = await builder.fromBranch(gitDir, { siteId: SITE, buildId: B1 }, main, 'docs');
    expect(r).toEqual({ ok: true, files: 2, bytes: 32 + PNG_BYTES.length });
    const dir = storage.buildDir(SITE, B1);
    expect(await files(dir)).toEqual(['img/logo.png', 'index.html']);
    expect(await readFile(join(dir, 'index.html'), 'utf8')).toContain('Merhaba');
  });

  it('publishes the root folder', async () => {
    const r = await builder.fromBranch(gitDir, { siteId: SITE, buildId: B2 }, noDocs, '');
    expect(r).toEqual({ ok: true, files: 1, bytes: 6 });
  });

  it('fails without touching other builds when the folder is missing', async () => {
    expect(await builder.fromBranch(gitDir, { siteId: SITE, buildId: B3 }, noDocs, 'docs')).toEqual({ ok: false, error: { code: 'pages_folder_missing', params: { folder: 'docs' } } });
    expect(await builder.fromBranch(gitDir, { siteId: SITE, buildId: B3 }, main, 'README.md')).toMatchObject({ ok: false });
    await expect(stat(storage.buildDir(SITE, B3))).rejects.toThrow();
    expect(await files(storage.buildDir(SITE, B1))).toEqual(['img/logo.png', 'index.html']);
  });

  it('refuses a site over the size limit', async () => {
    const r = await builder.fromBranch(gitDir, { siteId: SITE, buildId: B3 }, main, 'big');
    expect(r).toEqual({ ok: false, error: { code: 'pages_site_too_large', params: { max: '1 MB' } } });
  });

  it('refuses .env files and secrets in the output, with a masked preview only', async () => {
    expect(await builder.fromBranch(gitDir, { siteId: SITE, buildId: B3 }, main, 'envy')).toEqual({ ok: false, error: { code: 'pages_env_file', params: { files: '.env' } } });
    const r = await builder.fromBranch(gitDir, { siteId: SITE, buildId: B3 }, main, 'leak');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('pages_secrets');
    // the rule names in both languages, for the viewer's
    expect(r.error.params?.list).toMatch(/^index\.html \(/);
    expect(r.error.params?.listEn).toMatch(/^index\.html \(/);
    expect(String(r.error.params?.listEn)).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
    expect(JSON.stringify(r.error)).not.toContain(FAKE_TOKEN);
    await expect(stat(storage.buildDir(SITE, B3))).rejects.toThrow();
  });

  it('rebuilds in place and the sweep keeps only what is listed', async () => {
    const again = await builder.fromBranch(gitDir, { siteId: SITE, buildId: B1 }, noDocs, '');
    expect(again.ok).toBe(true);
    expect(await files(storage.buildDir(SITE, B1))).toEqual(['README.md']);
    await writeFile(join(storage.root, 'stray'), 'x');
    const removed = await storage.sweep(new Set([`${SITE}/${B1}`]));
    expect(removed).toBe(2);
    expect((await readdir(storage.root)).sort()).toEqual(['.tmp', SITE]);
    expect(await readdir(storage.siteDir(SITE))).toEqual([B1]);
    expect(await storage.sweep(new Set())).toBe(1);
    expect(await readdir(storage.root)).toEqual(['.tmp']);
  });

  it('extracts a CI output tar without its top folder and refuses links in it', async () => {
    const tar = join(root, 'ci.tar');
    // a Docker archive of /workspace/dist: entries start with "dist/"
    gitSync(gitDir, ['archive', '--format=tar', '--prefix=dist/', '-o', tar, `${main}:docs`]);
    const r = await builder.fromTar(tar, { siteId: SITE, buildId: B2 });
    expect(r).toEqual({ ok: false, error: { code: 'pages_symlink', params: { path: 'link' } } });
    gitSync(gitDir, ['archive', '--format=tar', '--prefix=dist/', '-o', tar, main, 'docs/index.html', 'docs/img']);
    expect(await builder.fromTar(tar, { siteId: SITE, buildId: B2 })).toMatchObject({ ok: true, files: 2 });
    expect(await files(storage.buildDir(SITE, B2))).toEqual(['docs/img/logo.png', 'docs/index.html']);
  });
});
