import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query } from '@nestjs/common';
import {
  CreateReleaseRequestSchema,
  GenerateNotesRequestSchema,
  ReleaseListQuerySchema,
  UpdateReleaseRequestSchema,
  type GeneratedNotes,
  type Release,
  type ReleaseList,
} from '@tayyar/shared';
import type { z } from 'zod';
import { Client, type ClientContext } from '../../core/http/client-context.js';
import { AllowPat, CurrentAuth, type AuthContext } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { ReleaseNotesService } from './release-notes.service.js';
import { ReleasesService } from './releases.service.js';

type Grant = ResourceGrant<ResolvedRepository>;

/**
 * Releases (Phase 8, ADR-044 §4-6). Readers see published releases;
 * release.manage holders also see drafts and write. Release tags are SemVer
 * and contain no "/", so `:tag` is one path segment.
 */
@Controller('v1/repos')
export class ReleasesController {
  constructor(
    private readonly releases: ReleasesService,
    private readonly notes: ReleaseNotesService,
  ) {}

  @Get(':namespace/:repo/releases')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  list(@CurrentGrant() grant: Grant, @Query({ schema: ReleaseListQuerySchema }) q: z.infer<typeof ReleaseListQuerySchema>): Promise<ReleaseList> {
    return this.releases.list(grant, q.page);
  }

  @Post(':namespace/:repo/releases')
  @AllowPat('api:write')
  @RequirePermission('release.manage', RepositoryResolver)
  create(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: CreateReleaseRequestSchema }) body: z.infer<typeof CreateReleaseRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Release> {
    return this.releases.create(grant, auth, body, client);
  }

  /** A notes draft; nothing is stored (ADR-044 §7). */
  @Post(':namespace/:repo/releases/generate-notes')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('release.manage', RepositoryResolver)
  generateNotes(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: GenerateNotesRequestSchema }) body: z.infer<typeof GenerateNotesRequestSchema>,
  ): Promise<GeneratedNotes> {
    return this.notes.generate(grant, body, auth.user.locale);
  }

  @Get(':namespace/:repo/releases/:tag')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  get(@CurrentGrant() grant: Grant, @Param('tag') tag: string): Promise<Release> {
    return this.releases.get(grant, tag);
  }

  @Patch(':namespace/:repo/releases/:tag')
  @AllowPat('api:write')
  @RequirePermission('release.manage', RepositoryResolver)
  update(
    @CurrentGrant() grant: Grant,
    @CurrentAuth() auth: AuthContext,
    @Param('tag') tag: string,
    @Body({ schema: UpdateReleaseRequestSchema }) body: z.infer<typeof UpdateReleaseRequestSchema>,
    @Client() client: ClientContext,
  ): Promise<Release> {
    return this.releases.update(grant, auth, tag, body, client);
  }

  @Post(':namespace/:repo/releases/:tag/publish')
  @HttpCode(HttpStatus.OK)
  @AllowPat('api:write')
  @RequirePermission('release.manage', RepositoryResolver)
  publish(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('tag') tag: string, @Client() client: ClientContext): Promise<Release> {
    return this.releases.publish(grant, auth, tag, client);
  }

  @Delete(':namespace/:repo/releases/:tag')
  @HttpCode(HttpStatus.NO_CONTENT)
  @AllowPat('api:write')
  @RequirePermission('release.manage', RepositoryResolver)
  remove(@CurrentGrant() grant: Grant, @CurrentAuth() auth: AuthContext, @Param('tag') tag: string, @Client() client: ClientContext): Promise<void> {
    return this.releases.remove(grant, auth, tag, client);
  }
}
