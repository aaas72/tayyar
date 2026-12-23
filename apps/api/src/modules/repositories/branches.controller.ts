import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { CreateBranchRequestSchema, DeleteBranchQuerySchema, type Branch, type BranchList } from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { BranchesService } from './branches.service.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

/** Branches (Phase 5, ADR-040 §11). Writing needs repository.push, like a push does. */
@Controller('v1/repos')
export class BranchesController {
  constructor(private readonly branches: BranchesService) {}

  @Get(':namespace/:repo/branches')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>): Promise<BranchList> {
    return this.branches.list(grant);
  }

  @Post(':namespace/:repo/branches')
  @AllowPat('api:write')
  @RequirePermission('repository.push', RepositoryResolver)
  create(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateBranchRequestSchema }) body: z.infer<typeof CreateBranchRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Branch> {
    return this.branches.create(grant, auth, body.name, body.from, client);
  }

  /** Branch names contain "/", so the rest of the path is the name. */
  @Delete(':namespace/:repo/branches/*name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.push', RepositoryResolver)
  remove(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Param('name') name: string[] | string,
    @Query({ schema: DeleteBranchQuerySchema }) query: z.infer<typeof DeleteBranchQuerySchema>,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.branches.remove(grant, auth, Array.isArray(name) ? name.join('/') : name, query.expectedOid, client);
  }
}
