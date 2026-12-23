import { existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitSync, gitTestConfig, tempStorageRoot } from '../../../test/helpers/git-fixture.js';
import { GitError, RepositoryStorageMissingError } from './git.errors.js';
import { GitRunner } from './git-runner.js';
import { GitWriter } from './git-writer.js';
import { RepoStorage } from './repo-storage.js';

const ID = '0193a3c0-1111-7abc-8def-0123456c7f2a';

describe('RepoStorage (real git)', () => {
  let root: string;
  let storage: RepoStorage;
  let writer: GitWriter;

  beforeAll(async () => {
    root = tempStorageRoot();
    const config = gitTestConfig(root);
    const runner = new GitRunner(config);
    await runner.onModuleInit();
    storage = new RepoStorage(config, runner);
    await storage.onModuleInit();
    writer = new GitWriter(runner, config);
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('derives the path from the random tail of the UUID (ADR-014 revision)', () => {
    expect(storage.pathFor(ID)).toBe(join(root, 'repositories', '7f', '2a', `${ID}.git`));
    expect(storage.trashPathFor(ID)).toBe(join(root, 'trash', `${ID}.git`));
  });

  it.each(['../../etc', 'not-a-uuid', ID.toUpperCase(), `${ID}/../x`, `${ID}.git`, ''])('refuses id %j', (id) => {
    expect(() => storage.pathFor(id)).toThrow(GitError);
    expect(() => storage.trashPathFor(id)).toThrow(GitError);
  });

  it('creates a bare repository with the platform configuration and no template files', async () => {
    const path = await storage.create(ID, 'trunk');
    expect(path).toBe(storage.pathFor(ID));
    expect(await storage.exists(ID)).toBe(true);
    const config = gitSync(null, ['config', '--file', join(path, 'config'), '--list']).split('\n');
    expect(config).toEqual(
      expect.arrayContaining([
        'core.bare=true',
        `core.hookspath=${join(root, 'hooks')}`,
        'receive.fsckobjects=true',
        'transfer.fsckobjects=true',
        'receive.denynonfastforwards=false',
        'receive.hiderefs=refs/pull',
        'uploadpack.allowfilter=true',
        'gc.auto=0',
        'core.logallrefupdates=true',
      ]),
    );
    expect(existsSync(join(path, 'hooks'))).toBe(false);
    expect(gitSync(path, ['symbolic-ref', 'HEAD'])).toBe('refs/heads/trunk');
    expect(readdirSync(join(root, 'tmp'))).toEqual([]);
  });

  it('refuses to create over an existing repository', async () => {
    await expect(storage.create(ID, 'main')).rejects.toThrow(/already exists/);
  });

  it('removes the work directory when seeding fails', async () => {
    const id = '0193a3c0-2222-7abc-8def-000000000001';
    await expect(
      storage.create(id, 'main', async () => {
        throw new Error('seed failed');
      }),
    ).rejects.toThrow('seed failed');
    expect(await storage.exists(id)).toBe(false);
    expect(readdirSync(join(root, 'tmp'))).toEqual([]);
  });

  it('writes the initial README commit with the user as author and the platform as committer', async () => {
    const id = '0193a3c0-3333-7abc-8def-000000000002';
    const date = new Date('2026-12-06T10:00:00Z');
    let commit = '';
    const path = await storage.create(id, 'main', async (gitDir) => {
      commit = await writer.initialCommit(gitDir, {
        branch: 'main',
        files: [{ name: 'README.md', content: '# demo\n' }],
        message: 'Initial commit',
        author: { name: 'Ali <Veli>\n', email: 'ali@example.invalid' },
        date,
      });
    });
    expect(gitSync(path, ['rev-parse', 'refs/heads/main'])).toBe(commit);
    expect(gitSync(path, ['log', '-1', '--format=%an|%ae|%cn|%ce|%aI|%s', commit])).toBe(
      'Ali Veli|ali@example.invalid|Tayyar|noreply@tayyar.invalid|2026-12-06T10:00:00Z|Initial commit',
    );
    expect(gitSync(path, ['cat-file', 'blob', `${commit}:README.md`])).toBe('# demo');
    // update-ref is a compare-and-swap against "does not exist".
    await expect(
      writer.initialCommit(path, { branch: 'main', files: [{ name: 'x', content: 'y' }], message: 'again', author: { name: 'a', email: 'a@b.c' }, date }),
    ).rejects.toThrow(/update-ref/);
    await expect(
      writer.initialCommit(path, { branch: 'other', files: [{ name: 'a/b', content: 'y' }], message: 'm', author: { name: 'a', email: 'a@b.c' }, date }),
    ).rejects.toThrow(/invalid file name/);
  });

  it('moves to trash, restores and purges', async () => {
    await storage.moveToTrash(ID);
    expect(await storage.exists(ID)).toBe(false);
    expect(await storage.existsInTrash(ID)).toBe(true);
    await storage.restoreFromTrash(ID);
    expect(await storage.exists(ID)).toBe(true);
    await storage.moveToTrash(ID);
    await storage.purge(ID);
    await storage.purge(ID); // idempotent
    expect(await storage.existsInTrash(ID)).toBe(false);
    await expect(storage.moveToTrash(ID)).rejects.toBeInstanceOf(RepositoryStorageMissingError);
    await expect(storage.restoreFromTrash(ID)).rejects.toBeInstanceOf(RepositoryStorageMissingError);
  });

  it('cleans only stale tmp entries', async () => {
    const stale = join(root, 'tmp', 'stale.git');
    const fresh = join(root, 'tmp', 'fresh.git');
    mkdirSync(stale);
    mkdirSync(fresh);
    writeFileSync(join(stale, 'x'), 'x');
    const old = new Date(Date.now() - 2 * 3600_000);
    utimesSync(stale, old, old);
    expect(await storage.cleanTmp(new Date(Date.now() - 3600_000))).toBe(1);
    expect(readdirSync(join(root, 'tmp'))).toEqual(['fresh.git']);
    rmSync(fresh, { recursive: true });
  });
});
