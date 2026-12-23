import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Leftovers of a crashed build are removed after this long. */
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Where Pages builds live (ADR-066 §6): GIT_STORAGE_ROOT/pages/<site>/<build>/,
 * work in GIT_STORAGE_ROOT/pages/.tmp. Paths come only from database ids,
 * never from user input (SECURITY T9). Builds can be made again from their
 * source, so this directory is not part of the backup.
 */
@Injectable()
export class PagesStorage implements OnModuleInit {
  readonly root: string;
  private readonly tmp: string;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.root = join(resolve(config.GIT_STORAGE_ROOT), 'pages');
    this.tmp = join(this.root, '.tmp');
  }

  async onModuleInit(): Promise<void> {
    await mkdir(this.tmp, { recursive: true, mode: 0o750 });
  }

  buildDir(siteId: string, buildId: string): string {
    return this.inside(join(this.root, checkId(siteId), checkId(buildId)));
  }

  siteDir(siteId: string): string {
    return this.inside(join(this.root, checkId(siteId)));
  }

  /** A fresh work path (not created) inside the storage root, for git archive and uploads. */
  tmpPath(suffix = ''): string {
    return join(this.tmp, `${randomUUID()}${suffix}`);
  }

  async tmpDir(): Promise<string> {
    const dir = this.tmpPath();
    await mkdir(dir, { mode: 0o750 });
    return dir;
  }

  /**
   * Moves an extracted build into place. A build being made again replaces
   * the old files: the old directory is moved aside first, then removed.
   */
  async publish(work: string, siteId: string, buildId: string): Promise<void> {
    const target = this.buildDir(siteId, buildId);
    await mkdir(this.siteDir(siteId), { recursive: true, mode: 0o750 });
    let old: string | null = null;
    if (await exists(target)) {
      old = this.tmpPath('.old');
      await rename(target, old);
    }
    await rename(work, target);
    if (old) await rm(old, { recursive: true, force: true });
  }

  async remove(path: string): Promise<void> {
    await rm(this.inside(path), { recursive: true, force: true });
  }

  /**
   * Removes every build directory that is not in `keep` (`<site>/<build>`),
   * empty or unknown site directories, and old work files. Returns how many
   * directories went.
   */
  async sweep(keep: ReadonlySet<string>, now = Date.now()): Promise<number> {
    let removed = 0;
    for (const site of await list(this.root)) {
      if (site === '.tmp') continue;
      const siteDir = join(this.root, site);
      if (!UUID.test(site)) {
        await rm(siteDir, { recursive: true, force: true });
        removed++;
        continue;
      }
      const builds = await list(siteDir);
      let left = 0;
      for (const build of builds) {
        if (keep.has(`${site}/${build}`)) left++;
        else {
          await rm(join(siteDir, build), { recursive: true, force: true });
          removed++;
        }
      }
      if (left === 0) await rm(siteDir, { recursive: true, force: true });
    }
    for (const entry of await list(this.tmp)) {
      const path = join(this.tmp, entry);
      const info = await stat(path).catch(() => null);
      if (info && now - info.mtimeMs > TMP_MAX_AGE_MS) await rm(path, { recursive: true, force: true });
    }
    return removed;
  }

  private inside(path: string): string {
    const full = resolve(path);
    if (!full.startsWith(this.root + sep)) throw new Error('path outside the pages root');
    return full;
  }
}

function checkId(id: string): string {
  if (!UUID.test(id)) throw new Error('invalid id');
  return id;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function list(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => []);
}
