import { Inject, Injectable } from '@nestjs/common';
import { pagesUrl, type CreatableNamespace, type RepoTemplate, type Repository as RepositoryDto, type RepositoryList, type RepositoryListItem } from '@tayyar/shared';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { Prisma, Repository } from '../../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.decorators.js';
import { accessInfo } from '../rbac/access.service.js';
import type { Access } from '../rbac/access-policy.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from './repository.resolver.js';
import { readableRepositories, usableTemplates } from './visibility.js';

export const REPO_PAGE_SIZE = 50;
const TEMPLATE_LIST_LIMIT = 200;

const toItem = (repo: Repository, namespace: { path: string; kind: 'USER' | 'PROJECT' }): RepositoryListItem => ({
  id: repo.id,
  namespace: namespace.path,
  namespaceKind: namespace.kind,
  slug: repo.slug,
  fullName: `${namespace.path}/${repo.slug}`,
  description: repo.description,
  defaultBranch: repo.defaultBranch,
  isArchived: repo.isArchived,
  isEmpty: repo.isEmpty,
  createdAt: repo.createdAt.toISOString(),
  pushedAt: repo.pushedAt?.toISOString() ?? null,
  templateScope: repo.templateScope,
});

/** Clone addresses (ADR-040 §13): HTTPS from the first APP_ORIGINS entry, SSH from GIT_SSH_URL if set. */
export function cloneUrls(config: Pick<AppConfig, 'APP_ORIGINS' | 'GIT_SSH_URL'>, fullName: string): RepositoryDto['cloneUrls'] {
  const origin = config.APP_ORIGINS[0] ?? '';
  return { https: `${origin}/${fullName}.git`, ssh: config.GIT_SSH_URL ? `${config.GIT_SSH_URL}/${fullName}.git` : null };
}

export const toRepositoryDto = (
  resolved: ResolvedRepository,
  access: Access,
  config: Pick<AppConfig, 'APP_ORIGINS' | 'GIT_SSH_URL'>,
  openIssues: number,
  pagesUrl: string | null = null,
  openSecurityAlerts = 0,
): RepositoryDto => {
  const item = toItem(resolved.repository, { path: resolved.namespacePath, kind: resolved.ctx.namespaceKind });
  return { ...item, access: accessInfo(access), cloneUrls: cloneUrls(config, item.fullName), openIssues, openSecurityAlerts, secretScanEnabled: resolved.repository.secretScanEnabled, pagesUrl };
};

/** ADR-066 §10: the live site's address for the repository header; null without a live, running site. */
export async function livePagesUrl(db: PrismaService, config: Pick<AppConfig, 'PAGES_DOMAIN' | 'PAGES_SCHEME' | 'PAGES_PORT'>, repositoryId: string): Promise<string | null> {
  if (!config.PAGES_DOMAIN) return null;
  const site = await db.pagesSite.findUnique({ where: { repositoryId }, select: { label: true, liveBuildId: true, suspendedAt: true } });
  if (!site?.liveBuildId || site.suspendedAt) return null;
  return pagesUrl(config.PAGES_SCHEME, config.PAGES_DOMAIN, site.label, null, config.PAGES_PORT ?? '');
}

/** Open issues of one repository, for the menu counter (ADR-058 §12). */
export const openIssueCount = (db: PrismaService, repositoryId: string): Promise<number> => db.issue.count({ where: { repositoryId, state: 'OPEN' } });
export const openSecurityAlertCount = (db: PrismaService, repositoryId: string): Promise<number> => db.securityAlert.count({ where: { repositoryId, state: 'open' } });

/** Repository metadata reads; lifecycle changes are in RepositoryLifecycleService. */
@Injectable()
export class RepositoriesService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /**
   * Repositories the caller can read (readableRepositories). The list is not
   * an "access" in the audit sense: opening a repository is
   * (admin.repository.accessed).
   */
  async list(auth: AuthContext, q: string | undefined, page: number, namespace?: string): Promise<RepositoryList> {
    const where: Prisma.RepositoryWhereInput = {
      AND: [
        readableRepositories(auth),
        namespace ? { namespace: { path: namespace } } : {},
        q
          ? {
              OR: [
                { slug: { contains: q.toLowerCase() } },
                { namespace: { path: { contains: q.toLowerCase() } } },
                { description: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {},
      ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.repository.count({ where }),
      this.prisma.repository.findMany({
        where,
        include: { namespace: { select: { path: true, kind: true } } },
        orderBy: [{ namespace: { path: 'asc' } }, { slug: 'asc' }],
        skip: (page - 1) * REPO_PAGE_SIZE,
        take: REPO_PAGE_SIZE,
      }),
    ]);
    return { items: rows.map((r) => toItem(r, r.namespace)), page, pageSize: REPO_PAGE_SIZE, total };
  }

  async get(grant: ResourceGrant<ResolvedRepository>): Promise<RepositoryDto> {
    const id = grant.resource.repository.id;
    return toRepositoryDto(grant.resource, grant.access, this.config, await openIssueCount(this.prisma, id), await livePagesUrl(this.prisma, this.config, id), await openSecurityAlertCount(this.prisma, id));
  }

  /** ADR-065 §6: templates the caller may use, company-wide ones first; empty templates are left out. */
  async templates(auth: AuthContext): Promise<RepoTemplate[]> {
    const rows = await this.prisma.repository.findMany({
      where: { AND: [usableTemplates(auth), { isEmpty: false }] },
      include: { namespace: { select: { path: true } } },
      orderBy: [{ templateScope: 'desc' }, { namespace: { path: 'asc' } }, { slug: 'asc' }],
      take: TEMPLATE_LIST_LIMIT,
    });
    return rows.map((r) => ({
      fullName: `${r.namespace.path}/${r.slug}`,
      description: r.description,
      scope: r.templateScope ?? 'MEMBERS',
      defaultBranch: r.defaultBranch,
      pushedAt: r.pushedAt?.toISOString() ?? null,
    }));
  }

  /**
   * Namespaces the caller may create repositories in (and transfer to, as an
   * OWNER): their personal namespace and projects where they are MAINTAINER
   * or OWNER (repository.create, SECURITY §4.2).
   */
  async creatableNamespaces(auth: AuthContext): Promise<CreatableNamespace[]> {
    const [own, projects] = await Promise.all([
      this.prisma.namespace.findUnique({ where: { userId: auth.user.id }, select: { path: true } }),
      this.prisma.namespace.findMany({
        where: {
          kind: 'PROJECT',
          project: { deletedAt: null, members: { some: { userId: auth.user.id, role: { in: ['OWNER', 'MAINTAINER'] } } } },
        },
        select: { path: true, project: { select: { name: true } } },
        orderBy: { path: 'asc' },
      }),
    ]);
    return [
      ...(own ? [{ path: own.path, kind: 'USER' as const, name: auth.user.displayName }] : []),
      ...projects.map((p) => ({ path: p.path, kind: 'PROJECT' as const, name: p.project?.name ?? p.path })),
    ];
  }
}
