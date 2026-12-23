import { Injectable, NotFoundException } from '@nestjs/common';
import { CONTRIBUTORS_SCAN_LIMIT, CONTRIBUTORS_SHOWN, isObjectId, type Contributor, type RepoContributors, type RepoLanguages } from '@tayyar/shared';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import { languageBreakdown } from './languages.js';
import type { ResolvedRepository } from './repository.resolver.js';

/** Results per commit are immutable, so a small cache serves repeated home page views. */
class CommitCache<T> {
  private readonly entries = new Map<string, T>();
  constructor(private readonly max: number) {}
  get(key: string): T | undefined {
    const value = this.entries.get(key);
    if (value !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, value);
    }
    return value;
  }
  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    if (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
  }
}

/**
 * Repository home sidebar (ADR-079): languages by file size and the authors
 * of the commits. Read-only; the guard has decided repository.read.
 */
@Injectable()
export class InsightsService {
  private readonly languageCache = new CommitCache<RepoLanguages['languages']>(500);
  private readonly authorCache = new CommitCache<Omit<RepoContributors, 'commit'>>(200);

  constructor(
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly prisma: PrismaService,
  ) {}

  async languages(grant: ResourceGrant<ResolvedRepository>, ref: string | undefined): Promise<RepoLanguages> {
    const { gitDir, commit } = await this.start(grant, ref);
    if (!commit) return { commit: null, languages: [] };
    const key = `${grant.resource.repository.id}:${commit}`;
    let languages = this.languageCache.get(key);
    if (!languages) {
      languages = languageBreakdown(await this.reader.treeFiles(gitDir, commit));
      this.languageCache.set(key, languages);
    }
    return { commit, languages };
  }

  /**
   * Authors grouped by commit e-mail (case-insensitive), most commits first.
   * An e-mail that belongs to a platform account links to it; deleted
   * accounts (ADR-077) do not.
   */
  async contributors(grant: ResourceGrant<ResolvedRepository>, ref: string | undefined): Promise<RepoContributors> {
    const { gitDir, commit } = await this.start(grant, ref);
    if (!commit) return { commit: null, total: 0, contributors: [], truncated: false };
    const key = `${grant.resource.repository.id}:${commit}`;
    let result = this.authorCache.get(key);
    if (!result) {
      const authors = await this.reader.authors(gitDir, commit, CONTRIBUTORS_SCAN_LIMIT + 1);
      const truncated = authors.length > CONTRIBUTORS_SCAN_LIMIT;
      const byEmail = new Map<string, { name: string; commits: number }>();
      for (const a of authors.slice(0, CONTRIBUTORS_SCAN_LIMIT)) {
        const email = a.email.trim().toLowerCase();
        const k = email || `name:${a.name}`;
        const entry = byEmail.get(k);
        if (entry) entry.commits += 1;
        else byEmail.set(k, { name: a.name || email, commits: 1 }); // newest first: the latest name wins
      }
      const top = [...byEmail.entries()]
        .sort(([, a], [, b]) => b.commits - a.commits || a.name.localeCompare(b.name))
        .slice(0, CONTRIBUTORS_SHOWN);
      const emails = top.map(([k]) => k).filter((k) => !k.startsWith('name:'));
      const users = emails.length
        ? await this.prisma.user.findMany({
            where: { email: { in: emails }, status: { not: 'DEACTIVATED' } },
            select: { email: true, username: true, displayName: true },
          })
        : [];
      const userByEmail = new Map(users.map((u) => [u.email, { username: u.username, displayName: u.displayName }]));
      const contributors: Contributor[] = top.map(([k, v]) => ({ name: v.name, user: userByEmail.get(k) ?? null, commits: v.commits }));
      result = { total: byEmail.size, contributors, truncated };
      this.authorCache.set(key, result);
    }
    return { commit, ...result };
  }

  private async start(grant: ResourceGrant<ResolvedRepository>, ref: string | undefined): Promise<{ gitDir: string; commit: string | null }> {
    const { id, defaultBranch } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    const gitDir = this.storage.pathFor(id);
    if (ref === undefined) return { gitDir, commit: (await this.reader.resolve(gitDir, defaultBranch))?.oid ?? null };
    const commit = isObjectId(ref) ? await this.reader.commitId(gitDir, ref) : (await this.reader.resolve(gitDir, ref))?.oid;
    if (!commit) throw new NotFoundException('ref_not_found');
    return { gitDir, commit };
  }
}
