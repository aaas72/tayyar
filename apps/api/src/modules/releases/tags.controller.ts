import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { CreateTagRequestSchema, type Tag, type TagList } from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { TagsService } from './tags.service.js';

/** Tags (Phase 8, ADR-044 §1-3). Writing needs tag.create, whatever the branch rules say. */
@Controller('v1/repos')
export class TagsController {
  constructor(private readonly tags: TagsService) {}

  @Get(':namespace/:repo/tags')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>): Promise<TagList> {
    return this.tags.list(grant);
  }

  @Post(':namespace/:repo/tags')
  @AllowPat('api:write')
  @RequirePermission('tag.create', RepositoryResolver)
  create(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateTagRequestSchema }) body: z.infer<typeof CreateTagRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Tag> {
    return this.tags.create(grant, auth, body, client);
  }

  /** Tag names contain "/", so the rest of the path is the name. */
  @Delete(':namespace/:repo/tags/*name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('tag.create', RepositoryResolver)
  remove(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @CurrentAuth() auth: AuthContext,
    @Param('name') name: string[] | string,
    @Client() client: ClientContext,
  ): Promise<void> {
    return this.tags.remove(grant, auth, Array.isArray(name) ? name.join('/') : name, client);
  }
}
