import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { CI_LEASE_SECONDS, type CiAdminStatus, type CiAllowedImage, type CreateCiImageRequest } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { auditActorOf, type AuthContext } from '../auth/auth.decorators.js';
import { USER_REF } from '../issues/issue-support.js';

const WITH_USER = { createdBy: USER_REF } as const;
type ImageRow = Prisma.CiAllowedImageGetPayload<{ include: typeof WITH_USER }>;

/**
 * CI settings for ADMIN (ADR-060 §7, §14): the image allow-list and the
 * runner status. AUDITOR reads. A removed pattern stops new runs only;
 * jobs already queued keep their image.
 */
@Injectable()
export class CiAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async status(): Promise<CiAdminStatus> {
    const now = this.clock.now().getTime();
    const [runners, queued, running, images] = await Promise.all([
      this.prisma.ciRunner.findMany({ orderBy: { lastSeenAt: 'desc' }, take: 50 }),
      this.prisma.ciJob.count({ where: { state: 'QUEUED' } }),
      this.prisma.ciJob.count({ where: { state: 'RUNNING' } }),
      this.prisma.ciAllowedImage.findMany({ include: WITH_USER, orderBy: { pattern: 'asc' } }),
    ]);
    return {
      runnerTokenConfigured: Boolean(this.config.CI_RUNNER_TOKEN),
      runners: runners.map((r) => ({
        name: r.name,
        version: r.version,
        maxJobs: r.maxJobs,
        lastSeenAt: r.lastSeenAt.toISOString(),
        online: now - r.lastSeenAt.getTime() <= CI_LEASE_SECONDS * 1000,
      })),
      queued,
      running,
      images: images.map(toImage),
    };
  }

  async addImage(auth: AuthContext, body: CreateCiImageRequest, client: ClientContext): Promise<CiAllowedImage> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const row = await tx.ciAllowedImage.create({ data: { pattern: body.pattern, note: body.note, createdById: auth.user.id }, include: WITH_USER });
        await this.audit.record(tx, { action: 'admin.ci_settings.updated', actor: auditActorOf(auth), client, metadata: { change: 'image_added', pattern: row.pattern } });
        return toImage(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('ci_image_exists');
      throw error;
    }
  }

  async removeImage(auth: AuthContext, id: string, client: ClientContext): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.ciAllowedImage.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('ci_image_not_found');
      await tx.ciAllowedImage.delete({ where: { id } });
      await this.audit.record(tx, { action: 'admin.ci_settings.updated', actor: auditActorOf(auth), client, metadata: { change: 'image_removed', pattern: row.pattern } });
    });
  }
}

function toImage(row: ImageRow): CiAllowedImage {
  return { id: row.id, pattern: row.pattern, note: row.note, createdBy: row.createdBy, createdAt: row.createdAt.toISOString() };
}
