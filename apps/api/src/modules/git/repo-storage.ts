import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { GitCommandError, GitError, RepositoryStorageMissingError } from './git.errors.js';
import { GitRunner } from './git-runner.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Repository paths on disk (GIT_ENGINE_DESIGN §3, ADR-014). A path is only
 * ever built from a validated UUID, never from user input, and must resolve
 * inside the storage root. Fan-out directories use the last four hex digits:
 * the first ones of a UUIDv7 are a timestamp.
 */
@Injectable()
export class RepoStorage implements OnModuleInit {
  readonly root: string;
  private readonly repositories: string;
  private readonly trash: string;
  private readonly tmp: string;
  readonly hooks: string;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly runner: GitRunner,
  ) {
    this.root = resolve(config.GIT_STORAGE_ROOT);
    this.repositories = join(this.root, 'repositories');
    this.trash = join(this.root, 'trash');
    this.tmp = join(this.root, 'tmp');
    // Platform hooks arrive with Phase 5; repositories point here from the start.
    this.hooks = join(this.root, 'hooks');
  }

  async onModuleInit(): Promise<void> {
    for (const dir of [this.repositories, this.trash, this.tmp, this.hooks]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
    }
  }

  pathFor(id: string): string {
    const hex = this.hexOf(id);
    return this.inside(this.repositories, join(this.repositories, hex.slice(-4, -2), hex.slice(-2), `${id}.git`));
  }

  trashPathFor(id: string): string {
    this.hexOf(id);
    return this.inside(this.trash, join(this.trash, `${id}.git`));
  }

  async exists(id: string): Promise<boolean> {
    return isDirectory(this.pathFor(id));
  }

  async existsInTrash(id: string): Promise<boolean> {
    return isDirectory(this.trashPathFor(id));
  }

  /**
   * Creates a bare repository (§3.1): prepared under tmp/, optionally seeded
   * (README commit), then moved into place with one rename. Anything left
   * in tmp/ on failure is removed.
   */
  async create(id: string, defaultBranch: string, seed?: (gitDir: string) => Promise<unknown>): Promise<string> {
    const target = this.pathFor(id);
    if (await isDirectory(target)) throw new GitError('repository directory already exists');
    const work = this.inside(this.tmp, join(this.tmp, `${id}.git`));
    await rm(work, { recursive: true, force: true });
    try {
      await this.git(['init', '--bare', '--template=', `--initial-branch=${defaultBranch}`, '--', work]);
      for (const [key, value] of this.repositoryConfig()) {
        await this.git(['config', key, value], work);
      }
      if (seed) await seed(work);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await rename(work, target);
      return target;
    } catch (error) {
      await rm(work, { recursive: true, force: true });
      throw error;
    }
  }

  /** Undoes create() when the database transaction did not commit. */
  async discard(id: string): Promise<void> {
    await rm(this.pathFor(id), { recursive: true, force: true });
  }

  /** Soft delete (ADR-039 §2): repositories/…/<id>.git → trash/<id>.git. */
  async moveToTrash(id: string): Promise<void> {
    const from = this.pathFor(id);
    if (!(await isDirectory(from))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    await rename(from, this.trashPathFor(id));
  }

  async restoreFromTrash(id: string): Promise<void> {
    const from = this.trashPathFor(id);
    if (!(await isDirectory(from))) throw new RepositoryStorageMissingError(`repository ${id} is missing in trash`);
    const to = this.pathFor(id);
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    await rename(from, to);
  }

  /** Permanently removes a trashed repository; a missing directory is fine (idempotent). */
  async purge(id: string): Promise<void> {
    await rm(this.trashPathFor(id), { recursive: true, force: true });
  }

  /** Removes tmp/ entries older than `cutoff` (crashed creations). Returns how many. */
  async cleanTmp(cutoff: Date): Promise<number> {
    let removed = 0;
    for (const entry of await readdir(this.tmp)) {
      const path = this.inside(this.tmp, join(this.tmp, entry));
      const info = await stat(path).catch(() => null);
      if (info && info.mtime < cutoff) {
        await rm(path, { recursive: true, force: true });
        removed++;
      }
    }
    return removed;
  }

  /** GIT_ENGINE §3.1; the decision about force pushes lives in the hook (Phase 5/7). */
  private repositoryConfig(): Array<[string, string]> {
    return [
      ['core.hooksPath', this.hooks],
      ['receive.fsckObjects', 'true'],
      ['transfer.fsckObjects', 'true'],
      ['receive.denyNonFastForwards', 'false'],
      ['receive.hideRefs', 'refs/pull'],
      ['uploadpack.allowFilter', 'true'],
      ['gc.auto', '0'],
      ['core.logAllRefUpdates', 'true'],
    ];
  }

  private async git(args: string[], gitDir?: string): Promise<void> {
    const result = await this.runner.run({ args, gitDir, pool: 'write' });
    if (result.exitCode !== 0) throw new GitCommandError(args[0] ?? '', result.exitCode);
  }

  private hexOf(id: string): string {
    if (!UUID.test(id)) throw new GitError('invalid repository id');
    return id.replaceAll('-', '');
  }

  private inside(base: string, path: string): string {
    const full = resolve(path);
    if (!full.startsWith(base + sep)) throw new GitError('path escapes the storage root');
    return full;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  const info = await stat(path).catch(() => null);
  return info?.isDirectory() ?? false;
}
