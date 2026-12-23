import { Body, Controller, Delete, Get, HttpCode, HttpStatus, NotFoundException, Param, ParseIntPipe, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { AdminPagesRequestSchema, PutPagesRequestSchema, type AdminPagesRequest, type PagesInfo, type PagesPreviewResponse, type PutPagesRequest } from '@tayyar/shared';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, NoResourcePermission, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { PagesService } from './pages.service.js';

type Grant = ResourceGrant<ResolvedRepository>;

/** Pages settings (ADR-066 §3, §6; PHASE_15 plan §3). */
@Controller('v1/repos')
export class PagesController {
  constructor(private readonly pages: PagesService) {}

  @Get(':namespace/:repo/pages')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  info(@CurrentGrant() grant: Grant): Promise<PagesInfo> {
    return this.pages.info(grant);
  }

  /** ADR-066 §10: the preview box of a pull request. */
  @Get(':namespace/:repo/pulls/:number/pages-preview')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  preview(@CurrentGrant() grant: Grant, @Param('number', ParseIntPipe) number: number): Promise<PagesPreviewResponse> {
    return this.pages.previewOf(grant, number);
  }

  @Put(':namespace/:repo/pages')
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  put(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: PutPagesRequestSchema }) body: PutPagesRequest,
    @Client() client: ClientContext,
  ): Promise<PagesInfo> {
    return this.pages.put(grant, auth, body, client);
  }

  @Delete(':namespace/:repo/pages')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  remove(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Client() client: ClientContext): Promise<void> {
    return this.pages.remove(grant, auth, client);
  }

  @Post(':namespace/:repo/pages/builds')
  @HttpCode(HttpStatus.ACCEPTED)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  rebuild(@CurrentGrant() grant: Grant): Promise<PagesInfo> {
    return this.pages.rebuild(grant);
  }

  @Post(':namespace/:repo/pages/builds/:id/activate')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('repository.settings', RepositoryResolver)
  activate(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Client() client: ClientContext,
  ): Promise<PagesInfo> {
    return this.pages.activate(grant, auth, id, client);
  }
}

/** ADR-066 §3: a system ADMIN stops or restarts a site without being a member, always with a reason. */
@Roles('ADMIN')
@Controller('v1/admin/repos')
export class AdminPagesController {
  constructor(
    private readonly pages: PagesService,
    private readonly repositories: RepositoryResolver,
  ) {}

  @Put(':namespace/:repo/pages')
  @HttpCode(HttpStatus.NO_CONTENT)
  @NoResourcePermission('ADMIN only (system role), always with a reason; only stops or restarts the site')
  async set(
    @CurrentAuth() auth: AuthContext,
    @Param('namespace') namespace: string,
    @Param('repo') slug: string,
    @Body({ schema: AdminPagesRequestSchema }) body: AdminPagesRequest,
    @Client() client: ClientContext,
  ): Promise<void> {
    const resolved = await this.repositories.byPath(namespace, slug);
    if (!resolved) throw new NotFoundException('not_found');
    await this.pages.adminSet(resolved, auth, body.enabled, body.reason, client);
  }
}
