import { BadRequestException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { CODE_SEARCH_DEFAULTS, languageName, parseCodeQuery, shortTerm, type CodeSearchFile, type CodeSearchQuery, type CodeSearchResponse } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.decorators.js';
import { memberRepositories } from '../repositories/visibility.js';
import { snippets } from './code-search.snippets.js';

/** where to search: the caller's memberships, or one repository they can read */
export type SearchScope = { kind: 'member'; auth: AuthContext } | { kind: 'repository'; repositoryId: string };

interface Repo {
  id: string;
  namespace: string;
  slug: string;
  defaultBranch: string;
  isEmpty: boolean;
}

interface Candidate {
  repository_id: string;
  path: string;
  language: string | null;
  path_hit: boolean;
}

interface Hit {
  repository_id: string;
  path: string;
  language: string | null;
  content: string;
}

/** repositories named in the "indexing" / "partial" notes at most */
const NOTE_REPOS = 10;
/** PostgreSQL: canceling statement due to statement timeout */
const QUERY_CANCELED = '57014';

/** `%`, `_` and the escape character itself are text in a LIKE pattern. */
export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * Code search over the index (ADR-068 §4–7). The repositories the caller
 * may search are listed first with the same Prisma filters as everywhere
 * else and passed to one parameterized query as an id array: the access
 * rule lives in one place and the index holds no copy of it. Every term is
 * a LIKE parameter (escaped), never SQL text. The query runs under a
 * statement timeout. Search terms are not logged or audited (§10).
 */
@Injectable()
export class CodeSearchService {
  private readonly logger = new Logger('CodeSearch');

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async search(scope: SearchScope, q: string, page: number): Promise<CodeSearchResponse> {
    if (!this.config.CODE_SEARCH_ENABLED) throw new NotFoundException('search_disabled');
    const parsed = parseCodeQuery(q);
    if (!parsed.ok) throw new BadRequestException(parsed.error);
    const query = parsed.query;
    if (scope.kind === 'member' && shortTerm(query) !== null) throw new BadRequestException('term_too_short');

    const repos = await this.repositories(scope, query);
    const empty: CodeSearchResponse = { total: 0, capped: false, page, pageSize: CODE_SEARCH_DEFAULTS.pageSize, files: [], facets: { repositories: [], languages: [] }, indexing: [], partial: [] };
    if (repos.size === 0) return empty;
    const ids = [...repos.keys()];
    const started = Date.now();

    const { total, facets, hits } = await this.run(ids, query, page);
    const notes = await this.notes(ids, repos);
    this.logger.debug(`search ${Date.now() - started} ms, ${total} files`);

    const files: CodeSearchFile[] = hits.map((h) => {
      const repo = repos.get(h.repository_id)!;
      const s = snippets(h.content, query.terms, query.caseSensitive);
      return { repository: { namespace: repo.namespace, slug: repo.slug, defaultBranch: repo.defaultBranch }, path: h.path, language: h.language, groups: s.groups, more: s.more };
    });
    const byRepo = new Map<string, number>();
    const byLanguage = new Map<string, number>();
    for (const f of facets) {
      byRepo.set(f.repository_id, (byRepo.get(f.repository_id) ?? 0) + f.count);
      if (f.language) byLanguage.set(f.language, (byLanguage.get(f.language) ?? 0) + f.count);
    }
    return {
      ...empty,
      total: Math.min(total, CODE_SEARCH_DEFAULTS.countCap),
      capped: total > CODE_SEARCH_DEFAULTS.countCap,
      files,
      facets: {
        repositories: [...byRepo]
          .map(([id, count]) => ({ namespace: repos.get(id)!.namespace, slug: repos.get(id)!.slug, count }))
          .sort((a, b) => b.count - a.count || `${a.namespace}/${a.slug}`.localeCompare(`${b.namespace}/${b.slug}`)),
        languages: [...byLanguage].map(([id, count]) => ({ id, name: languageName(id), count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      },
      ...notes,
    };
  }

  /** The repositories in scope, narrowed by `repo:`; the access rule is the Prisma filter. */
  private async repositories(scope: SearchScope, query: CodeSearchQuery): Promise<Map<string, Repo>> {
    const where: Prisma.RepositoryWhereInput =
      scope.kind === 'repository'
        ? { id: scope.repositoryId, deletedAt: null }
        : { AND: [memberRepositories(scope.auth), ...(query.repo ? [{ activeSlug: query.repo.slug, namespace: { path: query.repo.namespace } }] : [])] };
    const rows = await this.prisma.repository.findMany({ where, select: { id: true, slug: true, defaultBranch: true, isEmpty: true, namespace: { select: { path: true } } } });
    return new Map(rows.map((r) => [r.id, { id: r.id, namespace: r.namespace.path, slug: r.slug, defaultBranch: r.defaultBranch, isEmpty: r.isEmpty }]));
  }

  private async run(ids: string[], query: CodeSearchQuery, page: number): Promise<{ total: number; facets: Array<{ repository_id: string; language: string | null; count: number }>; hits: Hit[] }> {
    const like = query.caseSensitive ? Prisma.sql`LIKE` : Prisma.sql`ILIKE`;
    const conditions = [
      Prisma.sql`f.repository_id = ANY(${ids}::uuid[])`,
      ...query.terms.map((t) => Prisma.sql`f.content ${like} ${likePattern(t)} ESCAPE '\\'`),
      ...(query.path ? [Prisma.sql`f.path ILIKE ${likePattern(query.path)} ESCAPE '\\'`] : []),
      ...(query.ext ? [Prisma.sql`f.ext = ${query.ext}`] : []),
      ...(query.lang ? [Prisma.sql`f.language = ${query.lang}`] : []),
    ];
    const where = Prisma.join(conditions, ' AND ');
    // files whose path holds a term come first
    const pathHit = Prisma.join(
      query.terms.map((t) => Prisma.sql`f.path ILIKE ${likePattern(t)} ESCAPE '\\'`),
      ' OR ',
    );
    const cap = CODE_SEARCH_DEFAULTS.countCap;
    const size = CODE_SEARCH_DEFAULTS.pageSize;
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('statement_timeout', ${String(this.config.CODE_SEARCH_TIMEOUT_MS)}, true)`;
          // The first cap+1 matches give the count and the side filters. Ordering every match of a
          // common word (all files) would read the whole index, so the page is ordered among these
          // candidates; when there are more, also among the first cap+1 whose path holds a term,
          // so those still come first (ADR-068 §7).
          const keys = (extra: Prisma.Sql) => tx.$queryRaw<Candidate[]>`
            SELECT f.repository_id, f.path, f.language, (${pathHit}) AS path_hit
            FROM code_search_files f WHERE ${where} ${extra} LIMIT ${cap + 1}`;
          const first = await keys(Prisma.empty);
          const total = first.length;
          const candidates = new Map(first.map((c) => [`${c.repository_id}/${c.path}`, c]));
          if (total > cap) for (const c of await keys(Prisma.sql`AND (${pathHit})`)) candidates.set(`${c.repository_id}/${c.path}`, c);
          const facets = new Map<string, { repository_id: string; language: string | null; count: number }>();
          for (const c of first) {
            const key = `${c.repository_id}/${c.language ?? ''}`;
            const f = facets.get(key) ?? { repository_id: c.repository_id, language: c.language, count: 0 };
            f.count++;
            facets.set(key, f);
          }
          const list = [...candidates.values()];
          const hits =
            list.length === 0
              ? []
              : await tx.$queryRaw<Hit[]>`
                  SELECT p.repository_id, p.path, f.language, f.content
                  FROM (
                    SELECT c.repository_id, c.path, c.path_hit, r.pushed_at, r.id AS rid
                    FROM unnest(${list.map((c) => c.repository_id)}::uuid[], ${list.map((c) => c.path)}::text[], ${list.map((c) => c.path_hit)}::boolean[]) AS c(repository_id, path, path_hit)
                    JOIN repositories r ON r.id = c.repository_id
                    ORDER BY c.path_hit DESC, r.pushed_at DESC NULLS LAST, r.id, c.path
                    LIMIT ${size} OFFSET ${(page - 1) * size}
                  ) p
                  JOIN code_search_files f ON f.repository_id = p.repository_id AND f.path = p.path
                  ORDER BY p.path_hit DESC, p.pushed_at DESC NULLS LAST, p.rid, p.path`;
          return { total, facets: [...facets.values()], hits };
        },
        { timeout: this.config.CODE_SEARCH_TIMEOUT_MS + 5_000, maxWait: 5_000 },
      );
    } catch (error) {
      if (isQueryCanceled(error)) throw new ServiceUnavailableException('search_timeout');
      throw error;
    }
  }

  /** Repositories in scope whose index is not ready yet, and those indexed only in part. */
  private async notes(ids: string[], repos: Map<string, Repo>): Promise<{ indexing: string[]; partial: string[] }> {
    const states = await this.prisma.codeSearchRepo.findMany({ where: { repositoryId: { in: ids } }, select: { repositoryId: true, state: true, partial: true } });
    const known = new Map(states.map((s) => [s.repositoryId, s]));
    const name = (id: string) => `${repos.get(id)!.namespace}/${repos.get(id)!.slug}`;
    const indexing = ids.filter((id) => {
      const s = known.get(id);
      // an empty repository has nothing to index
      if (repos.get(id)!.isEmpty) return false;
      return !s || s.state === 'QUEUED' || s.state === 'RUNNING';
    });
    const partial = states.filter((s) => s.partial).map((s) => s.repositoryId);
    return { indexing: indexing.map(name).sort().slice(0, NOTE_REPOS), partial: partial.map(name).sort().slice(0, NOTE_REPOS) };
  }
}

export function isQueryCanceled(error: unknown): boolean {
  const e = error as { code?: string; meta?: { code?: string; driverAdapterError?: { cause?: { originalCode?: string } } }; message?: string };
  return e?.meta?.code === QUERY_CANCELED || e?.meta?.driverAdapterError?.cause?.originalCode === QUERY_CANCELED || /statement timeout/i.test(e?.message ?? '');
}
