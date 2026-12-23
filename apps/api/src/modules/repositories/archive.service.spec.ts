import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpException } from '@nestjs/common';
import type { AppConfig } from '../../core/config/env.js';
import type { GitReader } from '../git/git-reader.js';
import type { GitArchiveOptions, GitRunner } from '../git/git-runner.js';
import type { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import { ArchiveService } from './archive.service.js';
import type { ResolvedRepository } from './repository.resolver.js';

const REPO_ID = '00000000-0000-7000-8000-00000000000a';
const grant = { resource: { repository: { id: REPO_ID, slug: 'demo' } } } as unknown as ResourceGrant<ResolvedRepository>;
const oidOf = (ref: string) => createHash('sha1').update(ref).digest('hex');

/**
 * The 503 paths of archive downloads (ADR-044 §8, criterion H7): low disk
 * refuses new builds but serves cached ones; one repository queues at most
 * eight requests. git itself is covered by the runner spec and archive e2e.
 */
describe('ArchiveService limits', () => {
  let root: string;
  let builds: GitArchiveOptions[];
  let release: () => void;
  let gate: Promise<void>;
  let config: { -readonly [K in 'GIT_MIN_FREE_BYTES' | 'GIT_ARCHIVE_MAX_BYTES' | 'GIT_ARCHIVE_TIMEOUT_MS']: AppConfig[K] };
  let service: ArchiveService;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'tayyar-archive-spec-'));
    builds = [];
    gate = Promise.resolve();
    config = { GIT_MIN_FREE_BYTES: 0, GIT_ARCHIVE_MAX_BYTES: 1024, GIT_ARCHIVE_TIMEOUT_MS: 1000 };
    const reader = { resolve: async (_dir: string, ref: string) => ({ oid: oidOf(ref), kind: 'commit' }) } as unknown as GitReader;
    const runner = {
      archive: async (opts: GitArchiveOptions) => {
        builds.push(opts);
        await gate;
        await writeFile(opts.outputPath, 'archive');
      },
    } as unknown as GitRunner;
    const storage = { root, exists: async () => true, pathFor: () => join(root, 'repo.git') } as unknown as RepoStorage;
    service = new ArchiveService(reader, runner, storage, config as unknown as AppConfig);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const code = (error: unknown) => (error instanceof HttpException ? [error.getStatus(), (error.getResponse() as { message: string }).message] : error);

  it('low disk: a new build is 503 storage_full and leaves nothing; a cached archive is still served', async () => {
    const cached = await service.prepare(grant, 'main', 'zip');
    expect(cached.filename).toBe('demo-main.zip');
    config.GIT_MIN_FREE_BYTES = Number.MAX_SAFE_INTEGER;
    await expect(service.prepare(grant, 'main', 'zip')).resolves.toEqual(cached);
    expect(code(await service.prepare(grant, 'v1.0.0', 'tar.gz').catch((e: unknown) => e))).toEqual([503, 'storage_full']);
    expect(builds).toHaveLength(1);
    expect(readdirSync(join(root, 'cache', 'archives', REPO_ID))).toEqual([cached.path.split('/').at(-1)]);
  });

  it('one build per repository at a time; identical requests share it; a ninth waiting request is 503 archive_busy', async () => {
    gate = new Promise((r) => (release = r));
    const same = [service.prepare(grant, 'main', 'zip'), service.prepare(grant, 'main', 'zip')];
    const others = Array.from({ length: 7 }, (_, i) => service.prepare(grant, `b${i}`, 'zip'));
    // wait until all eight are queued (the queue is private; read it rather than sleep a fixed time)
    const queued = () => (service as unknown as { repoChains: Map<string, { waiting: number }> }).repoChains.get(REPO_ID)?.waiting ?? 0;
    for (let i = 0; i < 500 && (queued() < 8 || builds.length < 1); i++) await new Promise((r) => setTimeout(r, 5));
    expect(queued()).toBe(8); // "main" twice shares one build: 1 + 7 others
    expect(builds).toHaveLength(1); // one build at a time
    expect(code(await service.prepare(grant, 'one-too-many', 'zip').catch((e: unknown) => e))).toEqual([503, 'archive_busy']);
    release();
    const done = await Promise.all([...same, ...others]);
    expect(done[0]).toEqual(done[1]);
    expect(builds).toHaveLength(8);
    // the queue drains: new requests are accepted again
    await expect(service.prepare(grant, 'later', 'zip')).resolves.toMatchObject({ filename: 'demo-later.zip' });
  });
});
