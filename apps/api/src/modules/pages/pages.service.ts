import { randomBytes } from 'node:crypto';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  derivePagesLabel,
  isValidPagesLabel,
  pagesUrl,
  type PagesBuild,
  type PagesInfo,
  type PagesPreview,
  type PagesPreviewResponse,
  type PutPagesRequest,
  PutPagesRequestSchema,
} from '@tayyar/shared';
import type { z } from 'zod';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import { textParams, type TextParams } from '../../core/i18n/server-text.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import { decide } from '../rbac/access-policy.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { buildMatches, PagesDeployService } from './pages-deploy.service.js';
import { PagesTriggerService } from './pages-trigger.service.js';

type Grant = ResourceGrant<ResolvedRepository>;
const isUniqueViolation = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
type PutBody = z.output<typeof PutPagesRequestSchema>;
const BUILD_LIST = 10;

type BuildRow = {
  id: string;
  sha: string;
  source: 'BRANCH' | 'CI';
  folder: string;
  state: 'QUEUED' | 'RUNNING' | 'READY' | 'FAILED' | 'EXPIRED';
  error: string | null;
  errorParams: Prisma.JsonValue;
  bytes: bigint | null;
  files: number | null;
  createdAt: Date;
  finishedAt: Date | null;
};

/** A build with the values of its error code (ADR-084); the web words the code. */
export type PagesBuildDto = PagesBuild & { errorParams: TextParams | null };

export function buildDto(b: BuildRow, liveId: string | null): PagesBuildDto {
  return {
    id: b.id,
    sha: b.sha,
    source: b.source === 'CI' ? 'ci' : 'branch',
    folder: b.folder,
    state: b.state.toLowerCase() as PagesBuild['state'],
    error: b.error,
    errorParams: textParams(b.errorParams),
    bytes: b.bytes === null ? null : Number(b.bytes),
    files: b.files,
    live: b.id === liveId,
    createdAt: b.createdAt.toISOString(),
    finishedAt: b.finishedAt?.toISOString() ?? null,
  };
}

/**
 * Pages settings of a repository (ADR-066 §3, §6, §7; PHASE_15 plan §3).
 * Reading is repository.read; changing is repository.settings (no ADMIN
 * override: a system ADMIN who is not a member uses the admin endpoint,
 * which can only stop or restart a site, always with a reason).
 */
@Injectable()
export class PagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly reader: GitReader,
    private readonly repos: RepoStorage,
    private readonly trigger: PagesTriggerService,
    private readonly deploy: PagesDeployService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get configured(): boolean {
    return Boolean(this.config.PAGES_DOMAIN);
  }

  url(label: string, preview: number | null = null): string {
    return pagesUrl(this.config.PAGES_SCHEME, this.config.PAGES_DOMAIN ?? '', label, preview, this.config.PAGES_PORT ?? '');
  }

  async info(grant: Grant): Promise<PagesInfo> {
    const canManage = decide(grant.access, 'repository.settings') === 'allow';
    if (!this.configured) return { configured: false, site: null, builds: [], canManage };
    const site = await this.prisma.pagesSite.findUnique({
      where: { repositoryId: grant.resource.repository.id },
      include: { liveBuild: true, builds: { orderBy: { createdAt: 'desc' }, take: BUILD_LIST } },
    });
    if (!site) return { configured: true, site: null, builds: [], canManage };
    return {
      configured: true,
      canManage,
      site: {
        label: site.label,
        url: this.url(site.label),
        source: site.source === 'CI' ? 'ci' : 'branch',
        branch: site.branch,
        folder: site.folder,
        visibility: site.visibility === 'INTERNAL' ? 'internal' : 'repository',
        spa: site.spa,
        previews: site.previewsEnabled,
        suspended: site.suspendedAt ? { at: site.suspendedAt.toISOString(), reason: site.suspendedReason ?? '' } : null,
        live: site.liveBuild ? buildDto(site.liveBuild, site.liveBuildId) : null,
      },
      builds: site.builds.map((b) => buildDto(b, site.liveBuildId)),
    };
  }

  async previewOf(grant: Grant, number: number): Promise<PagesPreviewResponse> {
    const repositoryId = grant.resource.repository.id;
    const pr = await this.prisma.pullRequest.findFirst({ where: { repositoryId, number }, select: { id: true } });
    if (!pr) throw new NotFoundException('pull_request_not_found');
    return { preview: await this.preview(repositoryId, pr.id) };
  }

  /** The preview of an open pull request, for the pull request page (§10). */
  async preview(repositoryId: string, pullRequestId: string): Promise<(PagesPreview & { errorParams: TextParams | null }) | null> {
    if (!this.configured) return null;
    const preview = await this.prisma.pagesPreview.findUnique({
      where: { pullRequestId },
      include: { site: { select: { label: true, repositoryId: true, suspendedAt: true, source: true, folder: true } }, pullRequest: { select: { state: true } } },
    });
    if (!preview || preview.site.repositoryId !== repositoryId || preview.site.suspendedAt || preview.pullRequest.state !== 'OPEN') return null;
    const build = await this.prisma.pagesBuild.findFirst({
      where: { siteId: preview.siteId, sha: preview.headSha, source: preview.site.source, folder: preview.site.source === 'BRANCH' ? preview.site.folder : '' },
      select: { state: true, error: true, errorParams: true },
    });
    return {
      state: preview.buildId ? 'ready' : ((build?.state.toLowerCase() as PagesPreview['state']) ?? null),
      url: this.url(preview.site.label, preview.number),
      sha: preview.headSha,
      error: preview.buildId ? null : (build?.error ?? null),
      errorParams: preview.buildId ? null : textParams(build?.errorParams ?? null),
      source: preview.site.source === 'CI' ? 'ci' : 'branch',
    };
  }

  async put(grant: Grant, auth: AuthContext, input: PutPagesRequest, client: ClientContext): Promise<PagesInfo> {
    this.requireConfigured();
    const body: PutBody = PutPagesRequestSchema.parse(input);
    const { resource } = grant;
    const repositoryId = resource.repository.id;
    const gitDir = this.repos.pathFor(repositoryId);
    const head = await this.reader.branchOid(gitDir, body.branch);
    if (!head) throw new UnprocessableEntityException('pages_branch_not_found');
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.lockWritable(tx, repositoryId);
        const existing = await tx.pagesSite.findUnique({ where: { repositoryId } });
        const label = body.label ?? existing?.label ?? (await this.freeLabel(tx, resource.namespacePath, resource.repository.slug));
        const data = {
          label,
          source: body.source === 'ci' ? ('CI' as const) : ('BRANCH' as const),
          branch: body.branch,
          folder: body.source === 'branch' ? body.folder : '',
          visibility: body.visibility === 'internal' ? ('INTERNAL' as const) : ('REPOSITORY' as const),
          spa: body.spa,
          previewsEnabled: body.previews,
        };
        const site = existing
          ? await tx.pagesSite.update({ where: { id: existing.id }, data })
          : await tx.pagesSite.create({ data: { ...data, repositoryId } });
        if (!data.previewsEnabled) await tx.pagesPreview.deleteMany({ where: { siteId: site.id } });
        const sourceChanged = !existing || existing.source !== data.source || existing.branch !== data.branch || existing.folder !== data.folder;
        if (sourceChanged && !site.suspendedAt) {
          const build = await this.trigger.ensureBuild(tx, site, head);
          if (build?.state === 'READY') await this.deploy.makeLive(tx, site.id, build.id);
        }
        await this.recordChange(tx, grant, auth, client, existing, site);
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('pages_label_taken');
      throw error;
    }
    return this.info(grant);
  }

  async remove(grant: Grant, auth: AuthContext, client: ClientContext): Promise<void> {
    this.requireConfigured();
    const { resource } = grant;
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, resource.repository.id);
      const site = await tx.pagesSite.findUnique({ where: { repositoryId: resource.repository.id } });
      if (!site) throw new NotFoundException('pages_not_enabled');
      // builds, previews and site logins go with it; the files leave in the next sweep
      await tx.pagesSite.delete({ where: { id: site.id } });
      await this.record(tx, grant.resource, auth, client, 'pages.disabled', { label: site.label });
    });
  }

  /** Branch source: build the head again (§6). CI sites are built by running CI again. */
  async rebuild(grant: Grant): Promise<PagesInfo> {
    this.requireConfigured();
    const repositoryId = grant.resource.repository.id;
    const site = await this.prisma.pagesSite.findUnique({ where: { repositoryId } });
    if (!site) throw new NotFoundException('pages_not_enabled');
    if (site.suspendedAt) throw new ForbiddenException('pages_suspended');
    if (site.source === 'CI') throw new ConflictException('pages_rebuild_ci');
    const head = await this.reader.branchOid(this.repos.pathFor(repositoryId), site.branch);
    if (!head) throw new UnprocessableEntityException('pages_branch_not_found');
    await this.prisma.$transaction(async (tx) => {
      await this.lockWritable(tx, repositoryId);
      await tx.pagesBuild.upsert({
        where: { siteId_sha_source_folder: { siteId: site.id, sha: head, source: 'BRANCH', folder: site.folder } },
        create: { siteId: site.id, sha: head, source: 'BRANCH', folder: site.folder },
        update: { state: 'QUEUED', error: null, errorParams: Prisma.DbNull, startedAt: null, finishedAt: null, leasedUntil: null },
      });
    });
    return this.info(grant);
  }

  /** Rollback (§6): a ready build from the list goes live again. */
  async activate(grant: Grant, auth: AuthContext, buildId: string, client: ClientContext): Promise<PagesInfo> {
    this.requireConfigured();
    const repositoryId = grant.resource.repository.id;
    await this.prisma.$transaction(async (tx) => {
      await this.lockWritable(tx, repositoryId);
      const site = await tx.pagesSite.findUnique({ where: { repositoryId } });
      if (!site) throw new NotFoundException('pages_not_enabled');
      const build = await tx.pagesBuild.findFirst({ where: { id: buildId, siteId: site.id } });
      if (!build) throw new NotFoundException('pages_build_not_found');
      if (build.state !== 'READY') throw new ConflictException('pages_build_not_ready');
      if (!buildMatches(site, build)) throw new ConflictException('pages_build_other_source');
      if (site.liveBuildId === build.id) return;
      await this.deploy.makeLive(tx, site.id, build.id);
      await this.record(tx, grant.resource, auth, client, 'pages.build_activated', { label: site.label, sha: build.sha });
    });
    return this.info(grant);
  }

  /** ADR-066 §3: a system ADMIN stops or restarts a site, with a reason. */
  async adminSet(resource: ResolvedRepository, auth: AuthContext, enabled: boolean, reason: string, client: ClientContext): Promise<void> {
    this.requireConfigured();
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, resource.repository.id);
      const site = await tx.pagesSite.findUnique({ where: { repositoryId: resource.repository.id } });
      if (!site) throw new NotFoundException('pages_not_enabled');
      if (enabled === (site.suspendedAt === null)) return;
      await tx.pagesSite.update({
        where: { id: site.id },
        data: enabled ? { suspendedAt: null, suspendedReason: null } : { suspendedAt: new Date(), suspendedReason: reason },
      });
      // a stopped site logs everybody out of it
      if (!enabled) await tx.pagesSession.deleteMany({ where: { siteId: site.id } });
      await this.record(tx, resource, auth, client, enabled ? 'admin.pages_resumed' : 'admin.pages_suspended', { label: site.label, reason }, true);
    });
  }

  private requireConfigured(): void {
    if (!this.configured) throw new NotFoundException('pages_disabled');
  }

  private async lock(tx: Db, repositoryId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
  }

  /** Archived repositories keep their site but publish nothing new (§3). */
  private async lockWritable(tx: Db, repositoryId: string): Promise<void> {
    const [row] = await tx.$queryRaw<{ is_archived: boolean }[]>`
      SELECT is_archived FROM repositories WHERE id = ${repositoryId}::uuid AND deleted_at IS NULL FOR UPDATE`;
    if (!row) throw new NotFoundException('not_found');
    if (row.is_archived) throw new ForbiddenException('repository_archived');
  }

  /** `<namespace>-<repo>`, or with a short suffix when taken (§7). */
  private async freeLabel(tx: Db, namespace: string, repo: string): Promise<string> {
    const base = derivePagesLabel(namespace, repo);
    if (base && !(await tx.pagesSite.findUnique({ where: { label: base }, select: { id: true } }))) return base;
    for (let i = 0; i < 5; i++) {
      const suffix = randomBytes(3).toString('hex').replace(/^\d/, 'x');
      const label = `${(base ?? 'site').slice(0, 33).replace(/-+$/, '')}-${suffix}`;
      if (isValidPagesLabel(label) && !(await tx.pagesSite.findUnique({ where: { label }, select: { id: true } }))) return label;
    }
    throw new ConflictException('pages_label_taken');
  }

  private async recordChange(
    tx: Db,
    grant: Grant,
    auth: AuthContext,
    client: ClientContext,
    before: { label: string; source: string; branch: string; folder: string; visibility: string; spa: boolean; previewsEnabled: boolean } | null,
    after: { label: string; source: string; branch: string; folder: string; visibility: string; spa: boolean; previewsEnabled: boolean },
  ): Promise<void> {
    const view = (s: typeof after) => ({ label: s.label, source: s.source, branch: s.branch, folder: s.folder, visibility: s.visibility, spa: s.spa, previews: s.previewsEnabled });
    if (!before) {
      await this.record(tx, grant.resource, auth, client, 'pages.enabled', view(after));
      return;
    }
    const [b, a] = [view(before), view(after)];
    const changed = (Object.keys(a) as (keyof typeof a)[]).filter((k) => a[k] !== b[k]);
    if (changed.length === 0) return;
    const metadata: Record<string, unknown> = { label: a.label, changed };
    for (const k of changed) {
      metadata[k] = a[k];
      metadata[`previous${k[0]!.toUpperCase()}${k.slice(1)}`] = b[k];
    }
    await this.record(tx, grant.resource, auth, client, 'pages.updated', metadata);
  }

  private record(
    tx: Db,
    resource: ResolvedRepository,
    auth: AuthContext,
    client: ClientContext,
    action: 'pages.enabled' | 'pages.updated' | 'pages.disabled' | 'pages.build_activated' | 'admin.pages_suspended' | 'admin.pages_resumed',
    metadata: Record<string, unknown>,
    adminOverride = false,
  ): Promise<void> {
    return this.audit.record(tx, {
      action,
      actor: auditActorOf(auth),
      target: { type: 'repository', id: resource.repository.id },
      namespaceId: resource.namespaceId,
      repositoryId: resource.repository.id,
      adminOverride,
      client,
      metadata: { repository: resource.label, ...metadata },
    });
  }
}
