import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import {
  AddMemberRequestSchema,
  ChangeMemberRoleRequestSchema,
  CreateProjectRequestSchema,
  ListQuerySchema,
  ReasonOnlyRequestSchema,
  RemoveMemberRequestSchema,
  UpdateProjectRequestSchema,
  UuidParamSchema,
  type AddMemberRequest,
  type ChangeMemberRoleRequest,
  type CreateProjectRequest,
  type Member,
  type Project,
  type ProjectList,
  type UpdateProjectRequest,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { MembershipService } from '../rbac/membership.service.js';
import { CurrentGrant, NoResourcePermission, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { ProjectResolver, type ResolvedProject } from './project.resolver.js';
import { ProjectsService } from './projects.service.js';

/**
 * Projects and their members (Phase 3, ADR-038). Every per-project route
 * goes through @RequirePermission; reads also accept a PAT with api:read,
 * membership changes need a session.
 */
@Controller('v1/projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly members: MembershipService,
  ) {}

  @Get()
  @AllowPat('api:read')
  @NoResourcePermission('lists only the projects the caller may see')
  list(
    @CurrentAuth() auth: AuthContext,
    @Query({ schema: ListQuerySchema }) query: z.infer<typeof ListQuerySchema>,
  ): Promise<ProjectList> {
    return this.projects.list(auth, query.q, query.page);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles('ADMIN', 'PROJECT_MANAGER')
  @NoResourcePermission('creation is a system-role permission (ADR-035)')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateProjectRequestSchema }) body: CreateProjectRequest,
    @Client() client: ClientContext,
  ): Promise<Project> {
    return this.projects.create(auth, body, client);
  }

  @Get(':slug')
  @AllowPat('api:read')
  @RequirePermission('project.read', ProjectResolver)
  get(@CurrentGrant() grant: ResourceGrant<ResolvedProject>): Project {
    return this.projects.get(grant);
  }

  @Patch(':slug')
  @RequirePermission('project.settings', ProjectResolver)
  update(
    @CurrentGrant() grant: ResourceGrant<ResolvedProject>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: UpdateProjectRequestSchema }) body: UpdateProjectRequest,
    @Client() client: ClientContext,
  ): Promise<Project> {
    return this.projects.update(grant, auth, body, client);
  }

  /** Only an empty project (ADR-039 §5); ADMIN needs a reason. */
  @Delete(':slug')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('project.delete', ProjectResolver)
  remove(
    @CurrentGrant() grant: ResourceGrant<ResolvedProject>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: ReasonOnlyRequestSchema }) _body: z.infer<typeof ReasonOnlyRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.projects.remove(grant, auth, client);
  }

  @Get(':slug/members')
  @AllowPat('api:read')
  @RequirePermission('project.read', ProjectResolver)
  listMembers(@CurrentGrant() grant: ResourceGrant): Promise<Member[]> {
    return this.members.list(grant);
  }

  @Post(':slug/members')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('member.manage', ProjectResolver)
  addMember(
    @CurrentGrant() grant: ResourceGrant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: AddMemberRequestSchema }) body: AddMemberRequest,
    @Client() client: ClientContext,
  ): Promise<Member> {
    return this.members.add(grant, auth, body.username, body.role, client);
  }

  @Post(':slug/members/:userId/role')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('member.manage', ProjectResolver)
  changeRole(
    @CurrentGrant() grant: ResourceGrant,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', { schema: UuidParamSchema }) userId: string,
    @Body({ schema: ChangeMemberRoleRequestSchema }) body: ChangeMemberRoleRequest,
    @Client() client: ClientContext,
  ): Promise<Member> {
    return this.members.changeRole(grant, auth, userId, body.role, client);
  }

  /** Anyone may leave a project they belong to (except its last active OWNER). */
  @Delete(':slug/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('member.manage', ProjectResolver, { param: 'userId', permission: 'project.read' })
  removeMember(
    @CurrentGrant() grant: ResourceGrant,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', { schema: UuidParamSchema }) userId: string,
    @Body({ schema: RemoveMemberRequestSchema }) _body: z.infer<typeof RemoveMemberRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.members.remove(grant, auth, userId, client);
  }
}
