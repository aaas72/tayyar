import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  CommitIdParamSchema,
  CommitListQuerySchema,
  CompareQuerySchema,
  type CommitDetail,
  type CommitList,
  type Compare,
} from '@tayyar/shared';
import type { z } from 'zod';
import { AllowPat } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { HistoryService } from './history.service.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

/** History, commit detail with diff, compare (Phase 5). Read-only, repository.read, api:read PATs. */
@Controller('v1/repos')
export class HistoryController {
  constructor(private readonly history: HistoryService) {}

  @Get(':namespace/:repo/commits')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  commits(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @Query({ schema: CommitListQuerySchema }) q: z.infer<typeof CommitListQuerySchema>,
  ): Promise<CommitList> {
    return this.history.commits(grant, q.ref, q.path, q.cursor);
  }

  @Get(':namespace/:repo/commits/:sha')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  commit(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Param('sha', { schema: CommitIdParamSchema }) sha: string): Promise<CommitDetail> {
    return this.history.commit(grant, sha);
  }

  @Get(':namespace/:repo/compare')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  compare(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @Query({ schema: CompareQuerySchema }) q: z.infer<typeof CompareQuerySchema>,
  ): Promise<Compare> {
    return this.history.compare(grant, q.base, q.head);
  }
}
