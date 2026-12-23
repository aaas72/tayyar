import { Controller, Get, Param, Query, Res } from '@nestjs/common';
import { BrowseQuerySchema, type Blame, type Blob, type Readme, type Refs, type Tree } from '@tayyar/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { AllowPat } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryContentService } from './repository-content.service.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

type Browse = z.infer<typeof BrowseQuerySchema>;

/**
 * Browsing (Phase 4): refs, directories, files, README and raw content. All
 * read-only, all behind repository.read, all usable with an api:read PAT.
 * ADMIN/AUDITOR access is audited by the guard.
 */
@Controller('v1/repos')
export class RepositoryContentController {
  constructor(private readonly content: RepositoryContentService) {}

  @Get(':namespace/:repo/refs')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  refs(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>): Promise<Refs> {
    return this.content.refs(grant);
  }

  @Get(':namespace/:repo/tree')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  tree(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: BrowseQuerySchema }) q: Browse): Promise<Tree> {
    return this.content.tree(grant, q.ref, q.path);
  }

  @Get(':namespace/:repo/blob')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  blob(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: BrowseQuerySchema }) q: Browse): Promise<Blob> {
    return this.content.blob(grant, q.ref, q.path);
  }

  /** Who last changed each line (ADR-069). */
  @Get(':namespace/:repo/blame')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  blame(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: BrowseQuerySchema }) q: Browse): Promise<Blame> {
    return this.content.blame(grant, q.ref, q.path);
  }

  @Get(':namespace/:repo/readme')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  readme(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: BrowseQuerySchema }) q: Browse): Promise<Readme> {
    return this.content.readme(grant, q.ref, q.path);
  }

  /** Public URL /raw/<ns>/<repo>/<ref>/<path> is mapped here by Next.js (dev) and Nginx (ADR-020). */
  @Get(':namespace/:repo/raw/*spec')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  async raw(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @Param('spec') spec: string[] | string,
    @Res() res: Response,
  ): Promise<void> {
    const segments = Array.isArray(spec) ? spec : spec.split('/');
    const file = await this.content.raw(grant, segments);
    res.status(200).set(file.headers).send(file.body);
  }
}
