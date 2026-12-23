import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, rmdir, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { Inject, Injectable, Logger, NotFoundException, PayloadTooLargeException, ServiceUnavailableException } from '@nestjs/common';
import { archiveBaseName, type ArchiveFormat } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { GitReader } from '../git/git-reader.js';
import { GitOutputTooLargeError, RepositoryStorageMissingError } from '../git/git.errors.js';
import { GitRunner } from '../git/git-runner.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from './repository.resolver.js';

/** A built archive stays this long (ADR-044 §8). */
export const ARCHIVE_TTL_MS = 60 * 60 * 1000;
/** Requests waiting for one repository's archives; more get 503. */
const REPO_QUEUE_MAX = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CONTENT_TYPES: Record<ArchiveFormat, string> = { zip: 'application/zip', 'tar.gz': 'application/gzip' };

export interface ArchiveFile {
  path: string;
  filename: string;
  contentType: string;
}

/**
 * Archive downloads (ADR-044 §8). `git archive` runs once per (commit,
 * format, prefix) and the file is kept for an hour under
 * <storage>/cache/archives/<repository id>/. One build per repository at a
 * time; identical requests share it. Free space below GIT_MIN_FREE_BYTES
 * refuses new builds (cached ones are still served).
 */
@Injectable()
export class ArchiveService {
  private readonly logger = new Logger('Archive');
  private readonly cacheRoot: string;
  private readonly building = new Map<string, Promise<void>>();
  private readonly repoChains = new Map<string, { tail: Promise<unknown>; waiting: number }>();

  constructor(
    private readonly reader: GitReader,
    private readonly runner: GitRunner,
    private readonly storage: RepoStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.cacheRoot = join(storage.root, 'cache', 'archives');
  }

  async prepare(grant: ResourceGrant<ResolvedRepository>, ref: string, format: ArchiveFormat): Promise<ArchiveFile> {
    const { id, slug } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    const gitDir = this.storage.pathFor(id);
    const resolved = await this.reader.resolve(gitDir, ref);
    if (!resolved) throw new NotFoundException('ref_not_found');
    const base = archiveBaseName(slug, ref);
    const key = createHash('sha256').update(`${resolved.oid}\0${format}\0${base}`).digest('hex');
    const path = join(this.dirFor(id), `${key}.${format}`);
    const file = { path, filename: `${base}.${format}`, contentType: CONTENT_TYPES[format] };
    if (await this.fresh(path)) return file;

    let build = this.building.get(path);
    if (!build) {
      build = this.serial(id, () => this.build(gitDir, path, format, base, resolved.oid)).finally(() => this.building.delete(path));
      this.building.set(path, build);
    }
    await build;
    return file;
  }

  /** Removes archives and leftovers older than `cutoff` and empty directories. Returns how many files. */
  async clean(cutoff: Date): Promise<number> {
    let removed = 0;
    const repos = await readdir(this.cacheRoot).catch(() => [] as string[]);
    for (const repo of repos) {
      if (!UUID.test(repo)) continue;
      const dir = join(this.cacheRoot, repo);
      const entries = await readdir(dir).catch(() => [] as string[]);
      for (const entry of entries) {
        const info = await stat(join(dir, entry)).catch(() => null);
        if (info && info.mtime < cutoff) {
          await rm(join(dir, entry), { force: true });
          removed++;
        }
      }
      await rmdir(dir).catch(() => undefined);
    }
    return removed;
  }

  private dirFor(repositoryId: string): string {
    if (!UUID.test(repositoryId)) throw new Error('invalid repository id');
    return join(this.cacheRoot, repositoryId);
  }

  private async fresh(path: string): Promise<boolean> {
    const info = await stat(path).catch(() => null);
    return info !== null && Date.now() - info.mtime.getTime() < ARCHIVE_TTL_MS;
  }

  private async build(gitDir: string, path: string, format: ArchiveFormat, base: string, oid: string): Promise<void> {
    if (await this.fresh(path)) return;
    await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
    if (this.config.GIT_MIN_FREE_BYTES > 0) {
      const fs = await statfs(this.storage.root);
      if (fs.bavail * fs.bsize < this.config.GIT_MIN_FREE_BYTES) throw new ServiceUnavailableException('storage_full');
    }
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
      await this.runner.archive({
        gitDir,
        args: [`--format=${format}`, `--prefix=${base}/`, '--end-of-options', oid],
        outputPath: tmp,
        maxBytes: this.config.GIT_ARCHIVE_MAX_BYTES,
        timeoutMs: this.config.GIT_ARCHIVE_TIMEOUT_MS,
      });
      await rename(tmp, path);
    } catch (error) {
      await rm(tmp, { force: true });
      if (error instanceof GitOutputTooLargeError) throw new PayloadTooLargeException('archive_too_large');
      throw error;
    }
  }

  /** One build per repository at a time (export-subst cost, ADR-044 §8); a bounded wait. */
  private async serial<T>(repositoryId: string, task: () => Promise<T>): Promise<T> {
    const chain = this.repoChains.get(repositoryId) ?? { tail: Promise.resolve(), waiting: 0 };
    if (chain.waiting >= REPO_QUEUE_MAX) {
      this.logger.warn(`archive queue full for repository ${repositoryId}`);
      throw new ServiceUnavailableException('archive_busy');
    }
    chain.waiting++;
    this.repoChains.set(repositoryId, chain);
    const run = chain.tail.catch(() => undefined).then(task);
    chain.tail = run;
    try {
      return await run;
    } finally {
      chain.waiting--;
      if (chain.waiting === 0 && this.repoChains.get(repositoryId) === chain) this.repoChains.delete(repositoryId);
    }
  }
}
