import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post } from '@nestjs/common';
import { CreateBranchProtectionSchema, UpdateBranchProtectionSchema, UuidParamSchema, type BranchProtection, type BranchProtectionList } from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { BranchProtectionService } from '../branch-protection/branch-protection.service.js';
import { CurrentGrant, RequirePermission, assertGranted, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

/**
 * Branch protection rules (ADR-043 §1). Anyone who reads the repository
 * sees the rules; changing them needs branch_protection.manage (MAINTAINER,
 * no ADMIN override). branch_protection.manage is a write permission, so
 * an archived repository refuses changes.
 */
@Controller('v1/repos')
export class BranchProtectionController {
  constructor(private readonly protection: BranchProtectionService) {}

  @Get(':namespace/:repo/branch-protections')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>): Promise<BranchProtectionList> {
    return this.protection.list(grant.resource);
  }

  @Post(':namespace/:repo/branch-protections')
  @AllowPat('api:write')
  @RequirePermission('branch_protection.manage', RepositoryResolver)
  create(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateBranchProtectionSchema }) body: z.infer<typeof CreateBranchProtectionSchema>,
    @Client() client: ClientContext,
  ): Promise<BranchProtection> {
    assertGranted(grant, 'branch_protection.manage');
    return this.protection.create(grant.resource, auth, body, client);
  }

  @Patch(':namespace/:repo/branch-protections/:id')
  @AllowPat('api:write')
  @RequirePermission('branch_protection.manage', RepositoryResolver)
  update(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: UpdateBranchProtectionSchema }) body: z.infer<typeof UpdateBranchProtectionSchema>,
    @Client() client: ClientContext,
  ): Promise<BranchProtection> {
    assertGranted(grant, 'branch_protection.manage');
    return this.protection.update(grant.resource, auth, id, body, client);
  }

  @Delete(':namespace/:repo/branch-protections/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('branch_protection.manage', RepositoryResolver)
  remove(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Client() client: ClientContext,
  ): Promise<void> {
    assertGranted(grant, 'branch_protection.manage');
    return this.protection.remove(grant.resource, auth, id, client);
  }
}
