import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import {
  AddCollaboratorRequestSchema,
  ChangeCollaboratorRoleRequestSchema,
  CreateRepositoryRequestSchema,
  ReasonOnlyRequestSchema,
  RemoveMemberRequestSchema,
  RepoListQuerySchema,
  TransferRepositoryRequestSchema,
  UpdateRepositoryRequestSchema,
  UuidParamSchema,
  type AddCollaboratorRequest,
  type ChangeCollaboratorRoleRequest,
  type Member,
  type Repository,
  type RepositoryList,
  type TransferRepositoryRequest,
  type UpdateRepositoryRequest,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { MembershipService } from '../rbac/membership.service.js';
import { CurrentGrant, NoResourcePermission, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { NamespaceResolver, type ResolvedNamespace } from './namespace.resolver.js';
import { RepositoriesService } from './repositories.service.js';
import { RepositoryLifecycleService } from './repository-lifecycle.service.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

/**
 * Repository metadata, collaborators (Phase 3) and lifecycle (Phase 4,
 * ADR-039). Reads accept a PAT with api:read; every change needs a session.
 */
@Controller('v1/repos')
export class RepositoriesController {
  constructor(
    private readonly repos: RepositoriesService,
    private readonly members: MembershipService,
    private readonly lifecycle: RepositoryLifecycleService,
  ) {}

  @Get()
  @AllowPat('api:read')
  @NoResourcePermission('lists only the repositories the caller may read')
  list(
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: RepoListQuerySchema }) query: z.infer<typeof RepoListQuerySchema>,
  ): Promise<RepositoryList> {
    return this.repos.list(auth, query.q, query.page, query.namespace);
  }

  /** In the caller's personal namespace, or a project where they are MAINTAINER+ (ADR-039 §6). */
  @Post(':namespace')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('repository.create', NamespaceResolver)
  create(
    @CurrentGrant() grant: ResourceGrant<ResolvedNamespace>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateRepositoryRequestSchema }) body: z.infer<typeof CreateRepositoryRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    return this.lifecycle.create(grant, auth, body, client);
  }

  @Get(':namespace/:repo')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  get(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>): Promise<Repository> {
    return this.repos.get(grant);
  }

  @Patch(':namespace/:repo')
  @RequirePermission('repository.settings', RepositoryResolver)
  update(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: UpdateRepositoryRequestSchema }) body: UpdateRepositoryRequest,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    return this.lifecycle.update(grant, auth, body, client);
  }

  @Post(':namespace/:repo/archive')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('repository.archive', RepositoryResolver)
  archive(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: ReasonOnlyRequestSchema }) _body: z.infer<typeof ReasonOnlyRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    return this.lifecycle.setArchived(grant, auth, true, client);
  }

  @Post(':namespace/:repo/unarchive')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('repository.archive', RepositoryResolver)
  unarchive(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: ReasonOnlyRequestSchema }) _body: z.infer<typeof ReasonOnlyRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    return this.lifecycle.setArchived(grant, auth, false, client);
  }

  @Post(':namespace/:repo/transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('repository.transfer', RepositoryResolver)
  transfer(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: TransferRepositoryRequestSchema }) body: TransferRepositoryRequest,
    @Client() client: ClientContext,
  ): Promise<Repository> {
    return this.lifecycle.transfer(grant, auth, body.namespace, client);
  }

  @Delete(':namespace/:repo')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('repository.delete', RepositoryResolver)
  remove(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: ReasonOnlyRequestSchema }) _body: z.infer<typeof ReasonOnlyRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.lifecycle.remove(grant, auth, client);
  }

  @Get(':namespace/:repo/collaborators')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  listCollaborators(@CurrentGrant() grant: ResourceGrant): Promise<Member[]> {
    return this.members.list(grant);
  }

  @Post(':namespace/:repo/collaborators')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('member.manage', RepositoryResolver)
  addCollaborator(
    @CurrentGrant() grant: ResourceGrant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: AddCollaboratorRequestSchema }) body: AddCollaboratorRequest,
    @Client() client: ClientContext,
  ): Promise<Member> {
    return this.members.add(grant, auth, body.username, body.role, client);
  }

  @Post(':namespace/:repo/collaborators/:userId/role')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('member.manage', RepositoryResolver)
  changeRole(
    @CurrentGrant() grant: ResourceGrant,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', { schema: UuidParamSchema }) userId: string,
    @Body({ schema: ChangeCollaboratorRoleRequestSchema }) body: ChangeCollaboratorRoleRequest,
    @Client() client: ClientContext,
  ): Promise<Member> {
    return this.members.changeRole(grant, auth, userId, body.role, client);
  }

  /** A collaborator may leave on their own. */
  @Delete(':namespace/:repo/collaborators/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('member.manage', RepositoryResolver, { param: 'userId', permission: 'repository.read' })
  removeCollaborator(
    @CurrentGrant() grant: ResourceGrant,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', { schema: UuidParamSchema }) userId: string,
    @Body({ schema: RemoveMemberRequestSchema }) _body: z.infer<typeof RemoveMemberRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.members.remove(grant, auth, userId, client);
  }
}
