import { Injectable, NotFoundException } from '@nestjs/common';
import { CODE_SEARCH_DEFAULTS, type RepoPathsResponse } from '@tayyar/shared';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';

const CACHE_ENTRIES = 32;
const CACHE_MS = 60_000;

/**
 * Go to file (ADR-068 §8): every path of a branch, tag or commit, for the
 * browser to filter. Independent of the index, so it works on any ref at
 * once. A commit's listing never changes: kept briefly by commit id.
 */
@Injectable()
export class RepoPathsService {
  private readonly cache = new Map<string, { at: number; paths: string[]; truncated: boolean }>();

  constructor(
    private readonly reader: GitReader,
    private readonly repos: RepoStorage,
  ) {}

  async paths(grant: ResourceGrant<ResolvedRepository>, ref: string): Promise<RepoPathsResponse> {
    const repository = grant.resource.repository;
    const gitDir = this.repos.pathFor(repository.id);
    const resolved = repository.isEmpty ? null : await this.reader.resolve(gitDir, ref);
    if (!resolved) throw new NotFoundException('ref_not_found');
    const key = `${repository.id}:${resolved.oid}`;
    const now = Date.now();
    let hit = this.cache.get(key);
    if (!hit || now - hit.at > CACHE_MS) {
      const listed = await this.reader.treePaths(gitDir, resolved.oid, CODE_SEARCH_DEFAULTS.maxPaths);
      hit = { at: now, ...listed };
      this.cache.delete(key);
      this.cache.set(key, hit);
      while (this.cache.size > CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    }
    return { ref, commit: resolved.oid, paths: hit.paths, truncated: hit.truncated };
  }
}
