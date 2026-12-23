import { Injectable } from '@nestjs/common';
import { PAGES_MAX_PREVIEWS } from '@tayyar/shared';
import type { Db } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { buildMatches, PagesDeployService } from './pages-deploy.service.js';

interface Site {
  id: string;
  branch: string;
  source: 'BRANCH' | 'CI';
  folder: string;
  previewsEnabled: boolean;
  suspendedAt: Date | null;
}

const SITE_SELECT = { id: true, branch: true, source: true, folder: true, previewsEnabled: true, suspendedAt: true } as const;

/**
 * Pages reactions to pushes and pull requests (ADR-066 §6), inside the
 * caller's transaction next to the CI trigger: a push that rolls back
 * queues nothing.
 *
 * - The source branch moved: the build of its new head is queued (branch
 *   source) or, if one is ready already (the same commit built before),
 *   goes live at once.
 * - A pull request was opened, reopened or its head moved: its preview
 *   points at the build of the new head, queued when needed.
 * - Closed and merged pull requests lose their preview in the build job's
 *   sweep; nothing serves a preview of a pull request that is not open.
 */
@Injectable()
export class PagesTriggerService {
  constructor(private readonly deploy: PagesDeployService) {}

  async pushed(tx: Db, repositoryId: string, branch: string, sha: string): Promise<void> {
    const site = await tx.pagesSite.findUnique({ where: { repositoryId }, select: SITE_SELECT });
    if (!site || site.suspendedAt || site.branch !== branch) return;
    const build = await this.ensureBuild(tx, site, sha);
    if (build?.state === 'READY') await this.deploy.makeLive(tx, site.id, build.id);
  }

  async pullRequest(tx: Db, repositoryId: string, pr: { id: string; number: number; headSha: string }): Promise<void> {
    const site = await tx.pagesSite.findUnique({ where: { repositoryId }, select: SITE_SELECT });
    if (!site || site.suspendedAt || !site.previewsEnabled) return;
    const build = await this.ensureBuild(tx, site, pr.headSha);
    const buildId = build?.state === 'READY' ? build.id : null;
    await tx.pagesPreview.upsert({
      where: { pullRequestId: pr.id },
      create: { siteId: site.id, pullRequestId: pr.id, number: pr.number, headSha: pr.headSha, buildId },
      update: { headSha: pr.headSha, buildId },
    });
    // at most PAGES_MAX_PREVIEWS per site: the least recently updated go first
    const extra = await tx.pagesPreview.findMany({
      where: { siteId: site.id },
      orderBy: { updatedAt: 'desc' },
      skip: PAGES_MAX_PREVIEWS,
      select: { id: true },
    });
    if (extra.length > 0) await tx.pagesPreview.deleteMany({ where: { id: { in: extra.map((p) => p.id) } } });
  }

  /**
   * The build of `sha` for the site's current settings: an existing one, or
   * a new queued one for a branch source (a failed or expired one is queued
   * again). CI builds only come from the runner, so for a CI site this may
   * be null.
   */
  async ensureBuild(tx: Db, site: Pick<Site, 'id' | 'source' | 'folder'>, sha: string): Promise<{ id: string; state: string } | null> {
    const folder = site.source === 'BRANCH' ? site.folder : '';
    const key = { siteId_sha_source_folder: { siteId: site.id, sha, source: site.source, folder } };
    const existing = await tx.pagesBuild.findUnique({ where: key, select: { id: true, state: true, source: true, folder: true } });
    if (existing && buildMatches(site, existing) && (existing.state !== 'FAILED' && existing.state !== 'EXPIRED')) return existing;
    if (site.source === 'CI') return existing;
    if (existing) {
      return tx.pagesBuild.update({
        where: { id: existing.id },
        data: { state: 'QUEUED', error: null, errorParams: Prisma.DbNull, files: null, bytes: null, startedAt: null, finishedAt: null, leasedUntil: null },
        select: { id: true, state: true },
      });
    }
    return tx.pagesBuild.create({ data: { siteId: site.id, sha, source: 'BRANCH', folder }, select: { id: true, state: true } });
  }
}
