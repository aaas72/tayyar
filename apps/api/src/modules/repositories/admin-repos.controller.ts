import { Body, Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, Post, Put } from '@nestjs/common';
import {
  AdminTemplateScopeRequestSchema,
  RestoreRepositoryRequestSchema,
  UuidParamSchema,
  type AdminTemplateScopeRequest,
  type DeletedRepository,
  type Repository,
  type RestoreRepositoryRequest,
} from '@tayyar/shared';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { NoResourcePermission } from '../rbac/permission.guard.js';
import { RepositoryLifecycleService } from './repository-lifecycle.service.js';
import { RepositoryResolver } from './repository.resolver.js';

/** Trash: soft-deleted repositories and their restore (ADR-039 §2); company-wide templates (ADR-065 §1). ADMIN only. */
@Roles('ADMIN')
@Controller('v1/admin/repos')
export class AdminReposController {
  constructor(
    private readonly lifecycle: RepositoryLifecycleService,
    private readonly repositories: RepositoryResolver,
  ) {}

  @Get('deleted')
  @NoResourcePermission('ADMIN only (system role); deleted repositories have no members to check')
  deleted(): Promise<DeletedRepository[]> {
    return this.lifecycle.listDeleted();
  }

  @Post(':id/restore')
  @HttpCode(HttpStatus.OK)
  @NoResourcePermission('ADMIN only (system role), always with a reason')
  restore(
    @CurrentAuth() auth: AuthContext,
    @Param('id', { schema: UuidParamSchema }) id: string,
    @Body({ schema: RestoreRepositoryRequestSchema }) body: RestoreRepositoryRequest,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    return this.lifecycle.restore(auth, id, body.reason, client);
  }

  /**
   * ADR-065 §1: the template scope, without being a member (settings are no
   * ADMIN override: only this one field, always with a reason, audited).
   */
  @Put(':namespace/:repo/template')
  @NoResourcePermission('ADMIN only (system role), always with a reason; changes nothing but the template scope')
  async setTemplate(
    @CurrentAuth() auth: AuthContext,
    @Param('namespace') namespace: string,
    @Param('repo') slug: string,
    @Body({ schema: AdminTemplateScopeRequestSchema }) body: AdminTemplateScopeRequest,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    const resolved = await this.repositories.byPath(namespace, slug);
    if (!resolved) throw new NotFoundException('not_found');
    return this.lifecycle.adminSetTemplateScope(auth, resolved, body.scope, body.reason, client);
  }
}
