import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import {
  CodeSearchParamsSchema,
  CodeSearchRebuildSchema,
  RepoPathsQuerySchema,
  type CodeSearchParams,
  type CodeSearchRebuild,
  type CodeSearchResponse,
  type CodeSearchStatus,
  type RepoPathsResponse,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { CodeSearchAdminService } from './code-search-admin.service.js';
import { CodeSearchService } from './code-search.service.js';
import { RepoPathsService } from './repo-paths.service.js';

/** Code search across the caller's repositories (ADR-068 §4: memberships only, ADMIN/AUDITOR included). */
@Controller('v1/search')
export class CodeSearchController {
  constructor(private readonly search: CodeSearchService) {}

  @Get('code')
  @AllowPat('api:read')
  code(@CurrentAuth() auth: AuthContext, @Query({ schema: CodeSearchParamsSchema }) params: CodeSearchParams): Promise<CodeSearchResponse> {
    return this.search.search({ kind: 'member', auth }, params.q, params.page);
  }
}

/** Search and go to file inside one repository: repository.read, 404 for those who cannot see it. */
@Controller('v1/repos')
export class RepoSearchController {
  constructor(
    private readonly search: CodeSearchService,
    private readonly paths: RepoPathsService,
  ) {}

  @Get(':namespace/:repo/search/code')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  code(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: CodeSearchParamsSchema }) params: CodeSearchParams): Promise<CodeSearchResponse> {
    return this.search.search({ kind: 'repository', repositoryId: grant.resource.repository.id }, params.q, params.page);
  }

  @Get(':namespace/:repo/paths')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: RepoPathsQuerySchema }) query: z.infer<typeof RepoPathsQuerySchema>): Promise<RepoPathsResponse> {
    return this.paths.paths(grant, query.ref);
  }
}

/** Index status (ADMIN, AUDITOR) and rebuild (ADMIN), ADR-068 §10. */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin/code-search')
export class CodeSearchAdminController {
  constructor(private readonly admin: CodeSearchAdminService) {}

  @Get()
  status(): Promise<CodeSearchStatus> {
    return this.admin.status();
  }

  @Roles('ADMIN')
  @Post('rebuild')
  @HttpCode(HttpStatus.ACCEPTED)
  rebuild(@CurrentAuth() auth: AuthContext, @Body({ schema: CodeSearchRebuildSchema }) body: CodeSearchRebuild, @Client() client: ClientContext): Promise<{ queued: number }> {
    return this.admin.rebuild(auth, body, client);
  }
}
