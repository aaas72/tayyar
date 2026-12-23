import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { COMPARE_COMMIT_LIMIT, HISTORY_PAGE_SIZE, isObjectId, type CommitDetail, type CommitList, type Compare } from '@tayyar/shared';
import { emptyTree } from '../git/git-diff.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from './repository.resolver.js';

const MAX_SKIP = 1_000_000;

/** nextCursor: the commit the listing started from and how far it got, so pages stay stable while the branch moves. */
export function encodeCursor(oid: string, skip: number): string {
  return Buffer.from(`${oid}.${skip}`).toString('base64url');
}

export function decodeCursor(cursor: string): { oid: string; skip: number } | null {
  const match = /^([0-9a-f]{40}|[0-9a-f]{64})\.(\d{1,7})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!match) return null;
  const skip = Number(match[2]);
  return skip <= MAX_SKIP ? { oid: match[1]!, skip } : null;
}

/**
 * History, commit detail and compare (ADR-040 §12). Read-only; the guard has
 * decided repository.read and every ref arrives validated.
 */
@Injectable()
export class HistoryService {
  constructor(
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
  ) {}

  async commits(grant: ResourceGrant<ResolvedRepository>, ref: string | undefined, path: string, cursor: string | undefined): Promise<CommitList> {
    const gitDir = await this.gitDir(grant);
    const name = ref ?? grant.resource.repository.defaultBranch;
    let start: string;
    let skip = 0;
    if (cursor !== undefined) {
      const decoded = decodeCursor(cursor);
      if (!decoded) throw new BadRequestException('invalid_cursor');
      if ((await this.reader.commitId(gitDir, decoded.oid)) === null) throw new BadRequestException('invalid_cursor');
      ({ oid: start, skip } = decoded);
    } else {
      start = await this.resolve(gitDir, name, 'ref_not_found');
    }
    const page = await this.reader.log(gitDir, [start], { path, skip, limit: HISTORY_PAGE_SIZE + 1 });
    return {
      ref: name,
      path,
      commits: page.slice(0, HISTORY_PAGE_SIZE),
      nextCursor: page.length > HISTORY_PAGE_SIZE ? encodeCursor(start, skip + HISTORY_PAGE_SIZE) : null,
    };
  }

  async commit(grant: ResourceGrant<ResolvedRepository>, id: string): Promise<CommitDetail> {
    const gitDir = await this.gitDir(grant);
    const oid = await this.reader.commitId(gitDir, id);
    if (!oid) throw new NotFoundException('commit_not_found');
    const [commit] = await this.reader.log(gitDir, [oid], { limit: 1 });
    if (!commit) throw new NotFoundException('commit_not_found');
    // Merge commits: the changes against the first parent.
    const base = commit.parents[0] ?? emptyTree(oid.length);
    return {
      commit: { ...commit, message: await this.reader.message(gitDir, oid) },
      diff: await this.reader.diff(gitDir, base, oid),
    };
  }

  async compare(grant: ResourceGrant<ResolvedRepository>, base: string, head: string): Promise<Compare> {
    const gitDir = await this.gitDir(grant);
    const baseOid = await this.resolve(gitDir, base, 'base_not_found');
    const headOid = await this.resolve(gitDir, head, 'head_not_found');
    const mergeBase = await this.reader.mergeBase(gitDir, baseOid, headOid);
    const { ahead, behind } = await this.reader.aheadBehind(gitDir, baseOid, headOid);
    const commits = await this.reader.log(gitDir, [headOid, `^${baseOid}`], { limit: COMPARE_COMMIT_LIMIT });
    return {
      base: { ref: base, oid: baseOid },
      head: { ref: head, oid: headOid },
      mergeBase,
      ahead,
      behind,
      commits: commits.reverse(),
      diff: mergeBase ? await this.reader.diff(gitDir, mergeBase, headOid) : null,
    };
  }

  private async resolve(gitDir: string, ref: string, notFound: string): Promise<string> {
    const resolved = isObjectId(ref) ? await this.reader.commitId(gitDir, ref) : (await this.reader.resolve(gitDir, ref))?.oid;
    if (!resolved) throw new NotFoundException(notFound);
    return resolved;
  }

  private async gitDir(grant: ResourceGrant<ResolvedRepository>): Promise<string> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    return this.storage.pathFor(id);
  }
}
