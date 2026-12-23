import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { EditContextQuerySchema, WebCommitRequestSchema, type EditContext, type WebCommitRequest, type WebCommitResponse } from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { EditContextService } from './edit-context.service.js';
import { WebCommitService } from './web-commit.service.js';

/** Browser file editing and upload (Phase 16, ADR-067). Committing needs repository.push, like a push. */
@Controller('v1/repos')
export class WebEditController {
  constructor(
    private readonly commits: WebCommitService,
    private readonly contexts: EditContextService,
  ) {}

  @Get(':namespace/:repo/edit-context')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  context(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: EditContextQuerySchema }) query: z.infer<typeof EditContextQuerySchema>,
  ): Promise<EditContext> {
    return this.contexts.context(grant, auth, query.ref, query.path);
  }

  @Post(':namespace/:repo/commits')
  @AllowPat('api:write')
  @RequirePermission('repository.push', RepositoryResolver)
  commit(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: WebCommitRequestSchema }) body: WebCommitRequest,
    @Client() client: ClientContext,
  ): Promise<WebCommitResponse> {
    return this.commits.commit(grant, auth, body, client);
  }
}
