import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  BINARY_BYTES,
  buildStandardFixture,
  gitTestConfig,
  PNG_BYTES,
  SUBMODULE_OID,
  tempStorageRoot,
  XSS,
  type StandardFixture,
} from '../../../test/helpers/git-fixture.js';
import { GitOutputTooLargeError } from './git.errors.js';
import { findReadme, GitReader, type TreeEntry } from './git-reader.js';
import { GitRunner } from './git-runner.js';
import { GitWriter } from './git-writer.js';
import { RepoStorage } from './repo-storage.js';

const ID = '0193a3c0-4444-7abc-8def-0000000000aa';

describe('GitReader (real git, fixture repository)', () => {
  let root: string;
  let reader: GitReader;
  let gitDir: string;
  let fx: StandardFixture;

  beforeAll(async () => {
    root = tempStorageRoot();
    const config = gitTestConfig(root);
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    const storage = new RepoStorage(config, runner);
    await storage.onModuleInit();
    gitDir = await storage.create(ID, 'main');
    fx = buildStandardFixture(gitDir);
    reader = new GitReader(runner);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('lists branches and tags, peeling annotated tags to their commit', async () => {
    const refs = await reader.listRefs(gitDir);
    expect(refs.branches).toEqual([
      { name: 'feature/x', oid: fx.feature },
      { name: 'main', oid: fx.main },
    ]);
    expect(refs.tags).toEqual([
      { name: 'light', oid: fx.feature },
      { name: 'v1.0', oid: fx.main },
    ]);
  });

  it('lists tags with their kind, tagger and commit; writes annotated tags without overwriting', async () => {
    const tags = await reader.listTags(gitDir);
    const byName = new Map(tags.map((t) => [t.name, t]));
    expect(byName.get('light')).toMatchObject({ annotated: false, tagger: null, subject: '', refOid: fx.feature, commit: { oid: fx.feature, subject: 'Add feature' } });
    expect(byName.get('v1.0')).toMatchObject({
      annotated: true,
      subject: 'release v1.0',
      tagger: { name: 'Fixture Committer', email: 'committer@example.invalid' },
      commit: { oid: fx.main, subject: 'Initial fixture', authorName: 'Fixture Author' },
    });
    expect(byName.get('v1.0')!.refOid).not.toBe(fx.main);
    expect(await reader.tagRefOid(gitDir, 'v1.0')).toBe(byName.get('v1.0')!.refOid);
    expect(await reader.tagCommit(gitDir, 'v1.0')).toBe(fx.main);
    expect(await reader.tagRefOid(gitDir, 'nope')).toBeNull();

    const runner = new GitRunner(gitTestConfig(root));
    const writer = new GitWriter(runner, gitTestConfig(root));
    const tagger = { name: 'Ayşe <Yılmaz>', email: 'ayse@example.invalid' };
    const message = '# Sürüm notu\n\n- madde\n';
    expect(await writer.createTag(gitDir, { name: 'v2.0.0', commit: fx.feature, message, tagger, date: new Date('2026-03-04T05:06:07Z') })).toBe(true);
    expect(await writer.createTag(gitDir, { name: 'v2.0.0', commit: fx.main, message: 'again', tagger, date: new Date() })).toBe(false);
    expect(await writer.createTag(gitDir, { name: 'empty', commit: fx.main, message: '  ', tagger, date: new Date('2026-03-05T00:00:00Z') })).toBe(true);
    const [newest, second] = await reader.listTags(gitDir);
    expect(newest).toMatchObject({ name: 'empty', subject: 'empty' });
    expect(second).toMatchObject({
      name: 'v2.0.0',
      annotated: true,
      subject: '# Sürüm notu',
      tagger: { name: 'Ayşe Yılmaz', email: 'ayse@example.invalid', date: '2026-03-04T05:06:07Z' },
      commit: { oid: fx.feature },
    });
    expect(await reader.tagCommit(gitDir, 'v2.0.0')).toBe(fx.feature);
  });

  it('resolves branches, tags and full ids to commits', async () => {
    expect(await reader.resolve(gitDir, 'main')).toEqual({ oid: fx.main, kind: 'branch' });
    expect(await reader.resolve(gitDir, 'feature/x')).toEqual({ oid: fx.feature, kind: 'branch' });
    expect(await reader.resolve(gitDir, 'v1.0')).toEqual({ oid: fx.main, kind: 'tag' });
    expect(await reader.resolve(gitDir, fx.feature)).toEqual({ oid: fx.feature, kind: 'commit' });
    expect(await reader.resolve(gitDir, 'nope')).toBeNull();
    expect(await reader.resolve(gitDir, 'f'.repeat(40))).toBeNull();
  });

  it('treats option-like refs as names: nothing is written, nothing resolves', async () => {
    const marker = join(root, 'injected');
    for (const ref of [`--output=${marker}`, '-n', '--all', `$(touch ${marker})`]) {
      expect(await reader.resolve(gitDir, ref)).toBeNull();
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('summarises a commit', async () => {
    expect(await reader.commitSummary(gitDir, fx.main)).toEqual({
      oid: fx.main,
      subject: 'Initial fixture',
      authorName: 'Fixture Author',
      authoredAt: '2026-01-02T03:04:05Z',
    });
  });

  it('finds entries by literal path', async () => {
    expect((await reader.entryAt(gitDir, fx.main, ''))?.kind).toBe('tree');
    expect(await reader.entryAt(gitDir, fx.main, 'a/b')).toMatchObject({ name: 'a/b', kind: 'tree', size: null });
    expect(await reader.entryAt(gitDir, fx.main, 'a/b/c/deep.txt')).toMatchObject({ kind: 'blob', size: 5 });
    expect(await reader.entryAt(gitDir, fx.main, '-rf')).toMatchObject({ kind: 'blob' });
    expect(await reader.entryAt(gitDir, fx.main, 'ü ş.txt')).toMatchObject({ kind: 'blob' });
    expect(await reader.entryAt(gitDir, fx.main, 'link')).toMatchObject({ kind: 'symlink', mode: '120000' });
    expect(await reader.entryAt(gitDir, fx.main, 'vendor/lib')).toMatchObject({ kind: 'submodule', oid: SUBMODULE_OID });
    expect(await reader.entryAt(gitDir, fx.main, 'missing.txt')).toBeNull();
    // Pathspec magic is off (GIT_LITERAL_PATHSPECS=1): these match nothing.
    for (const path of ['*.txt', ':(glob)**', 'a/b/c/*', `--output=${join(root, 'x')}`]) {
      expect(await reader.entryAt(gitDir, fx.main, path)).toBeNull();
    }
    expect(await reader.entryAt(gitDir, fx.feature, 'feature.txt')).not.toBeNull();
    expect(await reader.entryAt(gitDir, fx.main, 'feature.txt')).toBeNull();
  });

  it('lists a tree: directories first, then files, with kinds and sizes', async () => {
    const root = await reader.entryAt(gitDir, fx.main, '');
    const entries = await reader.listTree(gitDir, root!.oid);
    const names = entries.map((e) => e.name);
    expect(names.slice(0, 5)).toEqual(['a', 'bin', 'docs', 'src', 'vendor']);
    expect(names).toContain('-rf');
    const byName = Object.fromEntries(entries.map((e) => [e.name, e])) as Record<string, TreeEntry>;
    expect(byName['big.txt']).toMatchObject({ kind: 'blob', size: fx.bigSize });
    expect(byName['link']?.kind).toBe('symlink');
    const vendor = await reader.listTree(gitDir, byName['vendor']!.oid);
    expect(vendor).toEqual([{ name: 'lib', kind: 'submodule', mode: '160000', oid: SUBMODULE_OID, size: null }]);
    const src = await reader.listTree(gitDir, byName['src']!.oid);
    expect(src.find((e) => e.name === 'run.sh')?.mode).toBe('100755');
  });

  it('reads blobs byte for byte; .gitattributes drivers are not applied', async () => {
    const read = async (path: string) => {
      const entry = await reader.entryAt(gitDir, fx.main, path);
      return reader.readBlob(gitDir, entry!.oid, 1024 * 1024);
    };
    expect(await read('bin/data.bin')).toEqual(BINARY_BYTES);
    expect(await read('docs/logo.png')).toEqual(PNG_BYTES);
    expect((await read('page.html')).toString()).toBe(XSS.html);
    // eol=crlf and filter=evil in .gitattributes must not change the stored bytes.
    expect((await read('README.md')).toString()).toBe(XSS.readme);
    expect((await read('link')).toString()).toBe('README.md');
  });

  it('checks sizes and stops reading past the limit', async () => {
    const big = await reader.entryAt(gitDir, fx.main, 'big.txt');
    expect(await reader.blobSize(gitDir, big!.oid)).toBe(fx.bigSize);
    await expect(reader.readBlob(gitDir, big!.oid, 1024)).rejects.toBeInstanceOf(GitOutputTooLargeError);
  });

  it('picks the README: Markdown first, then plain, ignoring directories', () => {
    const e = (name: string, kind: TreeEntry['kind'] = 'blob'): TreeEntry => ({ name, kind, mode: '100644', oid: 'x', size: 1 });
    expect(findReadme([e('README.txt'), e('readme.md'), e('README')])?.name).toBe('readme.md');
    expect(findReadme([e('README.txt'), e('README')])?.name).toBe('README');
    expect(findReadme([e('README.md', 'tree'), e('README.rst')])?.name).toBe('README.rst');
    expect(findReadme([e('READMEX.md'), e('notes.md')])).toBeNull();
  });
});
