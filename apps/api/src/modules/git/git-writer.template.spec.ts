import { rmSync } from 'node:fs';
import { gitSync, gitTestConfig, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitRunner } from './git-runner.js';
import { GitWriter } from './git-writer.js';
import { RepoStorage } from './repo-storage.js';

const TEMPLATE = '0193a3c0-1111-7abc-8def-00000000aa01';
const FRESH = '0193a3c0-1111-7abc-8def-00000000aa02';
const EMPTY = '0193a3c0-1111-7abc-8def-00000000aa03';
const author = { name: 'Ayşe', email: 'ayse@example.invalid' };
const date = new Date('2026-12-12T10:00:00Z');

/** ADR-065 §4: only the template branch's current tree reaches the new repository. */
describe('GitWriter.commitFromTemplate (real git)', () => {
  let root: string;
  let storage: RepoStorage;
  let writer: GitWriter;
  let oldBlob: string;

  beforeAll(async () => {
    root = tempStorageRoot();
    const config = gitTestConfig(root);
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    storage = new RepoStorage(config, runner);
    await storage.onModuleInit();
    writer = new GitWriter(runner, config);
    // Template history: a file added, then deleted; the final tree has README.md and site/index.html.
    await storage.create(TEMPLATE, 'main', async (dir) => {
      const first = await writer.initialCommit(dir, {
        branch: 'main',
        files: [
          { name: 'README.md', content: '# Şablon\n' },
          { name: 'old-notes.txt', content: 'removed later\n' },
        ],
        message: 'one',
        author,
        date,
      });
      oldBlob = gitSync(dir, ['rev-parse', `${first}:old-notes.txt`]);
      const index = gitSync(dir, ['hash-object', '-w', '--stdin'], '<h1>Merhaba</h1>\n');
      const site = gitSync(dir, ['mktree'], `100644 blob ${index}\tindex.html\n`);
      const readme = gitSync(dir, ['rev-parse', `${first}:README.md`]);
      const tree = gitSync(dir, ['mktree'], `100644 blob ${readme}\tREADME.md\n040000 tree ${site}\tsite\n`);
      const second = await writer.commitTree(dir, { tree, parents: [first], message: 'two', author, date });
      gitSync(dir, ['update-ref', 'refs/heads/main', second]);
    });
    await storage.create(EMPTY, 'main');
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('copies the final tree as one parentless commit; history objects never arrive', async () => {
    let result: Awaited<ReturnType<GitWriter['commitFromTemplate']>> | undefined;
    await storage.create(FRESH, 'trunk', async (dir) => {
      result = await writer.commitFromTemplate(dir, storage.pathFor(TEMPLATE), {
        templateBranch: 'main',
        branch: 'trunk',
        message: 'Initial commit',
        author,
        date,
        maxBytes: 1024 * 1024,
      });
    });
    expect(result?.ok).toBe(true);
    const dir = storage.pathFor(FRESH);
    expect(gitSync(dir, ['ls-tree', '-r', '--name-only', 'trunk']).split('\n')).toEqual(['README.md', 'site/index.html']);
    expect(gitSync(dir, ['rev-list', '--count', 'trunk'])).toBe('1');
    expect(gitSync(dir, ['log', '-1', '--format=%an <%ae>|%s', 'trunk'])).toBe('Ayşe <ayse@example.invalid>|Initial commit');
    expect(() => gitSync(dir, ['cat-file', '-e', oldBlob])).toThrow();
    gitSync(dir, ['fsck', '--full', '--strict']);
  });

  it('an empty template or a missing branch: empty, nothing written', async () => {
    for (const [id, branch] of [
      [EMPTY, 'main'],
      [TEMPLATE, 'nope'],
    ] as const) {
      await expect(
        writer.commitFromTemplate(storage.pathFor(FRESH), storage.pathFor(id), { templateBranch: branch, branch: 'x', message: 'm', author, date, maxBytes: 1 << 20 }),
      ).resolves.toEqual({ ok: false, reason: 'empty' });
    }
    expect(() => gitSync(storage.pathFor(FRESH), ['rev-parse', '--verify', 'refs/heads/x'])).toThrow();
  });

  it('over the size limit: too_large, no pack written', async () => {
    const before = gitSync(storage.pathFor(FRESH), ['count-objects', '-v']);
    await expect(
      writer.commitFromTemplate(storage.pathFor(FRESH), storage.pathFor(TEMPLATE), { templateBranch: 'main', branch: 'y', message: 'm', author, date, maxBytes: 10 }),
    ).resolves.toEqual({ ok: false, reason: 'too_large' });
    expect(gitSync(storage.pathFor(FRESH), ['count-objects', '-v'])).toBe(before);
  });
});
