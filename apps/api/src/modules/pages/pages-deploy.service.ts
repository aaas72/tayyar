import { Inject, Injectable } from '@nestjs/common';
import { PAGES_KEEP_BUILDS } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { PrismaService, type Db } from '../../core/prisma/prisma.service.js';
import type { Prisma } from '../../generated/prisma/client.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';

/** A build that never went live and no preview shows is dropped after this long. */
const UNUSED_BUILD_HOURS = 24;

interface SiteConfig {
  source: 'BRANCH' | 'CI';
  folder: string;
}

/** Whether a build was made from what the site is set to publish now. */
export function buildMatches(site: SiteConfig, build: { source: 'BRANCH' | 'CI'; folder: string }): boolean {
  return build.source === site.source && (site.source === 'CI' || build.folder === site.folder);
}

/**
 * What goes live (ADR-066 §6). A ready build becomes the site when it was
 * made from the current settings and its commit is still the head of the
 * source branch, so a slow old build never overtakes a newer one; open
 * previews whose head is that commit show it. Older published builds beyond
 * the rollback list expire (their files go with the next sweep).
 */
@Injectable()
export class PagesDeployService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly repos: RepoStorage,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Records how a running build ended and, when it is ready, puts it live in
   * the same transaction: nobody may see it ready but not yet live (the
   * settings page stops looking then, and the site would wait for a visit
   * that never refreshes). The site row is locked first, as every other
   * writer of a site's builds does.
   */
  async finish(buildId: string, data: Prisma.PagesBuildUpdateManyMutationInput, ready: boolean): Promise<{ recorded: boolean; live: boolean; previews: number }> {
    const build = await this.prisma.pagesBuild.findUnique({
      where: { id: buildId },
      include: { site: { select: { id: true, repositoryId: true, branch: true } } },
    });
    if (!build) return { recorded: false, live: false, previews: 0 };
    // git outside the transaction: the head is checked again against the locked row's branch
    const head = ready ? await this.reader.branchOid(this.repos.pathFor(build.site.repositoryId), build.site.branch).catch(() => null) : null;
    return this.prisma.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<{ branch: string; source: 'BRANCH' | 'CI'; folder: string }[]>`
        SELECT branch, source::text AS source, folder FROM pages_sites WHERE id = ${build.site.id}::uuid FOR UPDATE`;
      const { count } = await tx.pagesBuild.updateMany({ where: { id: buildId, state: 'RUNNING' }, data });
      if (count !== 1) return { recorded: false, live: false, previews: 0 };
      if (!ready || !current || !buildMatches(current, build)) return { recorded: true, live: false, previews: 0 };
      let live = false;
      if (head === build.sha && current.branch === build.site.branch) {
        await this.makeLive(tx, build.site.id, build.id);
        live = true;
      }
      const { count: previews } = await tx.pagesPreview.updateMany({ where: { siteId: build.site.id, headSha: build.sha }, data: { buildId: build.id } });
      return { recorded: true, live, previews };
    });
  }

  /** Puts a ready build on the site (also the rollback, §6) and trims the rollback list. */
  async makeLive(tx: Db, siteId: string, buildId: string): Promise<void> {
    const now = this.clock.now();
    await tx.pagesBuild.update({ where: { id: buildId }, data: { publishedAt: now } });
    await tx.pagesSite.update({ where: { id: siteId }, data: { liveBuildId: buildId } });
    await this.trim(tx, siteId);
  }

  /**
   * Keeps the live build, the builds open previews show, the newest
   * PAGES_KEEP_BUILDS published ones and fresh unpublished ones; the rest
   * expire.
   */
  async trim(tx: Db, siteId: string): Promise<number> {
    const cutoff = new Date(this.clock.now().getTime() - UNUSED_BUILD_HOURS * 3_600_000);
    const { count } = await tx.$executeRaw`
      UPDATE pages_builds b SET state = 'EXPIRED'
      WHERE b.site_id = ${siteId}::uuid AND b.state = 'READY'
        AND NOT EXISTS (SELECT 1 FROM pages_sites s WHERE s.live_build_id = b.id)
        AND NOT EXISTS (SELECT 1 FROM pages_previews p WHERE p.build_id = b.id)
        AND (
          (b.published_at IS NOT NULL AND b.id NOT IN (
            SELECT id FROM pages_builds WHERE site_id = ${siteId}::uuid AND state = 'READY' AND published_at IS NOT NULL
            ORDER BY published_at DESC LIMIT ${PAGES_KEEP_BUILDS}))
          OR (b.published_at IS NULL AND b.finished_at < ${cutoff}))`.then((n) => ({ count: n }));
    return count;
  }
}
