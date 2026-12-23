import { Controller, Get, Query } from '@nestjs/common';
import { RepoInsightQuerySchema, type RepoContributors, type RepoLanguages } from '@tayyar/shared';
import type { z } from 'zod';
import { AllowPat } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { InsightsService } from './insights.service.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

/** Languages and contributors of the repository home (ADR-079). Read-only, repository.read, api:read PATs. */
@Controller('v1/repos')
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  @Get(':namespace/:repo/languages')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  languages(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @Query({ schema: RepoInsightQuerySchema }) q: z.infer<typeof RepoInsightQuerySchema>,
  ): Promise<RepoLanguages> {
    return this.insights.languages(grant, q.ref);
  }

  @Get(':namespace/:repo/contributors')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  contributors(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @Query({ schema: RepoInsightQuerySchema }) q: z.infer<typeof RepoInsightQuerySchema>,
  ): Promise<RepoContributors> {
    return this.insights.contributors(grant, q.ref);
  }
}
